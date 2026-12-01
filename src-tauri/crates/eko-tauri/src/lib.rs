#[cfg(target_os = "macos")]
mod broadcast;
mod commands;
#[cfg(target_os = "macos")]
mod media;
mod player;
mod stream;

// The offline cache (`offline`) and the parametric EQ (`param_eq`) live in `eko_core`;
// what is here are the `#[tauri::command]` wrappers in `commands::offline` and
// `commands::engine`.

use std::sync::Mutex;
// CheckMenuItem backs the "Visualizer" toggles and the Skins menu's skin/accent/theme radios.
use tauri::menu::{
    AboutMetadata, CheckMenuItem, MenuBuilder, MenuItem, PredefinedMenuItem, Submenu,
    SubmenuBuilder,
};
use tauri::Manager;
// Emitter (app.emit for menu-action events): the native menus emit `sleep:*`, `skin:*`,
// `visualizer:*` and similar events to the frontend.
use tauri::Emitter;

/// The configured Navidrome origin the `stream://` proxy is allowed to fetch (SSRF guard).
///
/// `pub(crate)` because `commands::subsonic::subsonic_set_config` keeps it in step with
/// the configured server as well — see that command's docs. Only the proxy reads it.
#[derive(Default)]
pub(crate) struct StreamOrigin(pub(crate) Mutex<Option<String>>);

/// Set/clear the allowed origin; called by the frontend on Navidrome connect/disconnect.
#[tauri::command]
fn set_stream_origin(origin: Option<String>, state: tauri::State<StreamOrigin>) {
    *state.0.lock().unwrap() = origin.filter(|s| !s.is_empty());
}

// ── Native "Skins" menu: skin + accent + dark-mode, mirrored to the frontend store ──

/// Holds the check-menu items so the frontend can keep their checkmarks in sync. It covers
/// the Visualizer menu and the Skins menu's skin/accent/theme items.
#[derive(Default)]
struct MenuItems(Mutex<std::collections::HashMap<String, CheckMenuItem<tauri::Wry>>>);

/// Decide the checkmark for a Skins-menu item. `None` means the id is not part of the
/// skin/accent/theme group and must be left alone (the Visualizer items share the map).
fn skins_menu_checked(id: &str, skin: &str, accent: &str, theme: &str) -> Option<bool> {
    match id.split_once(':') {
        Some(("skin", v)) => Some(v == skin),
        Some(("accent", v)) => Some(v == accent),
        Some(("theme", "dark")) => Some(theme == "dark"),
        _ => None,
    }
}

/// Sync the native "Skins" menu checkmarks to the frontend's current skin / accent / theme.
#[tauri::command]
fn sync_menu(skin: String, accent: String, theme: String, items: tauri::State<MenuItems>) {
    let map = items.0.lock().unwrap();
    for (id, item) in map.iter() {
        let Some(checked) = skins_menu_checked(id, &skin, &accent, &theme) else {
            continue;
        };
        let _ = item.set_checked(checked);
    }
}

/// Sync the native "Visualizer" menu checkmarks to the frontend's current visualizer state.
/// Ids not present in the current menu are simply skipped.
#[tauri::command]
fn sync_visualizer(open: bool, preset: String, items: tauri::State<MenuItems>) {
    let map = items.0.lock().unwrap();
    for (id, item) in map.iter() {
        let checked = match id.as_str() {
            "visualizer:on" => open,
            other => match other.split_once(':') {
                Some(("visualizer", v)) => v == preset,
                _ => continue,
            },
        };
        let _ = item.set_checked(checked);
    }
}

/// Build the "Controls" menu (Sleep Timer submenu). Present in every skin. The items just
/// emit `menu-action` events (`sleep:off|15|30|45|60|eot`); the frontend owns the timer state
/// and shows the live countdown pill in the transport.
fn build_controls_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let sleep = SubmenuBuilder::new(app, "Sleep Timer")
        .item(&MenuItem::with_id(
            app,
            "sleep:off",
            "Off",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "sleep:15",
            "15 Minutes",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "sleep:30",
            "30 Minutes",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "sleep:45",
            "45 Minutes",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "sleep:60",
            "60 Minutes",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "sleep:eot",
            "End of Track",
            true,
            None::<&str>,
        )?)
        .build()?;
    SubmenuBuilder::new(app, "Controls").item(&sleep).build()
}

/// Build the "Visualizer" menu: the `On` toggle (the only way to open the overlay) and the
/// preset list (Galaxy, Cymatics, Murmuration).
///
/// Returns the submenu plus the check items to register in `MenuItems` for checkmark syncing.
fn build_visualizer_menu(
    app: &tauri::AppHandle,
) -> tauri::Result<(Submenu<tauri::Wry>, Vec<CheckMenuItem<tauri::Wry>>)> {
    let viz_on = CheckMenuItem::with_id(app, "visualizer:on", "On", true, false, None::<&str>)?;
    let mut b = SubmenuBuilder::new(app, "Visualizer").item(&viz_on);
    let mut items = vec![viz_on];

    let galaxy =
        CheckMenuItem::with_id(app, "visualizer:galaxy", "Galaxy", true, true, None::<&str>)?;
    let cymatics = CheckMenuItem::with_id(
        app,
        "visualizer:cymatics",
        "Cymatics",
        true,
        false,
        None::<&str>,
    )?;
    let murmuration = CheckMenuItem::with_id(
        app,
        "visualizer:murmuration",
        "Murmuration",
        true,
        false,
        None::<&str>,
    )?;
    b = b
        .separator()
        .item(&galaxy)
        .item(&cymatics)
        .item(&murmuration);
    items.extend([galaxy, cymatics, murmuration]);

    Ok((b.build()?, items))
}

/// Show, restore and focus the main window. Closing it only hides it (see the close handler in
/// `App.tsx`), so this is how the player comes back: from a Dock click (`RunEvent::Reopen`) and
/// from Window > EKO.
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Build the full native menu (app, Edit, Controls, Skins, Visualizer, Window) and apply it.
/// Called once at startup.
fn apply_menu(app: &tauri::AppHandle) -> tauri::Result<()> {
    let about = AboutMetadata {
        name: Some("EKO".into()),
        version: Some(app.package_info().version.to_string()),
        copyright: Some("© 2026 Reactive Pixels".into()),
        comments: Some("The beautiful native Mac client for Navidrome & self-hosted music.".into()),
        website: Some("https://github.com/reactivepixels/eko".into()),
        website_label: Some("GitHub".into()),
        ..Default::default()
    };
    let app_menu = SubmenuBuilder::new(app, "EKO")
        .item(&PredefinedMenuItem::about(
            app,
            Some("About EKO"),
            Some(about),
        )?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;

    // Edit menu — REQUIRED on macOS for Cmd+X/C/V/A (and undo/redo) to work inside the webview's
    // text fields, e.g. pasting a server password on the connect screen. WKWebView takes these
    // shortcuts from the app's native Edit menu; without it they silently do nothing.
    // (github.com/reactivepixels/eko#3)
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;

    // Window menu: the standard items plus a way back to the player once its window is closed.
    let show_main = MenuItem::with_id(app, "window:main", "EKO", true, Some("CmdOrCtrl+0"))?;
    let window_menu = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, Some("Zoom"))?)
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .separator()
        .item(&show_main)
        .build()?;

    // Controls (Sleep Timer), always present.
    let controls_menu = build_controls_menu(app)?;

    // Reset the checkmark-sync map; repopulate below for whichever menus are present.
    app.state::<MenuItems>().0.lock().unwrap().clear();

    let (visualizer_menu, viz_items) = build_visualizer_menu(app)?;
    {
        let st = app.state::<MenuItems>();
        let mut map = st.0.lock().unwrap();
        for it in &viz_items {
            map.insert(it.id().as_ref().to_string(), it.clone());
        }
    }

    let porcelain =
        CheckMenuItem::with_id(app, "skin:porcelain", "Porcelain", true, true, None::<&str>)?;
    let studio = CheckMenuItem::with_id(app, "skin:studio", "Studio", true, false, None::<&str>)?;
    let aether = CheckMenuItem::with_id(app, "skin:aether", "Aether", true, false, None::<&str>)?;
    let acc_orange =
        CheckMenuItem::with_id(app, "accent:orange", "Orange", true, true, None::<&str>)?;
    let acc_violet =
        CheckMenuItem::with_id(app, "accent:violet", "Violet", true, false, None::<&str>)?;
    let acc_blue = CheckMenuItem::with_id(app, "accent:blue", "Blue", true, false, None::<&str>)?;
    let acc_teal = CheckMenuItem::with_id(app, "accent:teal", "Teal", true, false, None::<&str>)?;
    let acc_graphite = CheckMenuItem::with_id(
        app,
        "accent:graphite",
        "Graphite",
        true,
        false,
        None::<&str>,
    )?;
    let acc_cyan = CheckMenuItem::with_id(app, "accent:cyan", "Cyan", true, false, None::<&str>)?;
    let theme_dark =
        CheckMenuItem::with_id(app, "theme:dark", "Dark Mode", true, false, None::<&str>)?;
    let accent_menu = SubmenuBuilder::new(app, "Accent")
        .item(&acc_orange)
        .item(&acc_violet)
        .item(&acc_blue)
        .item(&acc_teal)
        .item(&acc_graphite)
        .item(&acc_cyan)
        .build()?;
    let skins_menu = SubmenuBuilder::new(app, "Skins")
        .item(&porcelain)
        .item(&studio)
        .item(&aether)
        .separator()
        .item(&accent_menu)
        .separator()
        .item(&theme_dark)
        .build()?;
    {
        let st = app.state::<MenuItems>();
        let mut map = st.0.lock().unwrap();
        for it in [
            &porcelain,
            &studio,
            &aether,
            &acc_orange,
            &acc_violet,
            &acc_blue,
            &acc_teal,
            &acc_graphite,
            &acc_cyan,
            &theme_dark,
        ] {
            map.insert(it.id().as_ref().to_string(), it.clone());
        }
        // Visualizer items were already registered above.
    }

    app.set_menu(
        MenuBuilder::new(app)
            .items(&[
                &app_menu,
                &edit_menu,
                &controls_menu,
                &skins_menu,
                &visualizer_menu,
                &window_menu,
            ])
            .build()?,
    )?;
    Ok(())
}

// ── Credential persistence (Keychain primary, file mirror fallback) ─────────────
//
// The macOS Keychain is the primary, secure credential store. But an UNSIGNED build
// run under Gatekeeper app-translocation (e.g. a DMG downloaded from GitHub before we
// have an Apple Developer ID) is mounted from a random read-only path and gets an
// unstable code identity — so Keychain items written in one launch cannot be read
// back in the next, and logins appear "not persisted". (Server *metadata* in the
// WebView's localStorage survives because it's keyed to the bundle id, not the path;
// the Keychain ACL is keyed to the code signature, which is what breaks.)
//
// To make credentials survive relaunch TODAY we mirror them to a 0600 JSON file under
// the app data dir — which is bundle-id-keyed and therefore stable across
// translocation — and fall back to it when the Keychain read misses. Values are
// lightly obfuscated (XOR + base64) so the file isn't casually readable; this is NOT
// cryptography — the OS file permissions are the real protection. Once Developer ID
// signing lands, the Keychain round-trips and this becomes a redundant mirror we can
// encrypt or drop. This path serves multi-server credential storage.

const SECRET_PAD: &[u8] = b"eko-secret-pad-v1-not-for-real-security";

/// Detect Gatekeeper app-translocation: a translocated (unsigned/quarantined) bundle
/// runs from `…/AppTranslocation/…`, where the Keychain neither persists nor reads
/// reliably (and can raise auth prompts). When translocated we skip the Keychain
/// entirely and use the file mirror.
fn keychain_usable() -> bool {
    std::env::current_exe()
        .map(|p| !p.to_string_lossy().contains("/AppTranslocation/"))
        .unwrap_or(true)
}

fn obfuscate(value: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = value
        .as_bytes()
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ SECRET_PAD[i % SECRET_PAD.len()])
        .collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn deobfuscate(encoded: &str) -> Option<String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let plain: Vec<u8> = bytes
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ SECRET_PAD[i % SECRET_PAD.len()])
        .collect();
    String::from_utf8(plain).ok()
}

fn secrets_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("secrets.json"))
}

fn read_file_secrets(app: &tauri::AppHandle) -> std::collections::HashMap<String, String> {
    secrets_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_file_secrets(app: &tauri::AppHandle, map: &std::collections::HashMap<String, String>) {
    let Some(path) = secrets_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(raw) = serde_json::to_string(map) else {
        return;
    };
    let _ = write_private_file(&path, raw.as_bytes());
}

/// Write `bytes` to `path`, creating it readable by the owner only from the first byte
/// (no window where a fresh file has the default umask). A file that already exists keeps
/// its content replaced and is tightened to 0600 as well.
fn write_private_file(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let existed = path.exists();
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    // `mode` only applies when the file is created. One that was already there keeps its old
    // permissions, so tighten those.
    #[cfg(unix)]
    if existed {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = existed;
    file.write_all(bytes)
}

/// Store `value` for `key` — in the Keychain (when usable) and always in the file
/// mirror so it survives relaunch on unsigned builds.
#[tauri::command]
fn secret_set(app: tauri::AppHandle, key: String, value: String) -> Result<(), String> {
    if keychain_usable() {
        if let Ok(entry) = keyring::Entry::new("com.reactivepixels.eko", &key) {
            let _ = entry.set_password(&value);
        }
    }
    let mut map = read_file_secrets(&app);
    map.insert(key, obfuscate(&value));
    write_file_secrets(&app, &map);
    Ok(())
}

/// Retrieve a secret: prefer the Keychain (authoritative on signed builds), fall back
/// to the file mirror. Returns `None` when neither has it.
#[tauri::command]
fn secret_get(app: tauri::AppHandle, key: String) -> Result<Option<String>, String> {
    if keychain_usable() {
        if let Ok(entry) = keyring::Entry::new("com.reactivepixels.eko", &key) {
            if let Ok(v) = entry.get_password() {
                return Ok(Some(v));
            }
        }
    }
    Ok(read_file_secrets(&app)
        .get(&key)
        .and_then(|v| deobfuscate(v)))
}

/// Delete a secret from both stores; idempotent.
#[tauri::command]
fn secret_delete(app: tauri::AppHandle, key: String) -> Result<(), String> {
    if keychain_usable() {
        if let Ok(entry) = keyring::Entry::new("com.reactivepixels.eko", &key) {
            let _ = entry.delete_credential(); // ignore NoEntry / errors — best-effort
        }
    }
    let mut map = read_file_secrets(&app);
    map.remove(&key);
    write_file_secrets(&app, &map);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .manage(eko_core::engine::Engine::default())
        .manage(StreamOrigin::default())
        // The OpenSubsonic client — empty until the frontend calls `subsonic_set_config`.
        .manage(commands::subsonic::SubsonicClient::default());

    // The checkmark-sync map for the Visualizer and Skins menus.
    builder = builder.manage(MenuItems::default());

    #[cfg(target_os = "macos")]
    {
        builder = builder.manage(media::Media::default());
    }

    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // No `tauri_plugin_http`: it existed solely to give the old TypeScript Subsonic
        // client a CORS-free `fetch`, and that client is gone. Every remaining HTTP caller
        // is Rust-side and uses `reqwest` directly — `eko-net` for the OpenSubsonic API,
        // `stream.rs` for the audio/art proxy, and `tauri-plugin-updater` internally.
        // Its `http:default` capability entry went with it (a capability naming an
        // unregistered plugin fails the build, so the two must move together).
        // Progressive audio streaming proxy — see src/stream.rs (restricted to the configured origin).
        .register_asynchronous_uri_scheme_protocol("stream", |ctx, request, responder| {
            let uri = request.uri().to_string();
            let range = request
                .headers()
                .get(tauri::http::header::RANGE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let allowed = ctx
                .app_handle()
                .state::<StreamOrigin>()
                .0
                .lock()
                .unwrap()
                .clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(stream::proxy(uri, range, allowed).await);
            });
        })
        .setup(|app| {
            let h = app.handle();

            // Native menu: app, Edit, Controls, Skins, Visualizer, Window.
            apply_menu(h)?;

            // Menu clicks → tell the frontend. The
            // frontend updates its store (the source of truth) + re-syncs any checkmarks.
            app.on_menu_event(move |app, event| {
                let id = event.id().as_ref().to_string();
                if id == "window:main" {
                    // Show it here so it works even if the webview is busy; the frontend also
                    // hears about it and leaves the mini player if that is up.
                    show_main_window(app);
                    let _ = app.emit("menu-action", id);
                    return;
                }
                if id.starts_with("sleep:")
                    || id.starts_with("skin:")
                    || id.starts_with("accent:")
                    || id.starts_with("theme:")
                    || id.starts_with("visualizer:")
                {
                    // Skin and accent are radio groups, but a native check item toggles
                    // itself on click, so clicking the active one would leave the group
                    // with nothing checked. Put the checkmark back; the frontend's sync
                    // then clears the others.
                    if id.starts_with("skin:") || id.starts_with("accent:") {
                        if let Some(item) = app.state::<MenuItems>().0.lock().unwrap().get(&id) {
                            let _ = item.set_checked(true);
                        }
                    }
                    let _ = app.emit("menu-action", id);
                }
            });

            // Engine-owned playback: how queued items become sources, and who hears about
            // track changes. The resolver looks the offline cache up per item, so it does
            // not matter that the cache is managed further down.
            {
                let engine = h.state::<eko_core::engine::Engine>();
                engine.set_resolver(std::sync::Arc::new(player::AppResolver::new(h.clone())));
                engine.set_observer(std::sync::Arc::new(player::AppObserver::new(h.clone())));
            }

            // System "Now Playing" + hardware media keys (macOS). Must be set up on the
            // main thread, which `setup` runs on.
            #[cfg(target_os = "macos")]
            media::init(&h.clone());

            // Offline cache. The AppHandle is needed to resolve the cache directory; `eko-core` is
            // Tauri-free, so we resolve it here and pass the path in. This expression
            // is verbatim what `OfflineCache::init` used to run against the handle —
            // changing it would silently relocate every existing user's offline library.
            // `init` still appends the `offline/` subdirectory itself.
            app.manage(eko_core::offline::OfflineCache::init(
                h.path()
                    .app_cache_dir()
                    .unwrap_or_else(|_| std::path::PathBuf::from(".")),
            ));

            Ok(())
        })
        // ── Command handler ─────────────────────────────────────────────────────
        .invoke_handler(tauri::generate_handler![
            commands::metadata::read_metadata,
            commands::metadata::scan_music_folder,
            commands::metadata::read_cover,
            commands::engine::engine_play,
            commands::engine::engine_play_url,
            commands::engine::engine_pause,
            commands::engine::engine_resume,
            commands::engine::engine_seek,
            commands::engine::engine_stop,
            commands::engine::engine_status,
            commands::engine::engine_bands,
            commands::engine::engine_set_eq,
            commands::engine::engine_set_eq_mode,
            commands::engine::engine_set_volume,
            commands::engine::engine_set_replaygain,
            commands::engine::engine_set_now_playing,
            commands::engine::engine_now_playing,
            commands::engine::engine_list_devices,
            commands::engine::engine_set_device,
            commands::player::engine_poll,
            commands::player::queue_sync,
            commands::player::queue_restore,
            commands::player::queue_clear,
            commands::player::player_play,
            commands::player::player_next,
            commands::player::player_prev,
            commands::player::player_toggle,
            commands::player::player_pause,
            commands::player::player_resume,
            commands::player::player_stop,
            commands::player::player_seek,
            commands::player::player_set_modes,
            commands::player::player_set_replaygain,
            commands::player::player_set_scrobble,
            commands::player::player_sleep_after_track,
            commands::player::player_sleep_in,
            commands::player::player_cancel_sleep,
            commands::player::player_restart,
            // ── The bit-perfect seal (ONE derivation for the GUI and the CLI) ──
            commands::signal::signal_path,
            commands::signal::signal_replaygain,
            set_stream_origin,
            // ── Keychain commands (multi-server credential storage) ──
            secret_set,
            secret_get,
            secret_delete,
            // ── Visualizer menu sync ───
            sync_visualizer,
            // ── OpenSubsonic (`eko-net`; credentials never reach the webview) ──
            commands::subsonic::subsonic_set_config,
            commands::subsonic::subsonic_ping,
            commands::subsonic::subsonic_get_albums,
            commands::subsonic::subsonic_get_songs,
            commands::subsonic::subsonic_get_album,
            commands::subsonic::subsonic_search,
            commands::subsonic::subsonic_get_playlists,
            commands::subsonic::subsonic_get_playlist,
            commands::subsonic::subsonic_get_random_songs,
            commands::subsonic::subsonic_get_genres,
            commands::subsonic::subsonic_get_album_list2,
            commands::subsonic::subsonic_get_similar_songs2,
            commands::subsonic::subsonic_get_artist_info2,
            commands::subsonic::subsonic_get_starred2,
            commands::subsonic::subsonic_scrobble,
            commands::subsonic::subsonic_get_lyrics_by_song_id,
            commands::subsonic::subsonic_get_lyrics_legacy,
            // ── Menu sync + offline cache + parametric EQ ─────────────────
            sync_menu,
            commands::engine::engine_set_param_eq,
            commands::engine::engine_eq_curve,
            commands::engine::engine_parse_autoeq,
            commands::engine::engine_import_autoeq_file,
            commands::offline::cache_track,
            commands::offline::cache_album,
            commands::offline::remove_offline,
            commands::offline::offline_list,
            commands::offline::offline_stats,
            commands::offline::set_cache_limit,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                #[cfg(target_os = "macos")]
                eko_core::coreaudio::restore_all();
            }
            // Dock icon clicked. With no window on screen (the player was closed, which hides
            // it), bring the player back. When the mini player is up, leave things as they are.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => show_main_window(app),
            _ => {}
        });
}

#[cfg(test)]
mod menu_tests {
    use super::skins_menu_checked;

    #[test]
    fn skins_sync_leaves_visualizer_items_alone() {
        for id in [
            "visualizer:on",
            "visualizer:galaxy",
            "visualizer:cymatics",
            "visualizer:murmuration",
        ] {
            assert_eq!(
                skins_menu_checked(id, "studio", "cyan", "dark"),
                None,
                "{id}"
            );
        }
    }

    #[test]
    fn skins_sync_checks_the_matching_items() {
        assert_eq!(
            skins_menu_checked("skin:studio", "studio", "cyan", "dark"),
            Some(true)
        );
        assert_eq!(
            skins_menu_checked("skin:aether", "studio", "cyan", "dark"),
            Some(false)
        );
        assert_eq!(
            skins_menu_checked("accent:cyan", "studio", "cyan", "light"),
            Some(true)
        );
        assert_eq!(
            skins_menu_checked("accent:blue", "studio", "cyan", "light"),
            Some(false)
        );
        assert_eq!(
            skins_menu_checked("theme:dark", "studio", "cyan", "dark"),
            Some(true)
        );
        assert_eq!(
            skins_menu_checked("theme:dark", "studio", "cyan", "light"),
            Some(false)
        );
    }
}

#[cfg(all(test, unix))]
mod secrets_file_tests {
    use super::write_private_file;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn a_new_secrets_file_is_owner_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        // The mode must come from the create call itself: nothing chmods a new file later,
        // and the usual umask (022) would otherwise leave it 0644.
        write_private_file(&path, b"{}").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(std::fs::read(&path).unwrap(), b"{}");
    }

    #[test]
    fn an_existing_loose_file_is_tightened_and_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        std::fs::write(&path, b"old old old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_private_file(&path, b"{}").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(std::fs::read(&path).unwrap(), b"{}");
    }
}
