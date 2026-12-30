//! Cover-art cache behind the `stream://` proxy.
//!
//! A cover is looked up in memory, then in `<app-cache>/covers/`, and only then fetched
//! from the server. Audio never comes through here.
//!
//! - **What is cached.** Only a success response with an `image/*` content type. Subsonic
//!   servers report errors as HTTP 200 with an XML or JSON body, so the status alone does
//!   not say that a body is a cover.
//! - **Expiry.** A cover is fetched again once it is [`TTL_SECS`] old, counted from when it
//!   was fetched and not from when it was last shown. If that fetch fails, the old copy is
//!   served and the failed response is not kept.
//! - **Size.** Both layers have a byte cap. Memory drops the least recently used cover, disk
//!   the one fetched longest ago.
//! - **Credentials.** The upstream URL carries the user name, salt and token. None of them
//!   reaches a key, a file name or a file: see [`cache_key`].
//!
//! Losing a cache file costs one request, so every disk problem is treated as a miss.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{fs, io};

use serde::{Deserialize, Serialize};
use tauri::http::{header, Response, StatusCode};

use crate::stream::COVER_ART_PATH_SUFFIX;

/// Memory cap. Several hundred covers at the album grid's 300 px, fewer at the 600 px the
/// album page asks for.
const MEMORY_CAP_BYTES: u64 = 16 * 1024 * 1024;

/// Disk cap, headers included.
const DISK_CAP_BYTES: u64 = 256 * 1024 * 1024;

/// How long a fetched cover is used before the server is asked again: 7 days.
const TTL_SECS: u64 = 7 * 24 * 60 * 60;

/// The longest the webview may reuse a cover without asking the proxy: 1 day.
const WEBVIEW_MAX_AGE_SECS: u64 = 24 * 60 * 60;

/// Pooled connections serve bursts, such as scrolling the album grid. Keeping them any
/// longer risks reusing one that died while the Mac slept or changed network.
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(10);

/// Ends a request on a dead pooled connection. Generous, because a small server can take a
/// while to resize a screenful of covers.
const FETCH_TIMEOUT: Duration = Duration::from_secs(60);

/// Timeout when there is an expired copy to show instead: an unreachable server should not
/// keep a cover we already have off the screen for long.
const REFRESH_TIMEOUT: Duration = Duration::from_secs(5);

const COVER_EXTENSION: &str = "cover";
const PART_EXTENSION: &str = "part";

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Seconds since the Unix epoch, the clock every `now` in this module is on.
pub fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Cache key for a cover URL: size, server (origin and base path) and cover id. `None` for
/// any other endpoint.
///
/// Leaving out the auth params is what lets a cover be found again at all, since every
/// minted URL has a fresh salt. The base path is in because two servers can share a host
/// under different paths and use the same ids.
///
/// The id goes last because it is the only part that can contain a space, so two different
/// covers can't produce the same key.
pub fn cache_key(url: &url::Url) -> Option<String> {
    let base_path = url.path().strip_suffix(COVER_ART_PATH_SUFFIX)?;
    let param = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
            .filter(|v| !v.is_empty())
    };
    let (size, id) = (param("size")?, param("id")?);
    let origin = url.origin().ascii_serialization();
    Some(format!("{size} {origin}{base_path} {id}"))
}

fn is_image(content_type: &str) -> bool {
    content_type
        .get(.."image/".len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("image/"))
}

struct Cover {
    content_type: String,
    bytes: Vec<u8>,
    /// When the server sent it, in Unix seconds.
    fetched_at: u64,
}

impl Cover {
    /// Seconds until this cover has to be fetched again, 0 once it has expired. A fetch time
    /// in the future means the clock was wrong at some point, and counts as expired.
    fn remaining_secs(&self, now: u64) -> u64 {
        now.checked_sub(self.fetched_at)
            .map_or(0, |age| TTL_SECS.saturating_sub(age))
    }

    fn response(&self, now: u64) -> Result<Response<Vec<u8>>, BoxError> {
        // The webview's own copy must not outlive ours, so near the end of the TTL it gets
        // only what is left. For an expired cover that is 0, and the next view asks again.
        let max_age = self.remaining_secs(now).min(WEBVIEW_MAX_AGE_SECS);
        Ok(Response::builder()
            .status(StatusCode::OK)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CONTENT_TYPE, &self.content_type)
            .header(header::CONTENT_LENGTH, self.bytes.len())
            .header(header::CACHE_CONTROL, format!("private, max-age={max_age}"))
            .body(self.bytes.clone())?)
    }
}

/// What the server answered with.
enum Fetched {
    Cover(Cover),
    /// Anything that is not a cover, ready to pass on as it is.
    Other(Response<Vec<u8>>),
}

// ── Byte-capped map ──────────────────────────────────────────────────────────

struct Entry<V> {
    seq: u64,
    size: u64,
    value: V,
}

/// A map with a cap on the total size of its values. Going over drops the entries that were
/// inserted (or [`touch`](Self::touch)ed) longest ago.
struct ByteCapped<V> {
    cap: u64,
    total: u64,
    next_seq: u64,
    entries: HashMap<String, Entry<V>>,
    /// Entry keys by `seq`, so the oldest is always first.
    order: BTreeMap<u64, String>,
}

impl<V> ByteCapped<V> {
    fn new(cap: u64) -> Self {
        Self {
            cap,
            total: 0,
            next_seq: 0,
            entries: HashMap::new(),
            order: BTreeMap::new(),
        }
    }

    /// Add or replace an entry and return the keys dropped to stay under the cap. An entry
    /// larger than the whole cap is itself the one dropped, rather than emptying the map.
    fn insert(&mut self, key: String, size: u64, value: V) -> Vec<String> {
        self.remove(&key);
        if size > self.cap {
            return vec![key];
        }
        let seq = self.next_seq;
        self.next_seq += 1;
        self.total += size;
        self.order.insert(seq, key.clone());
        self.entries.insert(key, Entry { seq, size, value });

        let mut dropped = Vec::new();
        while self.total > self.cap {
            let Some((_, oldest)) = self.order.pop_first() else {
                break;
            };
            self.remove(&oldest);
            dropped.push(oldest);
        }
        dropped
    }

    /// Look an entry up and make it the last to be dropped.
    fn touch(&mut self, key: &str) -> Option<&V> {
        let entry = self.entries.get_mut(key)?;
        self.order.remove(&entry.seq);
        entry.seq = self.next_seq;
        self.next_seq += 1;
        self.order.insert(entry.seq, key.to_string());
        Some(&entry.value)
    }

    fn remove(&mut self, key: &str) {
        if let Some(entry) = self.entries.remove(key) {
            self.order.remove(&entry.seq);
            self.total -= entry.size;
        }
    }
}

// ── Disk ─────────────────────────────────────────────────────────────────────

/// The first line of a cover file, as JSON. The image follows it unchanged. One file holds
/// both, so an image can't end up with another one's content type.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileHeader {
    /// File names are hashes, so the key says whose cover this really is.
    key: String,
    content_type: String,
    fetched_at: u64,
    /// Image size, to spot a file cut short by a power loss.
    bytes: usize,
}

/// `<app-cache>/covers/`, one file per cover. Every method does blocking I/O.
struct DiskCache {
    dir: PathBuf,
    cap: u64,
    /// File names and sizes, read from the directory once, by the first write. After that a
    /// write knows what to evict without listing the directory again.
    index: Mutex<Option<ByteCapped<()>>>,
}

impl DiskCache {
    fn new(dir: PathBuf, cap: u64) -> Self {
        Self {
            dir,
            cap,
            index: Mutex::new(None),
        }
    }

    /// A missing, unreadable or damaged file is a miss, and the next write replaces it.
    fn read(&self, key: &str) -> Option<Cover> {
        let mut file = fs::read(self.dir.join(file_name(key))).ok()?;
        let newline = file.iter().position(|b| *b == b'\n')?;
        let header: FileHeader = serde_json::from_slice(&file[..newline]).ok()?;
        let bytes = file.split_off(newline + 1);
        (header.key == key && header.bytes == bytes.len()).then_some(Cover {
            content_type: header.content_type,
            bytes,
            fetched_at: header.fetched_at,
        })
    }

    /// Save a cover, then delete the oldest ones if that went over the cap.
    fn write(&self, key: &str, cover: &Cover) -> io::Result<()> {
        let mut file = serde_json::to_vec(&FileHeader {
            key: key.to_string(),
            content_type: cover.content_type.clone(),
            fetched_at: cover.fetched_at,
            bytes: cover.bytes.len(),
        })?;
        file.push(b'\n');
        file.extend_from_slice(&cover.bytes);

        // Held for the whole write, so the index always matches the directory.
        let mut index = self.index.lock().unwrap();
        fs::create_dir_all(&self.dir)?;
        let index = index.get_or_insert_with(|| self.load_index());

        // Written under another name and renamed, so a crash can't leave half a cover.
        let name = file_name(key);
        let path = self.dir.join(&name);
        let part = path.with_extension(PART_EXTENSION);
        let saved = fs::write(&part, &file).and_then(|()| fs::rename(&part, &path));
        if saved.is_err() {
            let _ = fs::remove_file(&part);
            return saved;
        }
        self.delete(index.insert(name, file.len() as u64, ()));
        Ok(())
    }

    /// Index the covers of earlier runs, oldest first, and delete temporary files left by a
    /// crash. A file's modification time is when its cover was fetched.
    fn load_index(&self) -> ByteCapped<()> {
        let mut covers = Vec::new();
        for entry in fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if has_extension(&path, PART_EXTENSION) {
                let _ = fs::remove_file(&path);
            } else if has_extension(&path, COVER_EXTENSION) {
                if let (Ok(name), Ok(meta)) = (entry.file_name().into_string(), entry.metadata()) {
                    let modified = meta.modified().unwrap_or(UNIX_EPOCH);
                    covers.push((modified, name, meta.len()));
                }
            }
        }
        covers.sort_unstable();

        let mut index = ByteCapped::new(self.cap);
        for (_, name, size) in covers {
            self.delete(index.insert(name, size, ()));
        }
        index
    }

    fn delete(&self, names: Vec<String>) {
        for name in names {
            let _ = fs::remove_file(self.dir.join(name));
        }
    }
}

fn has_extension(path: &Path, extension: &str) -> bool {
    path.extension().is_some_and(|e| e == extension)
}

/// File name for a key: its 64-bit FNV-1a hash. Written out here because the standard
/// library's hasher may change between Rust releases, which would orphan every file.
fn file_name(key: &str) -> String {
    let hash = key.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)
    });
    format!("{hash:016x}.{COVER_EXTENSION}")
}

// ── Cache ────────────────────────────────────────────────────────────────────

/// Managed Tauri state, one per app.
pub struct CoverCache {
    /// For covers only. It keeps connections open, so a grid of covers doesn't need a new
    /// TCP and TLS handshake for each one.
    cover_client: reqwest::Client,
    memory: Mutex<ByteCapped<Arc<Cover>>>,
    disk: Option<Arc<DiskCache>>,
}

impl CoverCache {
    /// Caches under `<app_cache_dir>/covers`, or only in memory without a directory.
    pub fn new(app_cache_dir: Option<PathBuf>) -> Self {
        let dir = app_cache_dir.map(|dir| dir.join("covers"));
        Self::with_caps(dir, MEMORY_CAP_BYTES, DISK_CAP_BYTES)
    }

    fn with_caps(dir: Option<PathBuf>, memory_cap: u64, disk_cap: u64) -> Self {
        Self {
            cover_client: reqwest::Client::builder()
                .pool_idle_timeout(POOL_IDLE_TIMEOUT)
                .build()
                .unwrap_or_default(),
            memory: Mutex::new(ByteCapped::new(memory_cap)),
            disk: dir.map(|dir| Arc::new(DiskCache::new(dir, disk_cap))),
        }
    }

    /// Answer a request for the cover at `url`, whose [`cache_key`] is `key`.
    pub async fn respond(
        &self,
        url: &url::Url,
        key: &str,
        now: u64,
    ) -> Result<Response<Vec<u8>>, BoxError> {
        let cached = self.lookup(key).await;
        if let Some(cover) = cached.as_ref().filter(|c| c.remaining_secs(now) > 0) {
            return cover.response(now);
        }
        let timeout = if cached.is_some() {
            REFRESH_TIMEOUT
        } else {
            FETCH_TIMEOUT
        };
        match (self.fetch(url, timeout, now).await, cached) {
            (Ok(Fetched::Cover(cover)), _) => {
                let cover = Arc::new(cover);
                self.store(key, &cover).await;
                cover.response(now)
            }
            (_, Some(expired)) => expired.response(now),
            (Ok(Fetched::Other(response)), None) => Ok(response),
            (Err(e), None) => Err(e),
        }
    }

    /// The cached cover, expired or not.
    async fn lookup(&self, key: &str) -> Option<Arc<Cover>> {
        if let Some(cover) = self.memory.lock().unwrap().touch(key) {
            return Some(cover.clone());
        }
        let disk = self.disk.clone()?;
        let disk_key = key.to_string();
        let cover = tauri::async_runtime::spawn_blocking(move || disk.read(&disk_key))
            .await
            .ok()
            .flatten()
            .map(Arc::new)?;
        self.remember(key, &cover);
        Some(cover)
    }

    async fn store(&self, key: &str, cover: &Arc<Cover>) {
        self.remember(key, cover);
        if let Some(disk) = self.disk.clone() {
            let (key, cover) = (key.to_string(), cover.clone());
            // A cover that can't be saved is simply fetched again after the next launch.
            let _ = tauri::async_runtime::spawn_blocking(move || disk.write(&key, &cover)).await;
        }
    }

    fn remember(&self, key: &str, cover: &Arc<Cover>) {
        let size = cover.bytes.len() as u64;
        self.memory
            .lock()
            .unwrap()
            .insert(key.to_string(), size, cover.clone());
    }

    async fn fetch(
        &self,
        url: &url::Url,
        timeout: Duration,
        now: u64,
    ) -> Result<Fetched, BoxError> {
        let upstream = self
            .cover_client
            .get(url.as_str())
            .timeout(timeout)
            .send()
            .await?;
        let status = upstream.status();
        let content_type = upstream
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let bytes = upstream.bytes().await?.to_vec();

        match content_type {
            Some(content_type)
                if status.is_success() && is_image(&content_type) && !bytes.is_empty() =>
            {
                Ok(Fetched::Cover(Cover {
                    content_type,
                    bytes,
                    fetched_at: now,
                }))
            }
            content_type => Ok(Fetched::Other(
                Response::builder()
                    .status(status.as_u16())
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(
                        header::CONTENT_TYPE,
                        content_type
                            .as_deref()
                            .unwrap_or("application/octet-stream"),
                    )
                    .header(header::CONTENT_LENGTH, bytes.len())
                    .body(bytes)?,
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    const NOW: u64 = 1_800_000_000;
    const MB: u64 = 1024 * 1024;

    type Reply = (u16, Option<&'static str>, &'static [u8]);

    const JPEG: Reply = (200, Some("image/jpeg"), b"old cover");
    const PNG: Reply = (200, Some("image/png"), b"new cover");
    const JSON_ERROR: Reply = (
        200,
        Some("application/json"),
        br#"{"subsonic-response":{"status":"failed"}}"#,
    );
    const XML_ERROR: Reply = (
        200,
        Some("text/xml; charset=utf-8"),
        br#"<subsonic-response status="failed"/>"#,
    );

    /// A server that gives each reply once, in order, and then goes away. Returns its base
    /// URL. A request more than there are replies fails, so a test that gets its cover after
    /// the last reply knows it came from the cache.
    fn serve(replies: Vec<Reply>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for (status, content_type, body) in replies {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    socket.read_exact(&mut byte).unwrap();
                    request.push(byte[0]);
                }
                let content_type = content_type
                    .map(|v| format!("Content-Type: {v}\r\n"))
                    .unwrap_or_default();
                let head = format!(
                    "HTTP/1.1 {status} -\r\n{content_type}Content-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                socket.write_all(head.as_bytes()).unwrap();
                socket.write_all(body).unwrap();
            }
        });
        base
    }

    fn cover_url(base: &str, id: &str) -> url::Url {
        let query = format!("u=rod&t=token1&s=salt1&id={id}&size=300");
        url::Url::parse(&format!("{base}/rest/getCoverArt?{query}")).unwrap()
    }

    fn get(cache: &CoverCache, url: &url::Url, now: u64) -> Result<Response<Vec<u8>>, BoxError> {
        let key = cache_key(url).unwrap();
        tauri::async_runtime::block_on(cache.respond(url, &key, now))
    }

    fn header_of(response: &Response<Vec<u8>>, name: header::HeaderName) -> Option<&str> {
        response.headers().get(name).map(|v| v.to_str().unwrap())
    }

    fn cache_in(dir: &Path) -> CoverCache {
        CoverCache::with_caps(Some(dir.to_path_buf()), MB, MB)
    }

    fn cover(size: usize, fetched_at: u64) -> Cover {
        Cover {
            content_type: "image/jpeg".into(),
            bytes: vec![b'x'; size],
            fetched_at,
        }
    }

    fn files_in(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir)
            .map(|entries| entries.map(|e| e.unwrap().path()).collect())
            .unwrap_or_default()
    }

    // ── Keys ──

    #[test]
    fn the_key_has_no_credentials_so_users_and_salts_share_covers() {
        let key = |auth: &str| {
            let url = format!("https://me:pw@host/rest/getCoverArt?{auth}&id=al-1&size=300");
            cache_key(&url::Url::parse(&url).unwrap())
        };
        assert_eq!(
            key("u=rod&t=token1&s=salt1").as_deref(),
            Some("300 https://host/rest al-1")
        );
        assert_eq!(
            key("u=rod&t=token1&s=salt1"),
            key("u=ann&t=token2&s=salt2&p=secret")
        );
    }

    #[test]
    fn the_key_separates_servers_covers_and_sizes() {
        let urls = [
            "https://host/rest/getCoverArt?id=al-1&size=300",
            "https://host/one/rest/getCoverArt?id=al-1&size=300",
            "https://host/two/rest/getCoverArt?id=al-1&size=300",
            "https://host:8443/rest/getCoverArt?id=al-1&size=300",
            "http://host/rest/getCoverArt?id=al-1&size=300",
            "https://host/rest/getCoverArt?id=al-2&size=300",
            "https://host/rest/getCoverArt?id=al-1&size=600",
        ];
        let keys: std::collections::HashSet<_> = urls
            .iter()
            .map(|u| cache_key(&url::Url::parse(u).unwrap()).unwrap())
            .collect();
        assert_eq!(keys.len(), urls.len());
    }

    #[test]
    fn only_cover_urls_have_a_key() {
        for url in [
            "https://host/rest/stream?id=tr-1&format=raw&size=300",
            "https://host/rest/download?id=tr-1&size=300",
            "https://host/rest/getCoverArt?size=300",
        ] {
            assert_eq!(cache_key(&url::Url::parse(url).unwrap()), None, "{url}");
        }
    }

    // ── What is cached ──

    #[test]
    fn a_cover_is_fetched_once_and_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let url = cover_url(&serve(vec![JPEG]), "al-1");
        let cache = cache_in(dir.path());
        for cache in [&cache, &cache, &cache_in(dir.path())] {
            let response = get(cache, &url, NOW).unwrap();
            assert_eq!(response.status(), 200);
            assert_eq!(response.body(), JPEG.2);
            assert_eq!(
                header_of(&response, header::CONTENT_TYPE),
                Some("image/jpeg")
            );
        }
    }

    #[test]
    fn a_response_that_is_not_an_image_passes_through_uncached() {
        let not_covers: [Reply; 6] = [
            XML_ERROR,
            JSON_ERROR,
            (200, None, b"no content type"),
            (200, Some("imagery/jpeg"), b"not an image type"),
            (200, Some("image/jpeg"), b""),
            (404, Some("image/png"), b"placeholder"),
        ];
        for reply in not_covers {
            let dir = tempfile::tempdir().unwrap();
            let url = cover_url(&serve(vec![reply, PNG]), "al-1");
            let cache = cache_in(dir.path());

            let response = get(&cache, &url, NOW).unwrap();
            assert_eq!(response.status(), reply.0);
            assert_eq!(response.body(), reply.2);
            assert_eq!(header_of(&response, header::CACHE_CONTROL), None);
            assert!(files_in(dir.path()).is_empty(), "{reply:?} was saved");

            // The next request reaches the server again and gets the real cover.
            assert_eq!(get(&cache, &url, NOW).unwrap().body(), PNG.2);
        }
    }

    #[test]
    fn the_image_check_ignores_case_and_parameters() {
        for yes in ["image/jpeg", "IMAGE/PNG", "Image/webp; q=1"] {
            assert!(is_image(yes), "{yes}");
        }
        for no in ["", "image", "text/xml", "application/json", "x-image/png"] {
            assert!(!is_image(no), "{no}");
        }
    }

    #[test]
    fn nothing_on_disk_contains_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let url = cover_url(&serve(vec![JPEG]), "al-1");
        get(&cache_in(dir.path()), &url, NOW).unwrap();

        let files = files_in(dir.path());
        assert_eq!(files.len(), 1);
        let contents = String::from_utf8(fs::read(&files[0]).unwrap()).unwrap();
        for secret in ["rod", "token1", "salt1"] {
            assert!(!contents.contains(secret));
            assert!(!files[0]
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .contains(secret));
        }
    }

    // ── Expiry ──

    #[test]
    fn an_expired_cover_is_fetched_again() {
        let dir = tempfile::tempdir().unwrap();
        let url = cover_url(&serve(vec![JPEG, PNG]), "al-1");
        let cache = cache_in(dir.path());
        get(&cache, &url, NOW).unwrap();

        // Being shown doesn't extend its life.
        let last = get(&cache, &url, NOW + TTL_SECS - 1).unwrap();
        assert_eq!(last.body(), JPEG.2);
        let refreshed = get(&cache, &url, NOW + TTL_SECS).unwrap();
        assert_eq!(refreshed.body(), PNG.2);
        assert_eq!(
            header_of(&refreshed, header::CONTENT_TYPE),
            Some("image/png")
        );
        // Both layers have the new one: the server is gone by now.
        for cache in [cache, cache_in(dir.path())] {
            let again = get(&cache, &url, NOW + TTL_SECS + 1).unwrap();
            assert_eq!(again.body(), PNG.2);
        }
    }

    #[test]
    fn an_expired_cover_is_served_when_the_refresh_fails() {
        let dir = tempfile::tempdir().unwrap();
        let server = serve(vec![JPEG, JSON_ERROR, (500, Some("image/png"), b"oops")]);
        let url = cover_url(&server, "al-1");
        get(&cache_in(dir.path()), &url, NOW).unwrap();

        // A Subsonic error, then a server error, then no server. A new cache each time, so
        // this also shows that none of them replaced the file.
        for _ in 0..3 {
            let response = get(&cache_in(dir.path()), &url, NOW + TTL_SECS).unwrap();
            assert_eq!(response.status(), 200);
            assert_eq!(response.body(), JPEG.2);
            assert_eq!(
                header_of(&response, header::CACHE_CONTROL),
                Some("private, max-age=0")
            );
        }
        // Without an old copy, a failed fetch is an error.
        assert!(get(&cache_in(dir.path()), &cover_url(&server, "al-2"), NOW).is_err());
    }

    #[test]
    fn the_webview_never_keeps_a_cover_past_its_expiry() {
        let max_age = |now| {
            let response = cover(1, NOW).response(now).unwrap();
            header_of(&response, header::CACHE_CONTROL)
                .unwrap()
                .to_string()
        };
        assert_eq!(max_age(NOW), "private, max-age=86400");
        assert_eq!(max_age(NOW + TTL_SECS - 60), "private, max-age=60");
        assert_eq!(max_age(NOW + TTL_SECS), "private, max-age=0");
        // Fetched "tomorrow": the clock was wrong, so don't trust it.
        assert_eq!(max_age(NOW - 1), "private, max-age=0");
    }

    // ── Caps ──

    #[test]
    fn memory_drops_the_least_recently_used_covers_at_its_cap() {
        let mut map = ByteCapped::new(100);
        assert!(map.insert("a".into(), 40, 1).is_empty());
        assert!(map.insert("b".into(), 40, 2).is_empty());
        assert_eq!(map.touch("a"), Some(&1));
        assert_eq!(map.insert("c".into(), 40, 3), ["b"]);
        assert_eq!(map.touch("b"), None);
        // Replacing an entry counts its new size only.
        assert!(map.insert("a".into(), 60, 4).is_empty());
        assert_eq!(map.total, 100);
        // Something larger than the cap doesn't push everything else out.
        assert_eq!(map.insert("huge".into(), 101, 5), ["huge"]);
        assert_eq!(map.touch("a"), Some(&4));
        assert_eq!(map.touch("c"), Some(&3));
    }

    #[test]
    fn disk_deletes_the_oldest_covers_at_its_cap() {
        let dir = tempfile::tempdir().unwrap();
        let disk = DiskCache::new(dir.path().to_path_buf(), 3500);
        for key in ["a", "b", "c", "d"] {
            disk.write(key, &cover(1000, NOW)).unwrap();
        }
        let kept = |disk: &DiskCache| ["a", "b", "c", "d", "e"].map(|k| disk.read(k).is_some());
        assert_eq!(kept(&disk), [false, true, true, true, false]);

        // Fetching a cover again makes it the newest.
        disk.write("b", &cover(1000, NOW)).unwrap();
        disk.write("e", &cover(1000, NOW)).unwrap();
        assert_eq!(kept(&disk), [false, true, false, true, true]);
        assert_eq!(files_in(dir.path()).len(), 3);
    }

    #[test]
    fn the_disk_cap_counts_covers_from_earlier_runs() {
        let dir = tempfile::tempdir().unwrap();
        let earlier = DiskCache::new(dir.path().to_path_buf(), MB);
        for (age, key) in ["new", "older", "oldest"].iter().enumerate() {
            earlier.write(key, &cover(1000, NOW)).unwrap();
            let modified = UNIX_EPOCH + Duration::from_secs(NOW - age as u64);
            let file = fs::File::options()
                .write(true)
                .open(dir.path().join(file_name(key)));
            file.unwrap().set_modified(modified).unwrap();
        }
        let unfinished = dir.path().join("0123456789abcdef.part");
        fs::write(&unfinished, "half a cov").unwrap();

        let disk = DiskCache::new(dir.path().to_path_buf(), 2500);
        disk.write("now", &cover(1000, NOW)).unwrap();
        assert_eq!(
            ["now", "new", "older", "oldest"].map(|k| disk.read(k).is_some()),
            [true, true, false, false]
        );
        assert!(!unfinished.exists());
    }

    // ── Damaged or missing storage ──

    #[test]
    fn a_damaged_file_is_fetched_again() {
        type Damage = fn(&[u8]) -> Vec<u8>;
        let damages: [Damage; 4] = [
            |_| Vec::new(),
            |file| file[..file.len() - 1].to_vec(),
            |file| file[..10].to_vec(),
            |_| b"not a header\nimage".to_vec(),
        ];
        for damage in damages {
            let dir = tempfile::tempdir().unwrap();
            let url = cover_url(&serve(vec![JPEG, PNG]), "al-1");
            get(&cache_in(dir.path()), &url, NOW).unwrap();
            let path = files_in(dir.path()).remove(0);
            fs::write(&path, damage(&fs::read(&path).unwrap())).unwrap();

            let cache = cache_in(dir.path());
            assert_eq!(get(&cache, &url, NOW).unwrap().body(), PNG.2);
            assert_eq!(get(&cache_in(dir.path()), &url, NOW).unwrap().body(), PNG.2);
        }
    }

    #[test]
    fn a_file_belonging_to_another_key_is_a_miss() {
        let dir = tempfile::tempdir().unwrap();
        let disk = DiskCache::new(dir.path().to_path_buf(), MB);
        disk.write("a", &cover(10, NOW)).unwrap();
        fs::rename(
            dir.path().join(file_name("a")),
            dir.path().join(file_name("b")),
        )
        .unwrap();
        assert!(disk.read("b").is_none());
    }

    #[test]
    fn covers_still_load_when_the_disk_cannot_be_used() {
        let dir = tempfile::tempdir().unwrap();
        let blocker = dir.path().join("a-file");
        fs::write(&blocker, "").unwrap();
        for dir in [None, Some(blocker.join("covers"))] {
            let url = cover_url(&serve(vec![JPEG]), "al-1");
            let cache = CoverCache::with_caps(dir, MB, MB);
            assert_eq!(get(&cache, &url, NOW).unwrap().body(), JPEG.2);
            assert_eq!(get(&cache, &url, NOW).unwrap().body(), JPEG.2);
        }
    }
}
