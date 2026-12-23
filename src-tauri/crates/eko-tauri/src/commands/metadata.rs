//! `#[tauri::command]` wrappers over `eko_core::metadata`. See `commands` module docs —
//! no logic here, only forwarding. Every command runs off the main UI thread via
//! `spawn_blocking` so disk walks and cover decoding never stall the webview.

use eko_core::metadata;

#[tauri::command]
pub async fn read_metadata(path: String) -> Result<metadata::TrackMetadata, String> {
    tauri::async_runtime::spawn_blocking(move || metadata::read_metadata(path))
        .await
        .map_err(|e| format!("metadata task failed: {e}"))?
}

#[tauri::command]
pub async fn scan_music_folder(path: String) -> Result<Vec<metadata::TrackMetadata>, String> {
    tauri::async_runtime::spawn_blocking(move || metadata::scan_music_folder(path))
        .await
        .map_err(|e| format!("scan task failed: {e}"))?
}

#[tauri::command]
pub async fn read_cover(path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || metadata::read_cover(path))
        .await
        .map_err(|e| format!("cover task failed: {e}"))?
}
