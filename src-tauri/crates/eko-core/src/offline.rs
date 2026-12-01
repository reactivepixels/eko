//! Offline cache for Subsonic/Navidrome tracks.
//!
//! # Overview
//!
//! This module downloads the *original* (untranscoded) bytes for a Subsonic track
//! via the `download` endpoint and stores them as plain audio files in
//! `<app-cache>/offline/<server hash>-<trackId>.<codec>` (for example `3fa9c01b2d-abc123.flac`). A JSON index at
//! `<app-cache>/offline/index.json` records what is cached.
//!
//! The files are exactly the bytes the server sent, so any audio tool can open them. The
//! extension comes from the server's own format label and is only a hint: symphonia probes
//! the container itself. The server hash keeps two servers that happen to use the same track
//! id from sharing a file.
//!
//! # Crash safety
//!
//! A download is written to `<name>.part` in the same directory and renamed to its final
//! name only once every byte has arrived and been synced. A crash therefore never leaves
//! a half file under a name that looks complete. Leftover `.part` files are swept on init.
//!
//! # Wire-in to the audio engine
//!
//! Playback of a cached track goes through the same `Source::File` path as any local
//! file: [`OfflineCache::play_path`] hands back the path of a complete, probe-checked
//! file, and the engine opens it like any other file. The decoder, mixer and cpal
//! callback are completely unchanged. The realtime path is not touched.
//!
//! If the file is missing, unreadable or does not probe, `play_path` evicts the entry from
//! the index and returns `None`, so the caller falls back to the stream URL.
//!
//! # Bit-perfect guarantee
//!
//! The `download` endpoint returns the original file bytes (no transcode), and those same
//! bytes are read back unchanged. This is identical to playing a local FLAC/ALAC/WAV file.
//!
//! # Format version
//!
//! The index carries a `version`. An index with no version, or an older one, belongs to a
//! previous cache format: the removed AES-encrypted one (its key never survived a restart),
//! or a plain-file cache from before entries carried their server. On init such a cache is
//! wiped.
//!
//! # Eviction
//!
//! The cache has a user-set byte cap (default 5 GiB). Least recently used entries (the later
//! of `lastPlayedAt` and `cachedAt`, oldest first) are evicted to make room before a
//! download, again after each completed download (the file's real size is known by then),
//! and when the cap is lowered. The file just downloaded is never evicted by its own
//! download.
//!
//! # Tauri-free
//!
//! This module knows nothing about Tauri. The cache directory arrives as an explicit
//! `PathBuf` (`OfflineCache::init`) and download progress is reported through a
//! `&dyn Fn(CacheProgress)` callback rather than an event emitter. The desktop app
//! re-attaches Tauri in its command wrappers.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

// ── Constants ────────────────────────────────────────────────────────────────

/// Default cache size cap: 5 GiB.
pub const DEFAULT_CAP_BYTES: u64 = 5 * 1024 * 1024 * 1024;

/// The on-disk format of the offline cache. Bump it to make the next launch wipe every
/// cache written by an older build.
const INDEX_VERSION: u32 = 3;

/// Suffix of a download in progress. Renamed away on success, swept on init otherwise.
const PART_SUFFIX: &str = ".part";

// ── Index types ───────────────────────────────────────────────────────────────

/// One entry in the offline index.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheEntry {
    /// Subsonic track ID.
    pub track_id: String,
    /// The server the track came from (`eko_net::urls::server_key`: its base URL). Track
    /// ids are only unique per server, so an entry is identified by server and id together.
    #[serde(default)]
    pub server: String,
    /// The cached audio file, named `<server hash>-<trackId>.<codec>` (relative to the
    /// cache dir).
    pub file_name: String,
    /// Byte count of the cached audio file.
    pub bytes: u64,
    /// Short codec identifier (e.g. `"flac"`, `"mp3"`).
    pub codec: String,
    /// Unix timestamp (seconds) when this entry was cached.
    pub cached_at: u64,
    /// Unix timestamp (seconds) when this entry was last played (0 = never).
    pub last_played_at: u64,
    /// True when `cachedAt` is present but the download may be incomplete
    /// (partial files produced by an interrupted download are removed on load).
    #[serde(default)]
    pub partial: bool,
    /// True if this was cached at a transcoded lower bitrate (not bit-perfect).
    #[serde(default)]
    pub transcoded: bool,
}

/// The full index persisted at `<cache>/offline/index.json`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    /// Cache format version. Absent (0) in every index written before plain files.
    #[serde(default)]
    version: u32,
    /// User-set cap in bytes (0 = use DEFAULT_CAP_BYTES).
    #[serde(default)]
    cap_bytes: u64,
    /// Whether to cache at a lower (transcoded) bitrate instead of original.
    #[serde(default)]
    transcode_mode: bool,
    entries: Vec<CacheEntry>,
}

impl Default for Index {
    fn default() -> Self {
        Index {
            version: INDEX_VERSION,
            cap_bytes: 0,
            transcode_mode: false,
            entries: Vec::new(),
        }
    }
}

// ── Stats returned to the frontend ──────────────────────────────────────────

/// Summary statistics for the offline cache.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    /// Total bytes of cached audio.
    pub used_bytes: u64,
    /// Configured cap in bytes.
    pub cap_bytes: u64,
    /// Number of cached tracks.
    pub track_count: usize,
    /// Whether transcode mode is enabled (space-saving, not bit-perfect).
    pub transcode_mode: bool,
}

// ── Download-progress event ──────────────────────────────────────────────────

/// Emitted to the frontend during a cache operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheProgress {
    pub track_id: String,
    pub bytes_downloaded: u64,
    pub bytes_total: u64,
    /// `"downloading"` | `"done"` | `"error"` | `"evicting"`.
    pub status: String,
    pub error: Option<String>,
}

// ── Writer (used during download) ────────────────────────────────────────────

/// Writes a download to `<final>.part` and renames it to its final name in `finish`.
///
/// The cache file only ever appears under its real name once it is complete and synced.
/// Dropping the writer without a successful `finish` (an error, a dropped connection, a
/// crash handled by the next init's sweep) removes the `.part` file.
pub struct CacheFileWriter {
    file: std::fs::File,
    tmp_path: PathBuf,
    final_path: PathBuf,
    finished: bool,
    /// Total bytes written so far.
    pub bytes_written: u64,
}

impl CacheFileWriter {
    pub fn create(final_path: &Path) -> io::Result<Self> {
        let mut tmp_name = final_path.as_os_str().to_owned();
        tmp_name.push(PART_SUFFIX);
        let tmp_path = PathBuf::from(tmp_name);
        let file = std::fs::File::create(&tmp_path)?;
        Ok(Self {
            file,
            tmp_path,
            final_path: final_path.to_path_buf(),
            finished: false,
            bytes_written: 0,
        })
    }

    /// Append the next chunk of the downloaded bytes, unchanged.
    pub fn write_chunk(&mut self, data: &[u8]) -> io::Result<()> {
        use std::io::Write;
        self.file.write_all(data)?;
        self.bytes_written += data.len() as u64;
        Ok(())
    }

    /// Sync the file, then rename it to its final name.
    pub fn finish(&mut self) -> io::Result<()> {
        self.file.sync_all()?;
        std::fs::rename(&self.tmp_path, &self.final_path)?;
        self.finished = true;
        Ok(())
    }
}

impl Drop for CacheFileWriter {
    fn drop(&mut self) {
        if !self.finished {
            let _ = std::fs::remove_file(&self.tmp_path);
        }
    }
}

// ── Shared state managed by Tauri ────────────────────────────────────────────

/// The offline-cache manager, registered as Tauri managed state. Cloning shares the same
/// index (it is a handle), which lets a command move the cache onto a blocking thread.
#[derive(Clone)]
pub struct OfflineCache {
    inner: Arc<Mutex<OfflineCacheInner>>,
}

pub(crate) struct OfflineCacheInner {
    cache_dir: PathBuf,
    index: Index,
}

impl OfflineCache {
    /// Initialise from the app cache dir. Creates the `offline/` subdirectory and
    /// loads the index if one exists. Partial-download entries (interrupted) are pruned.
    /// A cache in an older format is wiped (see the module docs).
    ///
    /// `cache_root` is the *app cache directory* — the caller resolves it (in the
    /// desktop app: `app.path().app_cache_dir().unwrap_or_else(|_| PathBuf::from("."))`).
    /// The `offline/` subdirectory is appended here so that the on-disk layout stays
    /// owned by this module and cannot drift from the caller's side.
    pub fn init(cache_root: PathBuf) -> Self {
        let cache_dir = cache_root.join("offline");
        let _ = std::fs::create_dir_all(&cache_dir);

        let index_path = cache_dir.join("index.json");
        let found: Option<Index> = std::fs::read_to_string(&index_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok());
        // An index from before plain files (no version, or older) belongs to the encrypted
        // cache, whose key never survived a restart: nothing in it can be played. Start empty.
        let mut index = match found {
            Some(index) if index.version == INDEX_VERSION => index,
            _ => {
                wipe_dir(&cache_dir);
                Index::default()
            }
        };
        sweep_part_files(&cache_dir);

        // Prune partial or missing entries.
        index.entries.retain(|e| {
            if e.partial {
                let _ = std::fs::remove_file(cache_dir.join(&e.file_name));
                return false;
            }
            cache_dir.join(&e.file_name).exists()
        });

        OfflineCache {
            inner: Arc::new(Mutex::new(OfflineCacheInner { cache_dir, index })),
        }
    }

    /// Check whether a track is cached. Returns the `CacheEntry` if found.
    pub fn get(&self, server: &str, track_id: &str) -> Option<CacheEntry> {
        let inner = self.inner.lock().unwrap();
        inner
            .index
            .entries
            .iter()
            .find(|e| is_entry(e, server, track_id))
            .cloned()
    }

    /// The path of a complete cached file, ready to play as an ordinary local file, and
    /// bump the track's `lastPlayedAt`.
    ///
    /// The file is opened and probed first. If the entry is partial, the file is missing or
    /// unreadable, or symphonia cannot make sense of it, the entry is evicted (index and
    /// file) and `None` comes back, so the caller streams the track instead.
    pub fn play_path(&self, server: &str, track_id: &str) -> Option<PathBuf> {
        let (path, codec) = {
            let inner = self.inner.lock().unwrap();
            let e = inner
                .index
                .entries
                .iter()
                .find(|e| is_entry(e, server, track_id) && !e.partial)?;
            (inner.cache_dir.join(&e.file_name), e.codec.clone())
        };
        if !probes(&path, &codec) {
            let _ = self.remove(Some(server), track_id);
            return None;
        }
        let mut inner = self.inner.lock().unwrap();
        if let Some(e) = inner
            .index
            .entries
            .iter_mut()
            .find(|e| is_entry(e, server, track_id))
        {
            e.last_played_at = now_secs();
        }
        let _ = flush_index_locked(&inner);
        Some(path)
    }

    /// Return all cached entries (for the "Offline" library view).
    pub fn list(&self) -> Vec<CacheEntry> {
        self.inner.lock().unwrap().index.entries.clone()
    }

    /// The entries of one server, or of every server when none is given (nothing connected).
    pub fn list_for(&self, server: Option<&str>) -> Vec<CacheEntry> {
        self.inner
            .lock()
            .unwrap()
            .index
            .entries
            .iter()
            .filter(|e| server.is_none_or(|s| e.server == s))
            .cloned()
            .collect()
    }

    /// Return aggregate statistics.
    pub fn stats(&self) -> CacheStats {
        let inner = self.inner.lock().unwrap();
        let used_bytes: u64 = inner.index.entries.iter().map(|e| e.bytes).sum();
        CacheStats {
            used_bytes,
            cap_bytes: cap_of(&inner),
            track_count: inner.index.entries.iter().filter(|e| !e.partial).count(),
            transcode_mode: inner.index.transcode_mode,
        }
    }

    /// Set the cache size cap in bytes. 0 resets to the default (5 GiB).
    pub fn set_cap(&self, bytes: u64) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        inner.index.cap_bytes = bytes;
        // Lowering the cap takes effect now, not at the next download.
        evict_locked(&mut inner, 0, None);
        flush_index_locked(&inner)
    }

    /// Set the transcode mode flag.
    ///
    /// **Nothing calls this today.** The `set_cache_bitrate` Tauri command and the UI toggle
    /// that drove it were removed because the flag was never acted on: `CacheEntry.transcoded`
    /// is hardcoded `false` at every construction site below and no `maxBitRate` is sent
    /// anywhere, so the toggle advertised a space/quality trade-off the cache could not make.
    ///
    /// It is kept — along with the `Index::transcode_mode` field it writes and
    /// `CacheEntry::transcoded` — so that the persisted `index.json` schema is untouched and
    /// quality tiers have somewhere to land if they are ever built for real. Building them
    /// means downgrading the signal-path seal for a cached-transcoded track and marking
    /// degraded files in the offline list; without that, the seal would claim bit-perfect for
    /// a track that is not.
    pub fn set_transcode_mode(&self, on: bool) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        inner.index.transcode_mode = on;
        flush_index_locked(&inner)
    }

    /// Remove a cached track (both the file and the index entry). With no server given
    /// (nothing connected), every server's copy of that id goes.
    pub fn remove(&self, server: Option<&str>, track_id: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        let cache_dir = inner.cache_dir.clone();
        inner.index.entries.retain(|e| {
            let hit = e.track_id == track_id && server.is_none_or(|s| e.server == s);
            if hit {
                let _ = std::fs::remove_file(cache_dir.join(&e.file_name));
            }
            !hit
        });
        flush_index_locked(&inner)
    }

    /// Insert or replace an index entry (used after a successful download).
    pub fn insert(&self, entry: CacheEntry) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(pos) = inner
            .index
            .entries
            .iter()
            .position(|e| is_entry(e, &entry.server, &entry.track_id))
        {
            inner.index.entries[pos] = entry;
        } else {
            inner.index.entries.push(entry);
        }
        flush_index_locked(&inner)
    }

    /// Clone the inner Arc for use in a background thread.
    pub(crate) fn inner_arc(&self) -> Arc<Mutex<OfflineCacheInner>> {
        self.inner.clone()
    }

    /// Return the cache directory path.
    pub fn cache_dir(&self) -> PathBuf {
        self.inner.lock().unwrap().cache_dir.clone()
    }
}

// ── Eviction and partial rows ────────────────────────────────────────────────

/// True when `e` is the cache entry for `track_id` on `server`.
fn is_entry(e: &CacheEntry, server: &str, track_id: &str) -> bool {
    e.track_id == track_id && e.server == server
}

fn cap_of(inner: &OfflineCacheInner) -> u64 {
    if inner.index.cap_bytes == 0 {
        DEFAULT_CAP_BYTES
    } else {
        inner.index.cap_bytes
    }
}

/// Evict least recently used complete entries (index and file) until `need_bytes` more would
/// fit under the cap. "Used" is the later of `lastPlayedAt` and `cachedAt`, so a track that
/// was never played counts from when it was cached and a fresh download is not first in line.
/// `keep` names a cache file that must survive (the one that was just downloaded), and in-flight
/// (partial) rows are never touched. If everything else is gone and the cache is still over
/// the cap (one file bigger than the cap), the kept file stays. The caller flushes the index.
/// Returns the bytes freed.
fn evict_locked(inner: &mut OfflineCacheInner, need_bytes: u64, keep: Option<&str>) -> u64 {
    let cap = cap_of(inner);
    let used: u64 = inner.index.entries.iter().map(|e| e.bytes).sum();
    if used + need_bytes <= cap {
        return 0;
    }
    let mut order: Vec<usize> = (0..inner.index.entries.len())
        .filter(|&i| {
            let e = &inner.index.entries[i];
            !e.partial && Some(e.file_name.as_str()) != keep
        })
        .collect();
    order.sort_by_key(|&i| {
        let e = &inner.index.entries[i];
        e.last_played_at.max(e.cached_at)
    });
    let mut still_over = (used + need_bytes).saturating_sub(cap);
    let mut freed = 0u64;
    let mut doomed: Vec<String> = Vec::new();
    for i in order {
        if still_over == 0 {
            break;
        }
        let e = &inner.index.entries[i];
        freed += e.bytes;
        still_over = still_over.saturating_sub(e.bytes);
        doomed.push(e.file_name.clone());
    }
    let cache_dir = inner.cache_dir.clone();
    inner.index.entries.retain(|e| {
        if doomed.contains(&e.file_name) {
            let _ = std::fs::remove_file(cache_dir.join(&e.file_name));
            false
        } else {
            true
        }
    });
    freed
}

fn mark_partial_locked(
    inner: &mut OfflineCacheInner,
    server: &str,
    track_id: &str,
    file_name: &str,
    codec: &str,
) {
    if inner
        .index
        .entries
        .iter()
        .any(|e| is_entry(e, server, track_id))
    {
        return;
    }
    inner.index.entries.push(CacheEntry {
        track_id: track_id.to_string(),
        server: server.to_string(),
        file_name: file_name.to_string(),
        bytes: 0,
        codec: codec.to_string(),
        cached_at: now_secs(),
        last_played_at: 0,
        partial: true,
        transcoded: false,
    });
    let _ = flush_index_locked(inner);
}

// ── Index persistence ─────────────────────────────────────────────────────────

fn flush_index_locked(inner: &OfflineCacheInner) -> Result<(), String> {
    let path = inner.cache_dir.join("index.json");
    let json = serde_json::to_string_pretty(&inner.index).map_err(|e| e.to_string())?;
    write_atomic(&path, json.as_bytes()).map_err(|e| e.to_string())
}

/// Write `bytes` to `path` through a sibling temp file and a rename, so a crash or failure
/// mid-write never leaves a torn file at `path`. `init` wipes the cache on an unreadable index.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut tmp_name = path.file_name().unwrap_or_default().to_os_string();
    tmp_name.push(".tmp");
    let tmp = path.with_file_name(tmp_name);
    let result = (|| {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

// ── Time helper ───────────────────────────────────────────────────────────────

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

// ── Error sanitising ──────────────────────────────────────────────────────────

/// Strip any URL out of an error message before it can be rendered.
///
/// **This is the load-bearing call at every download error site, not a tidy-up.** The URL
/// these functions are given is the pre-signed Subsonic `download` URL: it carries `u`
/// (username), `t` (the md5 of password + salt) and `s` (the salt). Under Subsonic's auth
/// scheme that triple is a **replayable credential** — anyone holding it can issue
/// requests as the user until the password changes. `reqwest`'s `Display` appends
/// `" for url ({url})"` to almost every error it produces, so a bare `e.to_string()` here
/// puts a live credential into the `offline-progress` event's `error` field, which reaches
/// `console.error` in the offline panel and any UI that renders it.
///
/// `eko-net::client::safe_message` fixes the same hazard on the Subsonic API path with
/// `reqwest::Error::without_url()`. This module needs one extra step: the streaming read
/// error arrives as a `std::io::Error` wrapping a `reqwest::Error`, where `without_url` is
/// not reachable — so the scrub is textual and applies to both shapes.
///
/// Cost to diagnosis: none. The failing server is already known to the caller (it is the
/// one they are downloading from), and the track id travels separately in every
/// `CacheProgress`.
fn scrub_urls(message: &str) -> String {
    const REDACTED: &str = "<url redacted>";
    let mut out = String::with_capacity(message.len());
    let mut rest = message;
    loop {
        // Earliest of the two schemes — note `find("http://")` does not match "https://".
        let start = match (rest.find("http://"), rest.find("https://")) {
            (Some(a), Some(b)) => a.min(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => break,
        };
        out.push_str(&rest[..start]);
        out.push_str(REDACTED);
        let tail = &rest[start..];
        // A URL ends at the first character that cannot be part of one.
        let end = tail
            .find(|c: char| c.is_whitespace() || matches!(c, ')' | '"' | '\'' | '<' | '>' | ','))
            .unwrap_or(tail.len());
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}

/// A `reqwest` error rendered safely: drop the URL `reqwest` itself attached, then scrub
/// anything URL-shaped that survived. See [`scrub_urls`].
fn safe_reqwest(e: reqwest::Error) -> String {
    scrub_urls(&e.without_url().to_string())
}

/// Any other error rendered safely — used for the streaming-read `io::Error`, which wraps
/// a `reqwest::Error` and so still carries the signed URL in its `Display`.
fn safe_message(e: impl std::fmt::Display) -> String {
    scrub_urls(&e.to_string())
}

// ── Download operations ───────────────────────────────────────────────────────

/// Callback used to report download progress to the host application.
///
/// The desktop app forwards each `CacheProgress` to the frontend as an
/// `offline-progress` Tauri event; a headless caller can ignore it.
pub type ProgressFn = dyn Fn(CacheProgress);

/// Thread-safe progress callback — required by [`OfflineCache::cache_album`],
/// which reports from a background thread.
pub type SharedProgressFn = Arc<dyn Fn(CacheProgress) + Send + Sync>;

impl OfflineCache {
    /// Download and cache a single track by its Subsonic ID.
    ///
    /// `download_url` must be a complete, authenticated Subsonic **`download`** endpoint
    /// URL — the one that returns the ORIGINAL file bytes, never a transcode. In the
    /// desktop app it is minted by `eko_net::urls::download_url` (the frontend cannot
    /// build it; signing needs the server password, which stays in Rust) and reaches the
    /// caller as `SubSong.downloadUrl` / `Track.downloadUrl`.
    ///
    /// **It must never be `streamSrcUrl`** — the `stream` endpoint, which the server may
    /// transcode. Substituting it would silently fill this cache with transcoded audio:
    /// every track would still download, play and sound right, so nothing would surface the
    /// breach, but the bit-perfect guarantee this cache exists to provide would be gone.
    ///
    /// `codec` is a short label like `"flac"` or `"mp3"`.
    ///
    /// `progress` is invoked at the same points the Tauri build emits
    /// `offline-progress` events (start, at most every 200 ms while downloading, and
    /// on completion).
    pub fn cache_track(
        &self,
        server: &str,
        track_id: String,
        download_url: String,
        codec: String,
        progress: &ProgressFn,
    ) -> Result<CacheEntry, String> {
        let track_id = track_id.trim().to_string();
        let inner = self.inner_arc();
        let cache_dir = self.cache_dir();
        download_one(
            progress,
            &inner,
            &cache_dir,
            server,
            track_id,
            download_url,
            codec,
        )
    }

    /// Cache every track in an album (sequential, background thread). Returns immediately;
    /// progress arrives on `progress` from that thread — hence [`SharedProgressFn`]
    /// rather than a borrowed callback.
    pub fn cache_album(
        &self,
        server: &str,
        track_ids: Vec<String>,
        download_urls: Vec<String>,
        codecs: Vec<String>,
        progress: SharedProgressFn,
    ) -> Result<(), String> {
        let cache = self;

        if track_ids.len() != download_urls.len() || track_ids.len() != codecs.len() {
            return Err("Mismatched track/url/codec arrays.".to_string());
        }
        // Extract Arc + path before spawning (the caller's handle is not Send).
        let cache_dir = cache.cache_dir();
        let inner = cache.inner_arc();
        let progress2 = progress.clone();
        let server = server.to_string();
        let ids = track_ids;
        let urls = download_urls;
        let cds = codecs;

        std::thread::spawn(move || {
            for ((id, url), codec) in ids.into_iter().zip(urls).zip(cds) {
                // Every id the frontend submitted must end in a terminal event (`done` or
                // `error`), or its "downloading" mark and the album menu item stay stuck.
                // A panic is caught for the same reason.
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    download_one(
                        &*progress2,
                        &inner,
                        &cache_dir,
                        &server,
                        id.clone(),
                        url,
                        codec,
                    )
                }))
                .unwrap_or_else(|_| Err("Download failed unexpectedly.".to_string()));
                if let Err(message) = result {
                    progress2(CacheProgress {
                        track_id: id,
                        bytes_downloaded: 0,
                        bytes_total: 0,
                        status: "error".into(),
                        error: Some(message),
                    });
                }
            }
        });
        Ok(())
    }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/// Delete everything inside the cache dir (files and folders), keeping the dir itself.
fn wipe_dir(dir: &Path) {
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Remove downloads that never finished (a crash left their `.part` file behind).
fn sweep_part_files(dir: &Path) {
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        if path.to_string_lossy().ends_with(PART_SUFFIX) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// True when `path` opens and symphonia recognises a container in it. Only the headers are
/// read, so this is cheap next to starting playback.
fn probes(path: &Path, codec: &str) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mss = symphonia::core::io::MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = symphonia::core::probe::Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    } else if !codec.is_empty() {
        hint.with_extension(codec);
    }
    symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &symphonia::core::formats::FormatOptions::default(),
            &symphonia::core::meta::MetadataOptions::default(),
        )
        .is_ok()
}

/// Sanitise a Subsonic track ID (typically a short UUID) for use as a filename.
/// Keeps alphanumerics, hyphens, and underscores; replaces everything else with `_`.
fn sanitize_id(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// A short, stable tag for a server (FNV-1a over its base URL), used to keep two servers'
/// files apart in the cache dir. Not a security boundary, only a namespace.
fn server_tag(server: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in server.trim_end_matches('/').bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{:010x}", h & 0xff_ffff_ffff)
}

/// The cache file name for a track: `<server tag>-<trackId>.<ext>`, all made filename-safe.
/// `codec` is the server's own format label (`"flac"`, `"m4a"`); it only picks the extension.
/// When there is none the extension is the neutral `audio`: symphonia probes the container
/// itself, so an honest placeholder beats a wrong label.
fn cache_file_name(server: &str, track_id: &str, codec: &str) -> String {
    let ext: String = codec
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect::<String>()
        .to_ascii_lowercase();
    let ext = if ext.is_empty() { "audio" } else { &ext };
    format!("{}-{}.{ext}", server_tag(server), sanitize_id(track_id))
}

/// Downloads may only come from the configured server's origin, the same rule the `stream://`
/// proxy applies. The URL arrives from the webview, so it is not trusted: without this check a
/// compromised page could make the app fetch any address and write the response to disk.
fn check_origin(server: &str, download_url: &str) -> Result<url::Origin, String> {
    let allowed = url::Url::parse(server).map_err(|_| "No server is configured.".to_string())?;
    let target = url::Url::parse(download_url)
        .map_err(|_| "The download address is invalid.".to_string())?;
    if target.origin() != allowed.origin() || !allowed.origin().is_tuple() {
        return Err("The download address is not on the configured server.".to_string());
    }
    Ok(allowed.origin())
}

/// Download one track for either path (`cache_track` on the caller's thread, `cache_album`
/// on its background thread) and index it.
///
/// Every outcome is accounted for. On success a `"done"` event is emitted and the entry is
/// returned. On failure the half-written `.part` file and the partial index row are removed
/// and the error comes back as `Err` (already scrubbed of the signed URL); the album path
/// turns that into an `"error"` event, the single-track path into a rejected command.
fn download_one(
    progress: &ProgressFn,
    inner: &Arc<Mutex<OfflineCacheInner>>,
    cache_dir: &Path,
    server: &str,
    track_id: String,
    download_url: String,
    codec: String,
) -> Result<CacheEntry, String> {
    let origin = check_origin(server, &download_url)?;
    let file_name = cache_file_name(server, &track_id, &codec);

    // Skip already-cached tracks, but say so. A skip MUST be a terminal event, not silence.
    //
    // The album path downloads sequentially on a spawned thread, so this check runs anywhere
    // from milliseconds to minutes after the frontend assembled the id list. The frontend
    // marks every id it submits as `"downloading"` and clears an id only on a `done`/`error`
    // event, so a silent return here would strand that id: the offline context menu would
    // show a permanently disabled "Downloading..." row for a track that is in fact cached.
    // `"done"` is the honest status: the track IS available offline by the time this returns.
    let existing = {
        let g = inner.lock().unwrap();
        g.index
            .entries
            .iter()
            .find(|e| is_entry(e, server, &track_id) && !e.partial)
            .cloned()
    };
    if let Some(entry) = existing {
        progress(CacheProgress {
            track_id,
            bytes_downloaded: 0,
            bytes_total: 0,
            status: "done".into(),
            error: None,
        });
        return Ok(entry);
    }

    // Make room for the file before it arrives. The size is not known yet, so reserve 50 MiB
    // as a pessimistic estimate (never more than half the cap, so a small cap does not empty
    // the cache for one track). The exact cap is enforced again once the file is in.
    {
        let mut g = inner.lock().unwrap();
        let reserve = (50u64 * 1024 * 1024).min(cap_of(&g) / 2);
        evict_locked(&mut g, reserve, Some(&file_name));
    }

    // Mark as partial in the index so a crash or restart cleans it up.
    mark_partial_locked(
        &mut inner.lock().unwrap(),
        server,
        &track_id,
        &file_name,
        &codec,
    );

    let result = fetch_to_cache(
        progress,
        cache_dir,
        origin,
        &track_id,
        &download_url,
        &file_name,
    );
    match result {
        Ok(bytes) => {
            let entry = CacheEntry {
                track_id: track_id.clone(),
                server: server.to_string(),
                file_name,
                bytes,
                codec,
                cached_at: now_secs(),
                last_played_at: 0,
                partial: false,
                transcoded: false,
            };
            {
                let mut g = inner.lock().unwrap();
                match g
                    .index
                    .entries
                    .iter()
                    .position(|e| is_entry(e, server, &track_id))
                {
                    Some(pos) => g.index.entries[pos] = entry.clone(),
                    None => g.index.entries.push(entry.clone()),
                }
                // The cap is enforced on every completed download, never the new file itself.
                evict_locked(&mut g, 0, Some(&entry.file_name));
                let _ = flush_index_locked(&g);
            }
            progress(CacheProgress {
                track_id,
                bytes_downloaded: entry.bytes,
                bytes_total: entry.bytes,
                status: "done".into(),
                error: None,
            });
            Ok(entry)
        }
        Err(message) => {
            // Drop the partial row so it is not counted or listed. The `.part` file was
            // already removed when the writer was dropped.
            let mut g = inner.lock().unwrap();
            let before = g.index.entries.len();
            g.index
                .entries
                .retain(|e| !(is_entry(e, server, &track_id) && e.partial));
            if g.index.entries.len() != before {
                let _ = flush_index_locked(&g);
            }
            Err(message)
        }
    }
}

/// The network half of a download: GET the file and write it to `<file_name>.part`, then
/// rename it into place, returning the byte count. Every error is already safe to render
/// (see [`scrub_urls`]).
fn fetch_to_cache(
    progress: &ProgressFn,
    cache_dir: &Path,
    origin: url::Origin,
    track_id: &str,
    download_url: &str,
    file_name: &str,
) -> Result<u64, String> {
    use std::io::Read as _;

    let path = cache_dir.join(file_name);

    progress(CacheProgress {
        track_id: track_id.to_string(),
        bytes_downloaded: 0,
        bytes_total: 0,
        status: "downloading".into(),
        error: None,
    });

    // Every `reqwest` error below goes through `safe_reqwest`: `download_url` is signed and
    // must never reach a rendered message.
    // A redirect off the configured origin is not followed (it ends as a non-success status).
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.url().origin() == origin && attempt.previous().len() < 10 {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(safe_reqwest)?;

    let resp = client.get(download_url).send().map_err(safe_reqwest)?;
    if !resp.status().is_success() {
        return Err(format!("Download failed: HTTP {}", resp.status()));
    }

    // Content-Length (best-effort, not guaranteed).
    let bytes_total: u64 = resp
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);

    let mut writer =
        CacheFileWriter::create(&path).map_err(|e| format!("Cannot create cache file: {e}"))?;

    let mut body = resp;
    let mut chunk = vec![0u8; 64 * 1024];
    let mut bytes_downloaded: u64 = 0;
    let mut last_emit = std::time::Instant::now();

    loop {
        match body.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                writer
                    .write_chunk(&chunk[..n])
                    .map_err(|e| format!("Write error: {e}"))?;
                bytes_downloaded += n as u64;
                // Report progress at most every 200 ms to avoid flooding the frontend.
                if last_emit.elapsed() >= Duration::from_millis(200) {
                    progress(CacheProgress {
                        track_id: track_id.to_string(),
                        bytes_downloaded,
                        bytes_total,
                        status: "downloading".into(),
                        error: None,
                    });
                    last_emit = std::time::Instant::now();
                }
            }
            // The writer's `Drop` removes the half-written `.part` file. `e` is an
            // `io::Error` wrapping a `reqwest::Error`, so its `Display` still carries the
            // signed URL: scrub it.
            Err(e) => return Err(format!("Download interrupted: {}", safe_message(e))),
        }
    }

    writer
        .finish()
        .map_err(|e| format!("Finalise error: {e}"))?;

    Ok(writer.bytes_written)
}

// ── Unit tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    /// The server most tests cache for.
    const SERVER: &str = "http://127.0.0.1:1";

    /// `init` appends `offline/` to the app cache dir itself. `init` only creates
    /// directories and reads the index, so this never touches the keychain.
    #[test]
    fn offline_cache_init_roots_at_offline_subdir() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        assert_eq!(cache.cache_dir(), dir.path().join("offline"));
        assert!(dir.path().join("offline").is_dir());
    }

    /// A failed index write must leave the previous index intact. `init` wipes the cache when
    /// the index does not parse, so a torn write would otherwise cost every cached track.
    #[test]
    fn failed_index_write_keeps_previous_index() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.json");
        std::fs::write(&path, "previous").unwrap();
        // A directory where the temp file must go makes the write fail before the rename.
        std::fs::create_dir(dir.path().join("index.json.tmp")).unwrap();
        assert!(write_atomic(&path, b"next").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "previous");
    }

    #[test]
    fn index_write_replaces_content_and_leaves_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.json");
        std::fs::write(&path, "previous").unwrap();
        write_atomic(&path, b"next").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "next");
        assert!(!dir.path().join("index.json.tmp").exists());
    }

    /// A pre-signed `download` URL of exactly the shape `eko-net::urls` mints: `u`, `t`
    /// (md5 of password + salt — 32 hex chars) and `s`. The `t` is the replayable part.
    const SIGNED_URL: &str = "https://music.example.com/rest/download?u=rod&t=5f4dcc3b5aa765d61d8327deb882cf99&s=abc123&v=1.16.1&c=eko&f=json&id=so-1";

    /// No error message emitted by the offline cache may carry a signed URL.
    ///
    /// The `t` parameter is `md5(password + salt)`; with `u` and `s` alongside it, that
    /// triple is a **replayable credential** for the user's server until they change their
    /// password. These messages reach the webview via the `offline-progress` event's
    /// `error` field and `console.error` in the offline panel, so a leak here
    /// puts a live credential in the DOM and in the devtools log.
    ///
    /// Asserted two ways so the test cannot be satisfied by cosmetics: the literal `t=`
    /// must be gone, and so must any 32-character hex run (the token itself, however it
    /// were re-encoded).
    fn assert_no_credential(message: &str) {
        assert!(
            !message.contains("t="),
            "error message carries an auth-token parameter: {message}"
        );
        assert!(
            !message.contains("music.example.com"),
            "error message carries the server URL: {message}"
        );
        let hex_run = message
            .as_bytes()
            .windows(32)
            .any(|w| w.iter().all(|b| b.is_ascii_hexdigit()));
        assert!(
            !hex_run,
            "error message carries a 32-char hex run — that is the md5 token: {message}"
        );
    }

    /// A skipped already-cached track must emit a **terminal** progress event, not silence.
    ///
    /// `cache_album` marks every id it is handed as `"downloading"` on the frontend and clears
    /// an id only when a `done`/`error` event arrives. `download_one` skips ids it already
    /// holds — and it runs sequentially on a spawned thread, so that check can fire minutes
    /// after the frontend built the list. A silent `return` therefore strands the id as
    /// "downloading" forever, which in the UI is a permanently disabled "Downloading…" row on a
    /// track that is cached and idle. No frontend pre-filter can close that window; only this
    /// event can.
    #[test]
    fn a_skipped_already_cached_track_still_emits_a_terminal_event() {
        let dir = tempfile::tempdir().expect("tempdir");
        let cache_dir = dir.path().to_path_buf();

        let mut index = Index::default();
        index.entries.push(CacheEntry {
            track_id: "so-1".into(),
            server: SERVER.into(),
            file_name: "so-1.flac".into(),
            bytes: 10,
            codec: "flac".into(),
            cached_at: 1,
            last_played_at: 0,
            partial: false,
            transcoded: false,
        });
        let inner = Arc::new(Mutex::new(OfflineCacheInner {
            cache_dir: cache_dir.clone(),
            index,
        }));

        let seen: Arc<Mutex<Vec<CacheProgress>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let progress: Box<ProgressFn> = Box::new(move |p: CacheProgress| {
            sink.lock().unwrap().push(p);
        });

        // A URL that could never succeed — if the skip path did not fire, this would attempt a
        // request and the emitted status would be "error", not "done".
        let _ = download_one(
            &*progress,
            &inner,
            &cache_dir,
            SERVER,
            "so-1".into(),
            "http://127.0.0.1:1/unreachable".into(),
            "flac".into(),
        );

        let events = seen.lock().unwrap();
        assert_eq!(
            events.len(),
            1,
            "a skip must emit exactly one event, got {events:?}"
        );
        assert_eq!(events[0].track_id, "so-1");
        assert_eq!(
            events[0].status, "done",
            "the track IS available offline once this returns, so `done` is the honest status"
        );
        assert!(events[0].error.is_none());
        // Nothing was downloaded, so no file was written and no request was made.
        assert!(!cache_dir.join("so-1.flac").exists());
    }

    /// The counterpart: a **partial** entry is not a skip. `download_one`'s predicate is
    /// `track_id == … && !partial`, matching `isOffline` on the frontend, so an interrupted
    /// download must be retried rather than reported done.
    #[test]
    fn a_partial_entry_is_not_skipped_and_does_not_report_done() {
        let dir = tempfile::tempdir().expect("tempdir");
        let cache_dir = dir.path().to_path_buf();

        let mut index = Index::default();
        index.entries.push(CacheEntry {
            track_id: "so-1".into(),
            server: SERVER.into(),
            file_name: "so-1.flac".into(),
            bytes: 0,
            codec: "flac".into(),
            cached_at: 1,
            last_played_at: 0,
            partial: true,
            transcoded: false,
        });
        let inner = Arc::new(Mutex::new(OfflineCacheInner {
            cache_dir: cache_dir.clone(),
            index,
        }));

        let seen: Arc<Mutex<Vec<CacheProgress>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let progress: Box<ProgressFn> = Box::new(move |p: CacheProgress| {
            sink.lock().unwrap().push(p);
        });

        let _ = download_one(
            &*progress,
            &inner,
            &cache_dir,
            SERVER,
            "so-1".into(),
            "http://127.0.0.1:1/unreachable".into(),
            "flac".into(),
        );

        let events = seen.lock().unwrap();
        let statuses: Vec<&str> = events.iter().map(|e| e.status.as_str()).collect();
        assert!(
            statuses.contains(&"downloading"),
            "a partial entry must be retried, not skipped: {statuses:?}"
        );
        assert!(
            !statuses.contains(&"done"),
            "an unreachable retry must not report done: {statuses:?}"
        );
        // The error path is still credential-scrubbed.
        for e in events.iter() {
            if let Some(msg) = &e.error {
                assert_no_credential(msg);
            }
        }
    }

    /// `index.json` written by any released build must still deserialise into `Index`.
    ///
    /// `init` parses with `.ok().unwrap_or_default()`, so a parse failure is not an error the
    /// user sees: it silently yields an EMPTY index, orphaning every cached file on disk and
    /// making the cache look wiped. That makes the tolerance of this struct load-bearing, and
    /// the two directions below are the ones a schema change would break.
    ///
    /// The second case is the interesting one. `transcode_mode` was kept when the toggle that
    /// wrote it was removed, on the stated grounds that dropping the field would break every
    /// existing user's index. **That reason does not hold** — serde ignores unknown fields
    /// unless `#[serde(deny_unknown_fields)]` is set, and it is not set here (nor anywhere in
    /// this workspace), so an `Index` without the field parses an index.json that has it and
    /// simply discards the value. The field stays for the honest reasons — a documented place
    /// for quality tiers to land, and no reason to churn the schema — not for compatibility.
    #[test]
    fn an_index_json_from_an_older_build_still_deserialises() {
        // Forward: an index.json carrying `transcodeMode` (every build to date wrote it)
        // parses with its entries intact.
        let old = r#"{
            "capBytes": 1024,
            "transcodeMode": true,
            "entries": [{
                "trackId": "so-1",
                "fileName": "so-1.flac",
                "bytes": 42,
                "codec": "flac",
                "cachedAt": 1,
                "lastPlayedAt": 0
            }]
        }"#;
        let parsed: Index = serde_json::from_str(old).expect("an older index.json must parse");
        assert_eq!(parsed.cap_bytes, 1024);
        assert!(parsed.transcode_mode);
        assert_eq!(parsed.entries.len(), 1, "entries must survive the parse");
        assert_eq!(parsed.entries[0].track_id, "so-1");
        // Absent optional flags default rather than failing the whole parse.
        assert!(!parsed.entries[0].partial);
        assert!(!parsed.entries[0].transcoded);

        // Backward: the same JSON against a shape that has DROPPED `transcode_mode`. This is
        // what removing the field would actually do — parse fine, ignore the value.
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct IndexWithoutTranscodeMode {
            #[serde(default)]
            cap_bytes: u64,
            entries: Vec<CacheEntry>,
        }
        let trimmed: IndexWithoutTranscodeMode = serde_json::from_str(old)
            .expect("dropping transcode_mode does NOT break an older index.json");
        assert_eq!(trimmed.cap_bytes, 1024);
        assert_eq!(trimmed.entries.len(), 1);
    }

    #[test]
    fn scrub_urls_removes_a_signed_url_from_any_message_shape() {
        // reqwest's own Display shape.
        assert_no_credential(&scrub_urls(&format!(
            "error sending request for url ({SIGNED_URL})"
        )));
        // The io::Error wrapper shape the streaming read produces.
        assert_no_credential(&scrub_urls(&format!(
            "Download interrupted: error reading a body from connection for url ({SIGNED_URL})"
        )));
        // Bare, and repeated.
        assert_no_credential(&scrub_urls(&format!("{SIGNED_URL} {SIGNED_URL}")));

        // Diagnostically useful text either side of the URL survives.
        let scrubbed = scrub_urls(&format!("error sending request for url ({SIGNED_URL})"));
        assert!(scrubbed.starts_with("error sending request for url ("));
        assert!(scrubbed.ends_with(')'));
        assert!(scrubbed.contains("<url redacted>"));

        // A message with no URL is returned untouched.
        assert_eq!(
            scrub_urls("Write error: No space left on device"),
            "Write error: No space left on device"
        );
    }

    /// The same guarantee against a *real* `reqwest::Error`, not a synthesised string —
    /// this is what pins `safe_reqwest` rather than just the scrubber under it.
    #[test]
    fn a_real_request_error_never_carries_the_signed_url_or_auth_token() {
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_millis(500))
            .build()
            .expect("client builds");
        // Port 1 refuses instantly: no DNS, no network, no timeout.
        let url = SIGNED_URL.replace("https://music.example.com", "http://127.0.0.1:1");
        let err = client
            .get(&url)
            .send()
            .expect_err("a connection to port 1 must fail");

        // The hazard is real: reqwest's own rendering does carry the token.
        assert!(
            err.to_string()
                .contains("t=5f4dcc3b5aa765d61d8327deb882cf99"),
            "reqwest stopped appending the URL — this test's premise needs rechecking: {err}"
        );

        let safe = safe_reqwest(err);
        assert!(
            !safe.contains("t=5f4dcc3b5aa765d61d8327deb882cf99"),
            "safe_reqwest leaked the auth token: {safe}"
        );
        assert!(
            !safe.contains("127.0.0.1:1"),
            "safe_reqwest leaked the URL: {safe}"
        );
        let hex_run = safe
            .as_bytes()
            .windows(32)
            .any(|w| w.iter().all(|b| b.is_ascii_hexdigit()));
        assert!(!hex_run, "safe_reqwest leaked a 32-char hex run: {safe}");
    }

    // ── Plain-file cache ───────────────────────────────────────────────────

    /// A tiny valid mono 16-bit WAV (silence), so the probe in `play_path` has something real.
    fn tiny_wav() -> Vec<u8> {
        let data_len: u32 = 2 * 4410;
        let mut w = Vec::new();
        w.extend_from_slice(b"RIFF");
        w.extend_from_slice(&(36 + data_len).to_le_bytes());
        w.extend_from_slice(b"WAVEfmt ");
        w.extend_from_slice(&16u32.to_le_bytes());
        w.extend_from_slice(&1u16.to_le_bytes()); // PCM
        w.extend_from_slice(&1u16.to_le_bytes()); // mono
        w.extend_from_slice(&44100u32.to_le_bytes());
        w.extend_from_slice(&(44100u32 * 2).to_le_bytes());
        w.extend_from_slice(&2u16.to_le_bytes());
        w.extend_from_slice(&16u16.to_le_bytes());
        w.extend_from_slice(b"data");
        w.extend_from_slice(&data_len.to_le_bytes());
        w.extend((0..data_len).map(|i| (i % 7) as u8));
        w
    }

    /// Write `bytes` through the cache writer and index them, as a finished download would.
    fn cache_bytes(cache: &OfflineCache, track_id: &str, codec: &str, bytes: &[u8]) -> CacheEntry {
        cache_bytes_on(cache, SERVER, track_id, codec, bytes)
    }

    fn cache_bytes_on(
        cache: &OfflineCache,
        server: &str,
        track_id: &str,
        codec: &str,
        bytes: &[u8],
    ) -> CacheEntry {
        let file_name = cache_file_name(server, track_id, codec);
        let mut writer = CacheFileWriter::create(&cache.cache_dir().join(&file_name)).unwrap();
        for chunk in bytes.chunks(10_000) {
            writer.write_chunk(chunk).unwrap();
        }
        writer.finish().unwrap();
        let entry = CacheEntry {
            track_id: track_id.into(),
            server: server.into(),
            file_name,
            bytes: writer.bytes_written,
            codec: codec.into(),
            cached_at: 1,
            last_played_at: 0,
            partial: false,
            transcoded: false,
        };
        cache.insert(entry.clone()).unwrap();
        entry
    }

    /// The bytes that go in through the writer come back out of the file the player opens
    /// (`Source::File`, i.e. `std::fs::File`), identical, and the path is the one the index
    /// names.
    #[test]
    fn cached_file_round_trips() {
        use std::io::Read;
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let wav = tiny_wav();
        let entry = cache_bytes(&cache, "so-1", "wav", &wav);
        assert_eq!(entry.bytes, wav.len() as u64);

        let path = cache
            .play_path(SERVER, "so-1")
            .expect("a good cached file plays");
        assert_eq!(path, dir.path().join("offline").join(&entry.file_name));
        let mut back = Vec::new();
        std::fs::File::open(&path)
            .unwrap()
            .read_to_end(&mut back)
            .unwrap();
        assert_eq!(back, wav);
    }

    /// A download in progress lives under `.part`. Until `finish` the final name does not
    /// exist, and a writer dropped early leaves nothing behind.
    #[test]
    fn a_half_written_download_never_has_the_final_name() {
        let dir = tempfile::tempdir().unwrap();
        let final_path = dir.path().join("so-1.flac");
        {
            let mut writer = CacheFileWriter::create(&final_path).unwrap();
            writer.write_chunk(b"half").unwrap();
            assert!(!final_path.exists());
        }
        assert!(!final_path.exists());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    /// An index with no `version` is from the encrypted cache, whose files can never be
    /// decrypted again. Init wipes the dir and starts empty.
    #[test]
    fn old_index_version_wipes_cache() {
        let dir = tempfile::tempdir().unwrap();
        let offline = dir.path().join("offline");
        std::fs::create_dir_all(&offline).unwrap();
        std::fs::write(
            offline.join("index.json"),
            r#"{"capBytes":0,"entries":[{"trackId":"so-1","fileName":"so-1.enc","bytes":3,"codec":"flac","cachedAt":1,"lastPlayedAt":0}]}"#,
        )
        .unwrap();
        std::fs::write(offline.join("so-1.enc"), b"old").unwrap();
        std::fs::write(offline.join("stray.bin"), b"x").unwrap();

        let cache = OfflineCache::init(dir.path().to_path_buf());

        assert!(cache.list().is_empty());
        assert_eq!(std::fs::read_dir(&offline).unwrap().count(), 0);
        // A current-version index survives a restart.
        let wav = tiny_wav();
        cache_bytes(&cache, "so-2", "wav", &wav);
        let again = OfflineCache::init(dir.path().to_path_buf());
        assert_eq!(again.list().len(), 1);
        assert!(offline
            .join(cache_file_name(SERVER, "so-2", "wav"))
            .exists());
    }

    /// A file that is not audio is not played: `play_path` evicts the entry and its file.
    #[test]
    fn play_path_evicts_a_file_that_does_not_probe() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        cache_bytes(&cache, "so-1", "flac", &[0u8; 4096]);

        assert!(cache.play_path(SERVER, "so-1").is_none());
        assert!(cache.get(SERVER, "so-1").is_none());
        assert!(!dir
            .path()
            .join("offline")
            .join(cache_file_name(SERVER, "so-1", "flac"))
            .exists());
    }

    #[test]
    fn play_path_evicts_an_entry_whose_file_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let entry = cache_bytes(&cache, "so-1", "wav", &tiny_wav());
        std::fs::remove_file(cache.cache_dir().join(&entry.file_name)).unwrap();

        assert!(cache.play_path(SERVER, "so-1").is_none());
        assert!(cache.get(SERVER, "so-1").is_none());
    }

    #[test]
    fn cache_file_names_are_filename_safe() {
        let tag = server_tag(SERVER);
        assert_eq!(
            cache_file_name(SERVER, "so-1", "FLAC"),
            format!("{tag}-so-1.flac")
        );
        assert_eq!(
            cache_file_name(SERVER, "a/b..c", "audio/mpeg"),
            format!("{tag}-a_b__c.audiompe")
        );
        // No format label: a neutral extension, never a guessed one.
        assert_eq!(cache_file_name(SERVER, "x", ""), format!("{tag}-x.audio"));
    }

    // ── Failure handling and the size cap ───────────────────────────────────

    /// A throwaway HTTP server on localhost. Each entry in `responses` is served to one
    /// connection, in order: `(declared Content-Length, bytes actually sent)`. Sending fewer
    /// bytes than declared and closing makes the client's body read fail mid-stream.
    fn serve(responses: Vec<(usize, Vec<u8>)>) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for (declared, body) in responses {
                let Ok((mut conn, _)) = listener.accept() else {
                    return;
                };
                let mut buf = [0u8; 2048];
                let _ = conn.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n"
                );
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(&body);
            }
        });
        format!("http://{addr}")
    }

    fn collect() -> (Arc<Mutex<Vec<CacheProgress>>>, SharedProgressFn) {
        let seen: Arc<Mutex<Vec<CacheProgress>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        (seen, Arc::new(move |p| sink.lock().unwrap().push(p)))
    }

    /// A connection that drops mid-body must fail the download visibly and leave nothing
    /// behind: no `.part`, no final file, no half-finished index row.
    #[test]
    fn a_download_cut_short_reports_an_error_and_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let base = serve(vec![(1000, vec![7u8; 100])]);
        let url = format!("{base}/dl");
        let (_, progress) = collect();

        let result = cache.cache_track(&base, "so-1".into(), url, "wav".into(), &*progress);

        assert!(result.is_err(), "a truncated body must be an error");
        assert!(cache.list().is_empty(), "no partial row may remain");
        assert_eq!(
            std::fs::read_dir(cache.cache_dir()).unwrap().count(),
            1,
            "only index.json may be left in the cache dir"
        );
    }

    /// The album path must end every id in a terminal event, including when the body read
    /// fails, or the frontend keeps the track "downloading" for the whole session.
    #[test]
    fn an_album_download_that_fails_still_ends_in_a_terminal_event() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let wav = tiny_wav();
        let base = serve(vec![(1000, vec![7u8; 100]), (wav.len(), wav)]);
        let (seen, progress) = collect();

        cache
            .cache_album(
                &base,
                vec!["so-1".into(), "so-2".into()],
                vec![format!("{base}/a"), format!("{base}/b")],
                vec!["wav".into(), "wav".into()],
                progress,
            )
            .unwrap();

        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        let terminal = |id: &str| {
            seen.lock()
                .unwrap()
                .iter()
                .find(|p| p.track_id == id && (p.status == "done" || p.status == "error"))
                .cloned()
        };
        while (terminal("so-1").is_none() || terminal("so-2").is_none())
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(20));
        }
        let first = terminal("so-1").expect("the failed track must end in a terminal event");
        assert_eq!(first.status, "error");
        assert!(first.error.is_some());
        assert_eq!(
            terminal("so-2").expect("the next track still runs").status,
            "done"
        );
        let listed = cache.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].track_id, "so-2");
    }

    /// Finishing a download over the cap evicts the least recently used other entry, never
    /// the file that just arrived.
    #[test]
    fn a_completed_download_enforces_the_cap() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let wav = tiny_wav();
        let size = wav.len() as u64;
        cache_bytes(&cache, "old", "wav", &wav);
        cache_bytes(&cache, "newer", "wav", &wav);
        {
            let mut g = cache.inner.lock().unwrap();
            g.index.entries[0].cached_at = 100;
            g.index.entries[1].cached_at = 200;
        }
        // The pre-download pass reserves half the cap (2 files), which still fits next to
        // the two cached ones, so it evicts nothing. Only the real size of the download,
        // 3 files, crosses the cap. Only the pass after the download can free the space.
        cache.set_cap(size * 4).unwrap();
        let big = vec![3u8; (size * 3) as usize];
        let base = serve(vec![(big.len(), big.clone())]);
        let url = format!("{base}/dl");
        let (_, progress) = collect();

        cache
            .cache_track(&base, "fresh".into(), url, "wav".into(), &*progress)
            .unwrap();

        let ids: Vec<String> = cache.list().into_iter().map(|e| e.track_id).collect();
        assert!(
            ids.contains(&"fresh".to_string()),
            "the new file stays: {ids:?}"
        );
        assert!(ids.contains(&"newer".to_string()), "{ids:?}");
        assert!(
            !ids.contains(&"old".to_string()),
            "the oldest goes: {ids:?}"
        );
        assert!(cache.stats().used_bytes <= size * 4);
        assert!(!cache
            .cache_dir()
            .join(cache_file_name(SERVER, "old", "wav"))
            .exists());
    }

    /// Lowering the cap frees space immediately.
    #[test]
    fn lowering_the_cap_evicts_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let wav = tiny_wav();
        let size = wav.len() as u64;
        cache_bytes(&cache, "a", "wav", &wav);
        cache_bytes(&cache, "b", "wav", &wav);
        assert_eq!(cache.stats().track_count, 2);

        cache.set_cap(size).unwrap();

        assert_eq!(cache.stats().track_count, 1);
        assert!(cache.stats().used_bytes <= size);
    }

    /// Track ids are only unique per server. The same id on two servers is two entries with
    /// two files, and each server only ever finds its own.
    #[test]
    fn the_same_track_id_on_two_servers_is_two_entries() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let wav = tiny_wav();
        let a = cache_bytes_on(&cache, "https://a.example.com", "123", "wav", &wav);
        let b = cache_bytes_on(&cache, "https://b.example.com", "123", "wav", &wav);
        assert_ne!(a.file_name, b.file_name);

        let path = cache.play_path("https://a.example.com", "123").unwrap();
        assert_eq!(path, cache.cache_dir().join(&a.file_name));
        assert!(cache.play_path("https://c.example.com", "123").is_none());

        // Removing one server's copy leaves the other playable.
        cache.remove(Some("https://a.example.com"), "123").unwrap();
        assert!(cache.play_path("https://a.example.com", "123").is_none());
        assert!(cache.play_path("https://b.example.com", "123").is_some());
        assert_eq!(cache.list_for(Some("https://b.example.com")).len(), 1);
    }

    /// An index from the previous format (version 2, no server on its entries) is wiped
    /// rather than guessed at.
    #[test]
    fn a_version_two_index_is_wiped() {
        let dir = tempfile::tempdir().unwrap();
        let offline = dir.path().join("offline");
        std::fs::create_dir_all(&offline).unwrap();
        std::fs::write(
            offline.join("index.json"),
            r#"{"version":2,"capBytes":0,"entries":[{"trackId":"so-1","fileName":"so-1.wav","bytes":3,"codec":"wav","cachedAt":1,"lastPlayedAt":0}]}"#,
        )
        .unwrap();
        std::fs::write(offline.join("so-1.wav"), b"old").unwrap();

        let cache = OfflineCache::init(dir.path().to_path_buf());

        assert!(cache.list().is_empty());
        assert!(!offline.join("so-1.wav").exists());
    }

    /// Downloads are only allowed from the configured server's own origin. The URL comes
    /// from the webview, so anything else is refused before a request is made.
    #[test]
    fn a_download_off_the_configured_origin_is_refused() {
        let server = "https://music.example.com/navidrome/";
        assert!(check_origin(server, "https://music.example.com/rest/download?id=1").is_ok());
        for bad in [
            "https://evil.example.net/rest/download?id=1",
            "http://music.example.com/rest/download?id=1",
            "https://music.example.com:8443/rest/download?id=1",
            "https://music.example.com.evil.net/rest/download",
            "http://192.168.1.1/admin",
            "file:///etc/passwd",
            "not a url",
        ] {
            assert!(check_origin(server, bad).is_err(), "{bad}");
        }
        assert!(check_origin("", "https://music.example.com/x").is_err());

        // Through the real entry points: refused, nothing written, nothing indexed.
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let (_, progress) = collect();
        let result = cache.cache_track(
            server,
            "so-1".into(),
            "http://127.0.0.1:1/steal".into(),
            "wav".into(),
            &*progress,
        );
        assert!(result.is_err());
        assert!(cache.list().is_empty());
    }

    /// An album with a URL off the server ends that id in an error event.
    #[test]
    fn an_album_url_off_the_configured_origin_ends_in_an_error_event() {
        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let (seen, progress) = collect();
        cache
            .cache_album(
                "https://music.example.com",
                vec!["so-1".into()],
                vec!["http://127.0.0.1:1/steal".into()],
                vec!["wav".into()],
                progress,
            )
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while seen.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        let events = seen.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].status, "error");
    }

    /// A URL on the configured server that redirects somewhere else must not be followed:
    /// the origin check on the first URL would mean nothing if a 302 could leave it.
    #[test]
    fn a_redirect_off_the_configured_origin_is_not_followed() {
        use std::io::{Read, Write};
        // The redirect target answers like a real file server, so a followed redirect would
        // succeed and the test would fail quickly instead of hanging.
        let elsewhere_url = serve(vec![(5, b"stole".to_vec())]) + "/steal";

        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.local_addr().unwrap());
        std::thread::spawn(move || {
            if let Ok((mut conn, _)) = server.accept() {
                let mut buf = [0u8; 2048];
                let _ = conn.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 302 Found\r\nLocation: {elsewhere_url}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                let _ = conn.write_all(head.as_bytes());
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let cache = OfflineCache::init(dir.path().to_path_buf());
        let (_, progress) = collect();
        let result = cache.cache_track(
            &base,
            "so-1".into(),
            format!("{base}/dl"),
            "wav".into(),
            &*progress,
        );

        assert!(
            result.is_err(),
            "a cross-origin redirect must fail the download"
        );
        assert!(cache.list().is_empty());
    }
}
