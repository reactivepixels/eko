//! `#[tauri::command]` wrappers over `eko_core::catalog` — local SQLite + FTS5 catalog cache.
//!
//! All commands run off the main UI thread via `spawn_blocking`. Signed URLs are NEVER
//! persisted in SQLite; they are freshly re-attached in memory from the live `SubsonicClient`
//! whenever cached records are read back for the webview.

use std::sync::Arc;

use eko_core::catalog::{CatalogAlbum, CatalogCache, CatalogSong, CatalogStamp};
use eko_net::types::{ReplayGain, SearchResult, SubAlbum, SubSong};
use serde::Serialize;

use crate::commands::subsonic::SubsonicClient;

/// Managed Tauri state holding the shared SQLite catalog handle.
pub struct CatalogState(pub Arc<CatalogCache>);

/// Snapshot returned to the frontend immediately on connect (before any network walk).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSnapshot {
    pub albums: Vec<SubAlbum>,
    pub songs: Vec<SubSong>,
    pub stamp: Option<CatalogStamp>,
}

fn to_catalog_album(a: &SubAlbum) -> CatalogAlbum {
    CatalogAlbum {
        id: a.id.clone(),
        name: a.name.clone(),
        artist: a.artist.clone(),
        artist_id: a.artist_id.clone(),
        song_count: a.song_count,
        year: a.year,
        cover_art: a.cover_art.clone(),
    }
}

fn from_catalog_album(a: CatalogAlbum) -> SubAlbum {
    SubAlbum {
        id: a.id,
        name: a.name,
        artist: a.artist,
        artist_id: a.artist_id,
        song_count: a.song_count,
        year: a.year,
        cover_art: a.cover_art,
        cover_url: None,
    }
}

fn to_catalog_song(s: &SubSong) -> CatalogSong {
    CatalogSong {
        id: s.id.clone(),
        title: s.title.clone(),
        artist: s.artist.clone(),
        album: s.album.clone(),
        duration: s.duration,
        bit_rate: s.bit_rate,
        sampling_rate: s.sampling_rate,
        channel_count: s.channel_count,
        suffix: s.suffix.clone(),
        content_type: s.content_type.clone(),
        track: s.track,
        cover_art: s.cover_art.clone(),
        rg_track_gain: s.replay_gain.as_ref().and_then(|r| r.track_gain),
        rg_album_gain: s.replay_gain.as_ref().and_then(|r| r.album_gain),
        rg_track_peak: s.replay_gain.as_ref().and_then(|r| r.track_peak),
        rg_album_peak: s.replay_gain.as_ref().and_then(|r| r.album_peak),
    }
}

fn from_catalog_song(s: CatalogSong) -> SubSong {
    let replay_gain = if s.rg_track_gain.is_some()
        || s.rg_album_gain.is_some()
        || s.rg_track_peak.is_some()
        || s.rg_album_peak.is_some()
    {
        Some(ReplayGain {
            track_gain: s.rg_track_gain,
            album_gain: s.rg_album_gain,
            track_peak: s.rg_track_peak,
            album_peak: s.rg_album_peak,
        })
    } else {
        None
    };

    SubSong {
        id: s.id,
        title: s.title,
        artist: s.artist,
        album: s.album,
        duration: s.duration,
        bit_rate: s.bit_rate,
        sampling_rate: s.sampling_rate,
        channel_count: s.channel_count,
        suffix: s.suffix,
        content_type: s.content_type,
        track: s.track,
        cover_art: s.cover_art,
        replay_gain,
        stream_url: None,
        stream_src_url: None,
        download_url: None,
        cover_url: None,
        server: None,
    }
}

/// Load the cached catalog snapshot for the active server, re-signing URLs in memory.
#[tauri::command]
pub async fn catalog_load(
    client_state: tauri::State<'_, SubsonicClient>,
    catalog: tauri::State<'_, CatalogState>,
) -> Result<CatalogSnapshot, String> {
    let Some(client) = client_state.current() else {
        return Ok(CatalogSnapshot {
            albums: Vec::new(),
            songs: Vec::new(),
            stamp: None,
        });
    };
    let db = Arc::clone(&catalog.0);
    tauri::async_runtime::spawn_blocking(move || {
        let key = client.catalog_key();
        let stamp = db.get_stamp(&key)?;
        if stamp.is_none() {
            return Ok(CatalogSnapshot {
                albums: Vec::new(),
                songs: Vec::new(),
                stamp: None,
            });
        }
        let mut albums: Vec<SubAlbum> = db
            .load_albums(&key)?
            .into_iter()
            .map(from_catalog_album)
            .collect();
        for a in &mut albums {
            client.attach_album_urls(a);
        }
        let mut songs: Vec<SubSong> = db
            .load_songs(&key)?
            .into_iter()
            .map(from_catalog_song)
            .collect();
        for s in &mut songs {
            client.attach_song_urls(s);
        }
        Ok(CatalogSnapshot {
            albums,
            songs,
            stamp,
        })
    })
    .await
    .map_err(|e| format!("catalog_load task failed: {e}"))?
}

/// Persist the full album list + scan stamp into SQLite/FTS5 for the active server.
#[tauri::command]
pub async fn catalog_save_albums(
    albums: Vec<SubAlbum>,
    last_scan: Option<String>,
    track_count: Option<u64>,
    client_state: tauri::State<'_, SubsonicClient>,
    catalog: tauri::State<'_, CatalogState>,
) -> Result<(), String> {
    let Some(client) = client_state.current() else {
        return Ok(());
    };
    let db = Arc::clone(&catalog.0);
    tauri::async_runtime::spawn_blocking(move || {
        let key = client.catalog_key();
        let rows: Vec<CatalogAlbum> = albums.iter().map(to_catalog_album).collect();
        db.replace_albums(&key, &rows, last_scan.as_deref(), track_count)
    })
    .await
    .map_err(|e| format!("catalog_save_albums task failed: {e}"))?
}

/// Persist the full song index + scan stamp into SQLite/FTS5 for the active server.
#[tauri::command]
pub async fn catalog_save_songs(
    songs: Vec<SubSong>,
    last_scan: Option<String>,
    track_count: Option<u64>,
    client_state: tauri::State<'_, SubsonicClient>,
    catalog: tauri::State<'_, CatalogState>,
) -> Result<(), String> {
    let Some(client) = client_state.current() else {
        return Ok(());
    };
    let db = Arc::clone(&catalog.0);
    tauri::async_runtime::spawn_blocking(move || {
        let key = client.catalog_key();
        let rows: Vec<CatalogSong> = songs.iter().map(to_catalog_song).collect();
        db.replace_songs(&key, &rows, last_scan.as_deref(), track_count)
    })
    .await
    .map_err(|e| format!("catalog_save_songs task failed: {e}"))?
}

/// Run instant local FTS5 BM25 + fuzzy search against the active server's cached catalog.
#[tauri::command]
pub async fn catalog_search(
    query: String,
    album_limit: Option<u32>,
    song_limit: Option<u32>,
    client_state: tauri::State<'_, SubsonicClient>,
    catalog: tauri::State<'_, CatalogState>,
) -> Result<SearchResult, String> {
    let Some(client) = client_state.current() else {
        return Ok(SearchResult {
            albums: Vec::new(),
            songs: Vec::new(),
        });
    };
    let db = Arc::clone(&catalog.0);
    let a_lim = album_limit.unwrap_or(100) as usize;
    let s_lim = song_limit.unwrap_or(200) as usize;
    tauri::async_runtime::spawn_blocking(move || {
        let key = client.catalog_key();
        let hits = db.search(&key, &query, a_lim, s_lim)?;
        let mut albums: Vec<SubAlbum> = hits.albums.into_iter().map(from_catalog_album).collect();
        for a in &mut albums {
            client.attach_album_urls(a);
        }
        let mut songs: Vec<SubSong> = hits.songs.into_iter().map(from_catalog_song).collect();
        for s in &mut songs {
            client.attach_song_urls(s);
        }
        Ok(SearchResult { albums, songs })
    })
    .await
    .map_err(|e| format!("catalog_search task failed: {e}"))?
}

/// Clear all cached catalog records for the active server.
#[tauri::command]
pub async fn catalog_clear(
    client_state: tauri::State<'_, SubsonicClient>,
    catalog: tauri::State<'_, CatalogState>,
) -> Result<(), String> {
    let Some(client) = client_state.current() else {
        return Ok(());
    };
    let db = Arc::clone(&catalog.0);
    tauri::async_runtime::spawn_blocking(move || db.clear_server(&client.catalog_key()))
        .await
        .map_err(|e| format!("catalog_clear task failed: {e}"))?
}
