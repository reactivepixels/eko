//! Persistent local SQLite + FTS5 catalog cache for Subsonic/Navidrome libraries.
//!
//! Stores **credential-free** album and song metadata per server (`server_key`) so:
//!  - Launching EKO against a large server library paints all albums immediately from disk
//!    instead of waiting on sequential 500-item `getAlbumList2` pages.
//!  - Searching across tens of thousands of albums and songs runs locally in < 2 ms with
//!    accent-insensitive multi-word FTS5 BM25 ranking plus a typo-tolerant fuzzy fallback.
//!  - Stale-while-revalidate sync checks OpenSubsonic `getScanStatus` (`lastScan` + `count`)
//!    and silently refreshes in the background only when the server actually changed.
//!
//! **Security invariant:** No signed URLs, auth tokens, or passwords are ever written to
//! SQLite. Callers re-attach fresh signed URLs in memory when hydrating records for playback
//! or cover art.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

const SCHEMA_VERSION: i32 = 1;
const FUZZY_TRIGGER_THRESHOLD: usize = 5;

/// Credential-free album metadata stored in SQLite.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogAlbum {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub artist_id: Option<String>,
    pub song_count: Option<u32>,
    pub year: Option<u32>,
    pub cover_art: Option<String>,
}

/// Credential-free song metadata stored in SQLite.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSong {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: Option<u32>,
    pub bit_rate: Option<u32>,
    pub sampling_rate: Option<u32>,
    pub channel_count: Option<u32>,
    pub suffix: Option<String>,
    pub content_type: Option<String>,
    pub track: Option<u32>,
    pub cover_art: Option<String>,
    pub rg_track_gain: Option<f64>,
    pub rg_album_gain: Option<f64>,
    pub rg_track_peak: Option<f64>,
    pub rg_album_peak: Option<f64>,
}

/// Cached server scan stamp for stale-while-revalidate change detection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogStamp {
    pub last_scan: Option<String>,
    pub track_count: Option<u64>,
    pub album_count: usize,
    pub song_count: usize,
    pub updated_at: i64,
}

/// Local ranked search hits returned by [`CatalogCache::search`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSearchHits {
    pub albums: Vec<CatalogAlbum>,
    pub songs: Vec<CatalogSong>,
}

/// Thread-safe handle to EKO's local SQLite catalog database.
pub struct CatalogCache {
    conn: Mutex<Connection>,
    path: PathBuf,
}

impl CatalogCache {
    /// Open (or create) the catalog SQLite database under `<app_data_dir>/catalog.db`.
    pub fn init(app_data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(app_data_dir)
            .map_err(|e| format!("create catalog dir failed: {e}"))?;
        let path = app_data_dir.join("catalog.db");
        let conn = Connection::open(&path).map_err(|e| format!("open catalog db failed: {e}"))?;
        configure_and_migrate(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path,
        })
    }

    /// Open an in-memory catalog database (for unit tests).
    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn =
            Connection::open_in_memory().map_err(|e| format!("open memory db failed: {e}"))?;
        configure_and_migrate(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: PathBuf::from(":memory:"),
        })
    }

    /// Path to the underlying SQLite file on disk.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Read the cached scan stamp + counts for `server_key`, or `None` if never synced.
    pub fn get_stamp(&self, server_key: &str) -> Result<Option<CatalogStamp>, String> {
        let conn = self.conn.lock().map_err(|_| "catalog lock poisoned")?;
        let row: Option<(Option<String>, Option<i64>, i64)> = conn
            .query_row(
                "SELECT last_scan, track_count, updated_at FROM servers WHERE server_key = ?1",
                params![server_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("read server stamp failed: {e}"))?;

        let Some((last_scan, track_count, updated_at)) = row else {
            return Ok(None);
        };
        let album_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM albums WHERE server_key = ?1",
                params![server_key],
                |r| r.get(0),
            )
            .map_err(|e| format!("count albums failed: {e}"))?;
        let song_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM songs WHERE server_key = ?1",
                params![server_key],
                |r| r.get(0),
            )
            .map_err(|e| format!("count songs failed: {e}"))?;

        Ok(Some(CatalogStamp {
            last_scan,
            track_count: track_count.and_then(|v| u64::try_from(v).ok()),
            album_count: usize::try_from(album_count).unwrap_or(0),
            song_count: usize::try_from(song_count).unwrap_or(0),
            updated_at,
        }))
    }

    /// Load all cached albums for `server_key`.
    pub fn load_albums(&self, server_key: &str) -> Result<Vec<CatalogAlbum>, String> {
        let conn = self.conn.lock().map_err(|_| "catalog lock poisoned")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, artist, artist_id, song_count, year, cover_art
                 FROM albums
                 WHERE server_key = ?1",
            )
            .map_err(|e| format!("prepare load_albums failed: {e}"))?;
        let rows = stmt
            .query_map(params![server_key], row_to_album)
            .map_err(|e| format!("query load_albums failed: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("read album row failed: {e}"))?);
        }
        Ok(out)
    }

    /// Load all cached songs for `server_key`.
    pub fn load_songs(&self, server_key: &str) -> Result<Vec<CatalogSong>, String> {
        let conn = self.conn.lock().map_err(|_| "catalog lock poisoned")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, title, artist, album, duration, bit_rate, sampling_rate,
                        channel_count, suffix, content_type, track, cover_art,
                        rg_track_gain, rg_album_gain, rg_track_peak, rg_album_peak
                 FROM songs
                 WHERE server_key = ?1",
            )
            .map_err(|e| format!("prepare load_songs failed: {e}"))?;
        let rows = stmt
            .query_map(params![server_key], row_to_song)
            .map_err(|e| format!("query load_songs failed: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("read song row failed: {e}"))?);
        }
        Ok(out)
    }

    /// Atomically replace all cached albums and rebuild their FTS5 index for `server_key`.
    pub fn replace_albums(
        &self,
        server_key: &str,
        albums: &[CatalogAlbum],
        last_scan: Option<&str>,
        track_count: Option<u64>,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "catalog lock poisoned")?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("begin replace_albums tx failed: {e}"))?;

        tx.execute(
            "DELETE FROM albums WHERE server_key = ?1",
            params![server_key],
        )
        .map_err(|e| format!("clear albums failed: {e}"))?;
        tx.execute(
            "DELETE FROM albums_fts WHERE server_key = ?1",
            params![server_key],
        )
        .map_err(|e| format!("clear albums_fts failed: {e}"))?;

        {
            let mut ins = tx
                .prepare_cached(
                    "INSERT INTO albums
                     (server_key, id, name, artist, artist_id, song_count, year, cover_art)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )
                .map_err(|e| format!("prepare insert album failed: {e}"))?;
            let mut fts = tx
                .prepare_cached(
                    "INSERT INTO albums_fts (name, artist, server_key, id)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(|e| format!("prepare insert album fts failed: {e}"))?;
            for a in albums {
                ins.execute(params![
                    server_key,
                    a.id,
                    a.name,
                    a.artist,
                    a.artist_id,
                    a.song_count.map(i64::from),
                    a.year.map(i64::from),
                    a.cover_art,
                ])
                .map_err(|e| format!("insert album failed: {e}"))?;
                fts.execute(params![a.name, a.artist, server_key, a.id])
                    .map_err(|e| format!("insert album fts failed: {e}"))?;
            }
        }

        upsert_server_stamp(&tx, server_key, last_scan, track_count)?;
        tx.commit()
            .map_err(|e| format!("commit replace_albums failed: {e}"))?;
        Ok(())
    }

    /// Atomically replace all cached songs and rebuild their FTS5 index for `server_key`.
    pub fn replace_songs(
        &self,
        server_key: &str,
        songs: &[CatalogSong],
        last_scan: Option<&str>,
        track_count: Option<u64>,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "catalog lock poisoned")?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("begin replace_songs tx failed: {e}"))?;

        tx.execute(
            "DELETE FROM songs WHERE server_key = ?1",
            params![server_key],
        )
        .map_err(|e| format!("clear songs failed: {e}"))?;
        tx.execute(
            "DELETE FROM songs_fts WHERE server_key = ?1",
            params![server_key],
        )
        .map_err(|e| format!("clear songs_fts failed: {e}"))?;

        {
            let mut ins = tx
                .prepare_cached(
                    "INSERT INTO songs
                     (server_key, id, title, artist, album, duration, bit_rate, sampling_rate,
                      channel_count, suffix, content_type, track, cover_art,
                      rg_track_gain, rg_album_gain, rg_track_peak, rg_album_peak)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                )
                .map_err(|e| format!("prepare insert song failed: {e}"))?;
            let mut fts = tx
                .prepare_cached(
                    "INSERT INTO songs_fts (title, artist, album, server_key, id)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )
                .map_err(|e| format!("prepare insert song fts failed: {e}"))?;
            for s in songs {
                ins.execute(params![
                    server_key,
                    s.id,
                    s.title,
                    s.artist,
                    s.album,
                    s.duration.map(i64::from),
                    s.bit_rate.map(i64::from),
                    s.sampling_rate.map(i64::from),
                    s.channel_count.map(i64::from),
                    s.suffix,
                    s.content_type,
                    s.track.map(i64::from),
                    s.cover_art,
                    s.rg_track_gain,
                    s.rg_album_gain,
                    s.rg_track_peak,
                    s.rg_album_peak,
                ])
                .map_err(|e| format!("insert song failed: {e}"))?;
                fts.execute(params![s.title, s.artist, s.album, server_key, s.id])
                    .map_err(|e| format!("insert song fts failed: {e}"))?;
            }
        }

        upsert_server_stamp(&tx, server_key, last_scan, track_count)?;
        tx.commit()
            .map_err(|e| format!("commit replace_songs failed: {e}"))?;
        Ok(())
    }

    /// Remove all cached records for `server_key`.
    pub fn clear_server(&self, server_key: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "catalog lock poisoned")?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("begin clear_server tx failed: {e}"))?;
        for sql in [
            "DELETE FROM albums WHERE server_key = ?1",
            "DELETE FROM albums_fts WHERE server_key = ?1",
            "DELETE FROM songs WHERE server_key = ?1",
            "DELETE FROM songs_fts WHERE server_key = ?1",
            "DELETE FROM servers WHERE server_key = ?1",
        ] {
            tx.execute(sql, params![server_key])
                .map_err(|e| format!("clear_server failed: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("commit clear_server failed: {e}"))?;
        Ok(())
    }

    /// Ranked local search: FTS5 BM25 multi-word prefix + diacritic-folding search,
    /// augmented by a typo-tolerant fuzzy fallback when FTS5 yields sparse results.
    pub fn search(
        &self,
        server_key: &str,
        query: &str,
        album_limit: usize,
        song_limit: usize,
    ) -> Result<CatalogSearchHits, String> {
        let tokens = tokenize_query(query);
        if tokens.is_empty() {
            return Ok(CatalogSearchHits::default());
        }
        let fts_query = build_fts_query(&tokens);

        let conn = self.conn.lock().map_err(|_| "catalog lock poisoned")?;

        // Stage 1: FTS5 BM25 ranked matches.
        let mut albums = search_albums_fts(&conn, server_key, &fts_query, album_limit)?;
        let mut songs = search_songs_fts(&conn, server_key, &fts_query, song_limit)?;

        // Stage 2: Typo-tolerant fuzzy fallback when FTS5 finds few hits for a >= 3-char query.
        let has_fuzzy_token = tokens.iter().any(|t| t.chars().count() >= 3);
        if has_fuzzy_token && albums.len() < FUZZY_TRIGGER_THRESHOLD && album_limit > albums.len() {
            let seen: HashSet<String> = albums.iter().map(|a| a.id.clone()).collect();
            let extra = search_albums_fuzzy(
                &conn,
                server_key,
                &tokens,
                &seen,
                album_limit - albums.len(),
            )?;
            albums.extend(extra);
        }
        if has_fuzzy_token && songs.len() < FUZZY_TRIGGER_THRESHOLD && song_limit > songs.len() {
            let seen: HashSet<String> = songs.iter().map(|s| s.id.clone()).collect();
            let extra =
                search_songs_fuzzy(&conn, server_key, &tokens, &seen, song_limit - songs.len())?;
            songs.extend(extra);
        }

        Ok(CatalogSearchHits { albums, songs })
    }
}

fn configure_and_migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;",
    )
    .map_err(|e| format!("configure catalog pragmas failed: {e}"))?;

    let version: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| format!("read user_version failed: {e}"))?;

    if version != SCHEMA_VERSION {
        conn.execute_batch(
            "DROP TABLE IF EXISTS albums_fts;
             DROP TABLE IF EXISTS songs_fts;
             DROP TABLE IF EXISTS albums;
             DROP TABLE IF EXISTS songs;
             DROP TABLE IF EXISTS servers;

             CREATE TABLE servers (
                 server_key TEXT PRIMARY KEY,
                 last_scan TEXT,
                 track_count INTEGER,
                 updated_at INTEGER NOT NULL
             );

             CREATE TABLE albums (
                 server_key TEXT NOT NULL,
                 id TEXT NOT NULL,
                 name TEXT NOT NULL,
                 artist TEXT NOT NULL,
                 artist_id TEXT,
                 song_count INTEGER,
                 year INTEGER,
                 cover_art TEXT,
                 PRIMARY KEY (server_key, id)
             );

             CREATE TABLE songs (
                 server_key TEXT NOT NULL,
                 id TEXT NOT NULL,
                 title TEXT NOT NULL,
                 artist TEXT NOT NULL,
                 album TEXT NOT NULL,
                 duration INTEGER,
                 bit_rate INTEGER,
                 sampling_rate INTEGER,
                 channel_count INTEGER,
                 suffix TEXT,
                 content_type TEXT,
                 track INTEGER,
                 cover_art TEXT,
                 rg_track_gain REAL,
                 rg_album_gain REAL,
                 rg_track_peak REAL,
                 rg_album_peak REAL,
                 PRIMARY KEY (server_key, id)
             );

             CREATE VIRTUAL TABLE albums_fts USING fts5(
                 name,
                 artist,
                 server_key UNINDEXED,
                 id UNINDEXED,
                 tokenize = 'unicode61 remove_diacritics 2'
             );

             CREATE VIRTUAL TABLE songs_fts USING fts5(
                 title,
                 artist,
                 album,
                 server_key UNINDEXED,
                 id UNINDEXED,
                 tokenize = 'unicode61 remove_diacritics 2'
             );",
        )
        .map_err(|e| format!("init catalog schema failed: {e}"))?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| format!("set user_version failed: {e}"))?;
    }

    Ok(())
}

fn upsert_server_stamp(
    tx: &rusqlite::Transaction<'_>,
    server_key: &str,
    last_scan: Option<&str>,
    track_count: Option<u64>,
) -> Result<(), String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let count_i64 = track_count.and_then(|c| i64::try_from(c).ok());
    tx.execute(
        "INSERT INTO servers (server_key, last_scan, track_count, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(server_key) DO UPDATE SET
             last_scan = COALESCE(excluded.last_scan, servers.last_scan),
             track_count = COALESCE(excluded.track_count, servers.track_count),
             updated_at = excluded.updated_at",
        params![server_key, last_scan, count_i64, now],
    )
    .map_err(|e| format!("upsert server stamp failed: {e}"))?;
    Ok(())
}

fn row_to_album(r: &rusqlite::Row<'_>) -> rusqlite::Result<CatalogAlbum> {
    Ok(CatalogAlbum {
        id: r.get(0)?,
        name: r.get(1)?,
        artist: r.get(2)?,
        artist_id: r.get(3)?,
        song_count: r
            .get::<_, Option<i64>>(4)?
            .and_then(|v| u32::try_from(v).ok()),
        year: r
            .get::<_, Option<i64>>(5)?
            .and_then(|v| u32::try_from(v).ok()),
        cover_art: r.get(6)?,
    })
}

fn row_to_song(r: &rusqlite::Row<'_>) -> rusqlite::Result<CatalogSong> {
    Ok(CatalogSong {
        id: r.get(0)?,
        title: r.get(1)?,
        artist: r.get(2)?,
        album: r.get(3)?,
        duration: r
            .get::<_, Option<i64>>(4)?
            .and_then(|v| u32::try_from(v).ok()),
        bit_rate: r
            .get::<_, Option<i64>>(5)?
            .and_then(|v| u32::try_from(v).ok()),
        sampling_rate: r
            .get::<_, Option<i64>>(6)?
            .and_then(|v| u32::try_from(v).ok()),
        channel_count: r
            .get::<_, Option<i64>>(7)?
            .and_then(|v| u32::try_from(v).ok()),
        suffix: r.get(8)?,
        content_type: r.get(9)?,
        track: r
            .get::<_, Option<i64>>(10)?
            .and_then(|v| u32::try_from(v).ok()),
        cover_art: r.get(11)?,
        rg_track_gain: r.get(12)?,
        rg_album_gain: r.get(13)?,
        rg_track_peak: r.get(14)?,
        rg_album_peak: r.get(15)?,
    })
}

/// Split a user query into safe lowercase Unicode alphanumeric tokens.
fn tokenize_query(query: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in query.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                cur.push(lc);
            }
        } else if !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

/// Build an FTS5 prefix-AND query (`"tok1"* "tok2"*`) immune to FTS5 syntax injection.
fn build_fts_query(tokens: &[String]) -> String {
    tokens
        .iter()
        .map(|t| format!("\"{}\"*", t.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

fn search_albums_fts(
    conn: &Connection,
    server_key: &str,
    fts_query: &str,
    limit: usize,
) -> Result<Vec<CatalogAlbum>, String> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.name, a.artist, a.artist_id, a.song_count, a.year, a.cover_art
             FROM albums_fts f
             JOIN albums a ON a.server_key = f.server_key AND a.id = f.id
             WHERE albums_fts MATCH ?1 AND f.server_key = ?2
             ORDER BY bm25(albums_fts, 2.0, 1.5)
             LIMIT ?3",
        )
        .map_err(|e| format!("prepare album fts search failed: {e}"))?;
    let rows = stmt
        .query_map(params![fts_query, server_key, limit as i64], row_to_album)
        .map_err(|e| format!("album fts search failed: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("read album fts row failed: {e}"))?);
    }
    Ok(out)
}

fn search_songs_fts(
    conn: &Connection,
    server_key: &str,
    fts_query: &str,
    limit: usize,
) -> Result<Vec<CatalogSong>, String> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.title, s.artist, s.album, s.duration, s.bit_rate, s.sampling_rate,
                    s.channel_count, s.suffix, s.content_type, s.track, s.cover_art,
                    s.rg_track_gain, s.rg_album_gain, s.rg_track_peak, s.rg_album_peak
             FROM songs_fts f
             JOIN songs s ON s.server_key = f.server_key AND s.id = f.id
             WHERE songs_fts MATCH ?1 AND f.server_key = ?2
             ORDER BY bm25(songs_fts, 2.0, 1.5, 0.8)
             LIMIT ?3",
        )
        .map_err(|e| format!("prepare song fts search failed: {e}"))?;
    let rows = stmt
        .query_map(params![fts_query, server_key, limit as i64], row_to_song)
        .map_err(|e| format!("song fts search failed: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("read song fts row failed: {e}"))?);
    }
    Ok(out)
}

/// Optimal String Alignment (Damerau-Levenshtein) distance with an early cutoff.
/// Handles transpositions (`tyhco` -> `tycho` = distance 1) as well as insertions/deletions.
fn bounded_damerau(a: &str, b: &str, max_dist: usize) -> Option<usize> {
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();
    let m = a_chars.len();
    let n = b_chars.len();
    if m.abs_diff(n) > max_dist {
        return None;
    }
    if m == 0 {
        return Some(n);
    }
    if n == 0 {
        return Some(m);
    }

    let mut prev2 = vec![0usize; n + 1];
    let mut prev1: Vec<usize> = (0..=n).collect();
    let mut curr = vec![0usize; n + 1];

    for i in 1..=m {
        curr[0] = i;
        let mut row_min = curr[0];
        for j in 1..=n {
            let cost = usize::from(a_chars[i - 1] != b_chars[j - 1]);
            let mut val = (prev1[j] + 1).min(curr[j - 1] + 1).min(prev1[j - 1] + cost);
            if i > 1
                && j > 1
                && a_chars[i - 1] == b_chars[j - 2]
                && a_chars[i - 2] == b_chars[j - 1]
            {
                val = val.min(prev2[j - 2] + 1);
            }
            curr[j] = val;
            if val < row_min {
                row_min = val;
            }
        }
        if row_min > max_dist {
            return None;
        }
        std::mem::swap(&mut prev2, &mut prev1);
        std::mem::swap(&mut prev1, &mut curr);
    }

    (prev1[n] <= max_dist).then_some(prev1[n])
}

/// Score a candidate's text fields against all query tokens. Returns `Some(total_distance)`
/// if every query token fuzzy-matches at least one word in the candidate fields.
fn fuzzy_score(query_tokens: &[String], fields: &[&str]) -> Option<usize> {
    let words: Vec<String> = fields.iter().flat_map(|f| tokenize_query(f)).collect();
    if words.is_empty() {
        return None;
    }
    let mut total = 0usize;
    for qt in query_tokens {
        let len = qt.chars().count();
        let max_dist = if len >= 6 {
            2
        } else if len >= 3 {
            1
        } else {
            0
        };
        let mut best: Option<usize> = None;
        for w in &words {
            if w.starts_with(qt.as_str()) {
                best = Some(0);
                break;
            }
            if max_dist > 0 {
                if let Some(d) = bounded_damerau(qt, w, max_dist) {
                    best = Some(best.map_or(d, |b| b.min(d)));
                }
            }
        }
        total += best?;
    }
    Some(total)
}

fn search_albums_fuzzy(
    conn: &Connection,
    server_key: &str,
    tokens: &[String],
    seen: &HashSet<String>,
    limit: usize,
) -> Result<Vec<CatalogAlbum>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, artist, artist_id, song_count, year, cover_art
             FROM albums WHERE server_key = ?1",
        )
        .map_err(|e| format!("prepare fuzzy albums failed: {e}"))?;
    let rows = stmt
        .query_map(params![server_key], row_to_album)
        .map_err(|e| format!("query fuzzy albums failed: {e}"))?;

    let mut scored: Vec<(usize, CatalogAlbum)> = Vec::new();
    for r in rows {
        let alb = r.map_err(|e| format!("read fuzzy album failed: {e}"))?;
        if seen.contains(&alb.id) {
            continue;
        }
        if let Some(score) = fuzzy_score(tokens, &[&alb.name, &alb.artist]) {
            scored.push((score, alb));
        }
    }
    scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.name.cmp(&b.1.name)));
    Ok(scored.into_iter().take(limit).map(|(_, a)| a).collect())
}

fn search_songs_fuzzy(
    conn: &Connection,
    server_key: &str,
    tokens: &[String],
    seen: &HashSet<String>,
    limit: usize,
) -> Result<Vec<CatalogSong>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, artist, album, duration, bit_rate, sampling_rate,
                    channel_count, suffix, content_type, track, cover_art,
                    rg_track_gain, rg_album_gain, rg_track_peak, rg_album_peak
             FROM songs WHERE server_key = ?1",
        )
        .map_err(|e| format!("prepare fuzzy songs failed: {e}"))?;
    let rows = stmt
        .query_map(params![server_key], row_to_song)
        .map_err(|e| format!("query fuzzy songs failed: {e}"))?;

    let mut scored: Vec<(usize, CatalogSong)> = Vec::new();
    for r in rows {
        let song = r.map_err(|e| format!("read fuzzy song failed: {e}"))?;
        if seen.contains(&song.id) {
            continue;
        }
        if let Some(score) = fuzzy_score(tokens, &[&song.title, &song.artist, &song.album]) {
            scored.push((score, song));
        }
    }
    scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.title.cmp(&b.1.title)));
    Ok(scored.into_iter().take(limit).map(|(_, s)| s).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_album(id: &str, name: &str, artist: &str, year: u32) -> CatalogAlbum {
        CatalogAlbum {
            id: id.into(),
            name: name.into(),
            artist: artist.into(),
            artist_id: Some(format!("art-{id}")),
            song_count: Some(10),
            year: Some(year),
            cover_art: Some(format!("cov-{id}")),
        }
    }

    fn sample_song(id: &str, title: &str, artist: &str, album: &str) -> CatalogSong {
        CatalogSong {
            id: id.into(),
            title: title.into(),
            artist: artist.into(),
            album: album.into(),
            duration: Some(240),
            bit_rate: Some(1411),
            sampling_rate: Some(44100),
            channel_count: Some(2),
            suffix: Some("flac".into()),
            content_type: Some("audio/flac".into()),
            track: Some(1),
            cover_art: Some(format!("cov-{id}")),
            rg_track_gain: Some(-4.5),
            rg_album_gain: Some(-4.0),
            rg_track_peak: Some(0.95),
            rg_album_peak: Some(0.98),
        }
    }

    #[test]
    fn round_trips_albums_songs_and_scan_stamp() {
        let db = CatalogCache::open_in_memory().unwrap();
        let key = "https://music.example::alice";
        assert!(db.get_stamp(key).unwrap().is_none());

        let albums = vec![sample_album("a1", "Dive", "Tycho", 2011)];
        let songs = vec![sample_song("s1", "A Walk", "Tycho", "Dive")];
        db.replace_albums(key, &albums, Some("2026-01-01T00:00:00Z"), Some(25000))
            .unwrap();
        db.replace_songs(key, &songs, Some("2026-01-01T00:00:00Z"), Some(25000))
            .unwrap();

        let stamp = db.get_stamp(key).unwrap().unwrap();
        assert_eq!(stamp.last_scan.as_deref(), Some("2026-01-01T00:00:00Z"));
        assert_eq!(stamp.track_count, Some(25000));
        assert_eq!(stamp.album_count, 1);
        assert_eq!(stamp.song_count, 1);

        assert_eq!(db.load_albums(key).unwrap(), albums);
        assert_eq!(db.load_songs(key).unwrap(), songs);
    }

    #[test]
    fn fts5_matches_multi_word_out_of_order_and_folds_diacritics() {
        let db = CatalogCache::open_in_memory().unwrap();
        let key = "https://music.example::alice";
        db.replace_albums(
            key,
            &[
                sample_album("a1", "Weather the Storm", "Tycho", 2019),
                sample_album("a2", "Homogenic", "Björk", 1997),
                sample_album("a3", "Ágætis byrjun", "Sigur Rós", 1999),
            ],
            None,
            None,
        )
        .unwrap();
        db.replace_songs(
            key,
            &[
                sample_song("s1", "Glass Horizon", "Tycho", "Weather the Storm"),
                sample_song("s2", "Jóga", "Björk", "Homogenic"),
            ],
            None,
            None,
        )
        .unwrap();

        // Out-of-order multi-word prefix match across artist + title.
        let hits = db.search(key, "horiz tycho", 30, 50).unwrap();
        assert_eq!(hits.songs.len(), 1);
        assert_eq!(hits.songs[0].id, "s1");

        // Accent / diacritic folding.
        let bjork = db.search(key, "bjork joga", 30, 50).unwrap();
        assert_eq!(bjork.songs.len(), 1);
        assert_eq!(bjork.songs[0].id, "s2");

        let sigur = db.search(key, "sigur ros", 30, 50).unwrap();
        assert_eq!(sigur.albums.len(), 1);
        assert_eq!(sigur.albums[0].id, "a3");
    }

    #[test]
    fn fuzzy_fallback_tolerates_typos_and_transpositions() {
        let db = CatalogCache::open_in_memory().unwrap();
        let key = "https://music.example::alice";
        db.replace_albums(
            key,
            &[
                sample_album("a1", "In Rainbows", "Radiohead", 2007),
                sample_album("a2", "Dive", "Tycho", 2011),
            ],
            None,
            None,
        )
        .unwrap();

        // Transposition typo ("tyhco" -> "Tycho")
        let h1 = db.search(key, "tyhco", 30, 50).unwrap();
        assert_eq!(h1.albums.len(), 1);
        assert_eq!(h1.albums[0].id, "a2");

        // Missing letter typo ("radiohed" -> "Radiohead")
        let h2 = db.search(key, "radiohed", 30, 50).unwrap();
        assert_eq!(h2.albums.len(), 1);
        assert_eq!(h2.albums[0].id, "a1");
    }

    #[test]
    fn isolates_servers_and_clears_cleanly() {
        let db = CatalogCache::open_in_memory().unwrap();
        db.replace_albums(
            "srv-a",
            &[sample_album("a1", "Alpha", "One", 2020)],
            None,
            None,
        )
        .unwrap();
        db.replace_albums(
            "srv-b",
            &[sample_album("b1", "Alpha", "Two", 2021)],
            None,
            None,
        )
        .unwrap();

        let hits_a = db.search("srv-a", "alpha", 10, 10).unwrap();
        assert_eq!(hits_a.albums.len(), 1);
        assert_eq!(hits_a.albums[0].id, "a1");

        db.clear_server("srv-a").unwrap();
        assert!(db.get_stamp("srv-a").unwrap().is_none());
        assert_eq!(db.load_albums("srv-b").unwrap().len(), 1);
    }

    #[test]
    fn handles_fts5_special_characters_without_error() {
        let db = CatalogCache::open_in_memory().unwrap();
        db.replace_albums(
            "srv",
            &[sample_album(
                "a1",
                "OK Computer (Remastered)",
                "Radiohead",
                1997,
            )],
            None,
            None,
        )
        .unwrap();
        // Characters that would break raw FTS5 syntax: quotes, parens, *, -, NOT/OR.
        let hits = db.search("srv", "\"OK\" (computer) - * ?", 10, 10).unwrap();
        assert_eq!(hits.albums.len(), 1);
    }
}
