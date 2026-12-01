//! The desktop app's side of engine-owned playback: how a queued item becomes a source,
//! and what macOS and the server hear when a track changes.
//!
//! The engine calls all of this from its own threads, so none of it depends on the
//! webview being awake. That is what keeps the lock screen, companion apps and scrobbles
//! right while the window is hidden.

use std::sync::Mutex;

use eko_core::engine::Source;
use eko_core::player::{ItemMedia, PlayerObserver, QueueItem, SourceResolver};
use tauri::{AppHandle, Manager};

use crate::commands::subsonic::SubsonicClient;

/// Resolves queued items: local files as they are, server tracks against the offline
/// cache first, then the connected server.
pub struct AppResolver {
    app: AppHandle,
}

impl AppResolver {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl SourceResolver for AppResolver {
    fn resolve(&self, media: &ItemMedia) -> Option<Source> {
        match media {
            ItemMedia::File { path } => Some(Source::File(path.clone())),
            ItemMedia::Remote { id, server } => {
                let cache = self.app.try_state::<eko_core::offline::OfflineCache>();
                remote_source(cache.as_deref(), server, id, || {
                    let client = self.app.state::<SubsonicClient>().current()?;
                    stream_source(client.config(), id, server)
                })
            }
        }
    }
}

/// A server track's source: its offline copy when there is a good one, otherwise
/// `stream`. The cache is asked first so downloaded tracks play with no server at all.
/// A cached file that is missing, unreadable or does not probe is evicted by the cache
/// and the track streams instead.
fn remote_source(
    cache: Option<&eko_core::offline::OfflineCache>,
    server: &str,
    id: &str,
    stream: impl FnOnce() -> Option<Source>,
) -> Option<Source> {
    // A cached track is a plain file, so it plays through the same local-file path as
    // any other file. The cache is keyed by the server the item came from (the same key
    // `stream_source` checks), so another server's song with the same id is not played.
    if let Some(path) = cache.and_then(|c| c.play_path(server, id)) {
        return Some(Source::File(path.to_string_lossy().into_owned()));
    }
    stream()
}

/// A freshly signed stream URL for `id`, but only on the server the item came from: the
/// same id on another server is a different song, or none at all.
fn stream_source(cfg: &eko_net::Config, id: &str, server: &str) -> Option<Source> {
    if eko_net::urls::server_key(cfg) != server {
        return None;
    }
    Some(Source::Url(eko_net::urls::stream_src_url(
        cfg,
        id,
        &eko_net::auth::random_salt(),
    )))
}

/// Tells macOS (the Now Playing card, companion apps) and the server about playback.
pub struct AppObserver {
    app: AppHandle,
    /// The last companion broadcast, so exact repeats are skipped.
    last_broadcast: Mutex<Option<(String, String, String)>>,
    #[cfg(target_os = "macos")]
    activity: Mutex<Option<activity::Activity>>,
}

impl AppObserver {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            last_broadcast: Mutex::new(None),
            #[cfg(target_os = "macos")]
            activity: Mutex::new(None),
        }
    }

    fn broadcast(&self, state: &str, item: Option<&QueueItem>) {
        let next = (
            state.to_string(),
            item.map(|i| i.title.clone()).unwrap_or_default(),
            item.map(|i| i.artist.clone()).unwrap_or_default(),
        );
        let mut last = self.last_broadcast.lock().unwrap();
        if last.as_ref() == Some(&next) {
            return;
        }
        #[cfg(target_os = "macos")]
        crate::broadcast::post(&next.0, &next.1, &next.2);
        *last = Some(next);
    }

    /// While audio is going out, keep macOS from App Napping EKO, so the player's thread
    /// keeps its timing with every window hidden.
    fn hold_activity(&self, playing: bool) {
        #[cfg(target_os = "macos")]
        {
            let mut held = self.activity.lock().unwrap();
            if playing && held.is_none() {
                *held = Some(activity::Activity::begin());
            } else if !playing {
                if let Some(activity) = held.take() {
                    activity.end();
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = playing;
    }
}

impl PlayerObserver for AppObserver {
    fn track_started(&self, item: &QueueItem) {
        // No cover: souvlaki only survives a local file:// cover, and a queued item never
        // carries one (see `media::set_metadata`).
        #[cfg(target_os = "macos")]
        {
            crate::media::set_metadata(
                &self.app,
                item.title.clone(),
                item.artist.clone(),
                item.album.clone(),
                None,
                Some(item.duration_ms as f64 / 1000.0),
            );
            crate::media::set_playback(&self.app, true, 0.0);
        }
        self.broadcast("Playing", Some(item));
        self.hold_activity(true);
    }

    fn playback(&self, item: Option<&QueueItem>, playing: bool, pos_ms: u64) {
        #[cfg(target_os = "macos")]
        crate::media::set_playback(&self.app, playing, pos_ms as f64 / 1000.0);
        #[cfg(not(target_os = "macos"))]
        let _ = pos_ms;
        self.broadcast(if playing { "Playing" } else { "Paused" }, item);
        self.hold_activity(playing);
    }

    fn stopped(&self, item: Option<&QueueItem>) {
        #[cfg(target_os = "macos")]
        crate::media::set_stopped(&self.app);
        self.broadcast("Stopped", item);
        self.hold_activity(false);
    }

    fn scrobble(&self, item: &QueueItem, submission: bool) {
        let ItemMedia::Remote { id, .. } = &item.media else {
            return;
        };
        let Some(client) = self.app.state::<SubsonicClient>().current() else {
            return;
        };
        let id = id.clone();
        // A plain thread: the blocking client must never be called from inside the async
        // runtime (see `commands::subsonic`), and the player's thread must not wait on the
        // network.
        std::thread::spawn(move || {
            let _ = client.scrobble(&id, submission);
        });
    }
}

#[cfg(target_os = "macos")]
mod activity {
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    /// An `NSProcessInfo` activity. While one is held, macOS does not App Nap the app.
    pub struct Activity(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    // Safety: the token is an opaque, immutable Objective-C object that is only ever
    // handed back to `endActivity`, which is safe to call from any thread.
    unsafe impl Send for Activity {}

    impl Activity {
        pub fn begin() -> Self {
            let reason = NSString::from_str("Playing audio");
            Activity(
                NSProcessInfo::processInfo().beginActivityWithOptions_reason(
                    NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
                    &reason,
                ),
            )
        }

        pub fn end(self) {
            // Safety: `self.0` is the token `beginActivityWithOptions_reason` returned,
            // which is exactly what `endActivity` expects.
            unsafe { NSProcessInfo::processInfo().endActivity(&self.0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> eko_net::Config {
        eko_net::Config {
            base_url: "https://music.example.com/".into(),
            username: "rod".into(),
            password: "hunter2".into(),
        }
    }

    #[test]
    fn a_remote_item_gets_a_fresh_stream_url_on_its_own_server() {
        let server = eko_net::urls::server_key(&cfg());
        let Some(Source::Url(first)) = stream_source(&cfg(), "tr-1", &server) else {
            panic!("no URL for an item on the connected server");
        };
        let Some(Source::Url(second)) = stream_source(&cfg(), "tr-1", &server) else {
            panic!("no URL for an item on the connected server");
        };
        assert!(first.contains("id=tr-1"));
        assert_ne!(first, second, "each start must sign with a fresh salt");
    }

    #[test]
    fn a_remote_item_from_another_server_is_unplayable() {
        assert!(stream_source(&cfg(), "tr-1", "https://other.example.com").is_none());
    }

    #[test]
    fn missing_cached_file_falls_back_to_stream_and_evicts() {
        let dir = tempfile::tempdir().unwrap();
        let cache = eko_core::offline::OfflineCache::init(dir.path().to_path_buf());
        cache
            .insert(eko_core::offline::CacheEntry {
                track_id: "tr-1".into(),
                server: eko_net::urls::server_key(&cfg()),
                file_name: "tr-1.flac".into(),
                bytes: 10,
                codec: "flac".into(),
                cached_at: 1,
                last_played_at: 0,
                partial: false,
                transcoded: false,
            })
            .unwrap();
        // The index says it is cached, but no file was ever written.
        assert!(cache
            .get(&eko_net::urls::server_key(&cfg()), "tr-1")
            .is_some());

        let server = eko_net::urls::server_key(&cfg());
        let source = remote_source(Some(&cache), &server, "tr-1", || {
            stream_source(&cfg(), "tr-1", &server)
        });

        assert!(
            matches!(source, Some(Source::Url(_))),
            "a missing cached file must stream"
        );
        assert!(
            cache.get(&server, "tr-1").is_none(),
            "the dead entry must be evicted"
        );
    }

    #[test]
    fn a_good_cached_file_plays_without_asking_the_server() {
        let dir = tempfile::tempdir().unwrap();
        let cache = eko_core::offline::OfflineCache::init(dir.path().to_path_buf());
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + 8820).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&44100u32.to_le_bytes());
        wav.extend_from_slice(&88200u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&8820u32.to_le_bytes());
        wav.extend(std::iter::repeat_n(0u8, 8820));
        std::fs::write(dir.path().join("offline").join("tr-2.wav"), &wav).unwrap();
        cache
            .insert(eko_core::offline::CacheEntry {
                track_id: "tr-2".into(),
                server: eko_net::urls::server_key(&cfg()),
                file_name: "tr-2.wav".into(),
                bytes: wav.len() as u64,
                codec: "wav".into(),
                cached_at: 1,
                last_played_at: 0,
                partial: false,
                transcoded: false,
            })
            .unwrap();

        let server = eko_net::urls::server_key(&cfg());
        let source = remote_source(Some(&cache), &server, "tr-2", || panic!("must not stream"));

        let Some(Source::File(path)) = source else {
            panic!("a good cached file must play as a plain file");
        };
        assert!(path.ends_with("tr-2.wav"));
    }

    /// The cache holds a copy of `tr-2` for one server. The same id on another server must
    /// stream (here: be refused by the stream guard), not play that copy.
    #[test]
    fn another_servers_cached_copy_is_not_played() {
        let dir = tempfile::tempdir().unwrap();
        let cache = eko_core::offline::OfflineCache::init(dir.path().to_path_buf());
        let ours = eko_net::urls::server_key(&cfg());
        std::fs::write(dir.path().join("offline").join("x.wav"), b"not even audio").unwrap();
        cache
            .insert(eko_core::offline::CacheEntry {
                track_id: "tr-2".into(),
                server: ours,
                file_name: "x.wav".into(),
                bytes: 3,
                codec: "wav".into(),
                cached_at: 1,
                last_played_at: 0,
                partial: false,
                transcoded: false,
            })
            .unwrap();

        let mut asked_the_stream = false;
        let source = remote_source(Some(&cache), "https://other.example.com", "tr-2", || {
            asked_the_stream = true;
            None
        });

        assert!(source.is_none());
        assert!(
            asked_the_stream,
            "a different server must not hit the cache"
        );
        assert!(cache
            .get(&eko_net::urls::server_key(&cfg()), "tr-2")
            .is_some());
    }
}
