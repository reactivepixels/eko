# Changelog

All notable changes to EKO will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
EKO uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
The project is pre-1.0: the API and feature set are still settling.

## [Unreleased]

## [0.5.7] - 2026-12-31

### Added
- **EKO keeps a copy of your album covers.** They load without asking your server every time, and
  are refreshed after 7 days. They take up 256 MB at most.

### Changed
- **Big libraries are much faster.** EKO now draws only the albums, tracks and queue rows you can
  see, so scrolling, sorting and moving between views stay quick with thousands of albums.
- **Search keeps up with your typing.** Results narrow as you type, before the server has answered.
- **Albums and playlists open straight away.** The songs load in the background. If they can't be
  loaded, EKO says so and offers a Retry button.
- **Long album titles now end in an ellipsis.** Hover over one to scroll the full title.

Thanks to @sghael for all of these.

## [0.5.6] - 2026-12-27

### Added
- **Server playlists update without reconnecting.** EKO checks when you open Playlists,
  when you return to the window and every five minutes while the server view is visible.

### Fixed
- **EKO no longer uses more and more memory as it plays.** Songs that followed each other at the
  same sample rate all stayed in memory until you skipped or stopped. Each one is now freed when
  it ends, and stopping frees the rest.
- **The library uses far less memory.** Every album title had its own graphics layer, even when it
  wasn't moving, which added up quickly with a large library.
- **Browsing local music no longer freezes the window.** Scanning folders, reading tags and
  loading covers now happen in the background.

## [0.5.5] - 2026-12-02

### Changed
- **EKO has a new logo.** The app icon, the wordmark in the top bar and the connect screen are
  all new. The O now carries a nested inner ring and an echo, which is what the name is about.

## [0.5.4] - 2026-12-02

### Security
- **Server passwords are now kept in the macOS Keychain.** Earlier versions stored them in a
  private file in EKO's app data folder, readable only by your account but not encrypted. Your
  saved password moves into the Keychain the first time EKO reads it, so you stay logged in.
  The file is now only a fallback for when the Keychain can't be used.

### Fixed
- **The library no longer lists Opus and WMA files.** EKO can't decode either format yet, so
  those tracks failed as soon as you pressed play.

## [0.5.3] - 2026-12-02

### Fixed
- **No more re-entering your server login after an update.** The first launch after an update
  could fail to reach a server on your local network while macOS asked for Local Network access,
  which dropped you on the connect screen. EKO now keeps trying for about 30 seconds, long enough
  to click Allow. If it still can't connect, the connect screen fills in your saved server and
  offers a Retry button.
- **Retyping a login no longer adds the same server twice.** It updates the one you already have.
- **The connect screen no longer flashes up at launch** while EKO reconnects to your server.
- **The Studio skin fills the Now Playing screen.** Its spectrum grows with the window and the EQ
  knobs spread across the full width, like the other skins.

## [0.5.2] - 2026-12-02

### Fixed
- **Closing the window no longer strands the player.** The music kept playing but there was no
  way to get EKO's window back. Closing it now just hides it, like Music: click EKO in the Dock
  to bring it back.

### Added
- **A Window menu**, with Minimize, Zoom, Close Window and EKO (Cmd+0), which brings the player
  back from anywhere, including the mini player.

## [0.5.1] - 2026-12-01

### Fixed
- **Offline downloads no longer freeze the app.** Tracks download in the background, so EKO
  stays responsive while a big album comes down.
- **A failed album download says so.** It reports the error and clears its row instead of
  showing "Downloading" forever.
- **The offline cache stays under its size limit**, and lowering the limit frees space straight
  away.
- **Changing skin, accent or theme keeps your Visualizer menu checkmarks.**
- Unknown audio formats are no longer labelled as MP3.

### Changed
- Offline tracks are matched by server as well as track id, so two servers can't swap each
  other's songs. This changes the cache format, so existing offline downloads are cleared once
  the first time you open 0.5.1.

### Security
- Offline downloads only fetch from the server you connected to, including after redirects.
- The saved-servers file is created readable by you alone from the start.
- Each release now ships with a SHA-256 checksum and a signed build provenance attestation.

## [0.5.0] - 2026-12-01

Everything is free now. EKO is one app with every feature in it, open source under MIT.

### Added
- **Offline playback.** Keep Navidrome tracks on your Mac and play them with no connection.
- **Smart playlists and instant mix.** Rule-based playlists that keep themselves up to date, and
  a one-click mix from any track or album on your server.
- **Parametric EQ with AutoEQ import.** Up to 20 bands with a preamp. Load an AutoEQ
  `ParametricEQ.txt` to match your headphones.
- **Studio and Aether skins**, alongside Porcelain. Switch between them from the Skins menu.
- **More visualizer scenes.** Cymatics and Murmuration join Galaxy in the Visualizer menu.

### Changed
- Offline tracks are stored as plain audio files in EKO's cache folder.
- Dependencies updated to their latest compatible releases.

## [0.4.38] - 2026-09-17

### Fixed
- **Playback no longer stops when EKO is in the background.** With the window hidden or
  minimised, EKO stopped at the end of each track and only carried on once you brought it back.
  The next track now starts on time whatever the window is doing, and ReplayGain, scrobbling,
  the sleep timer and the lock-screen card keep up with it.
- **The mini player moves on to the next track.** In mini-player mode, playback stopped at the
  end of every track.
- **Changing tracks with an output device selected no longer leaves the previous track
  playing.** With a specific output chosen, such as a DAC, every track change kept the old track
  running underneath the new one, and pause couldn't stop it.
- **Media keys and Control Center respond straight away** while the main window is hidden.

### Changed
- **Removing the track that's playing lets it finish,** then playback continues with the track
  that followed it. It used to jump back to the top of the queue.
- **The sleep timer's "End of track" stops at the end of the track** and leaves the next one
  ready, so pressing Play carries on from there.
- **Tracks reached through a gapless transition are scrobbled.** Previously only the first track
  of an uninterrupted run was.

## [0.4.37] - 2026-08-24

### Fixed
- **The window's close button works again.** Since 0.4.33 clicking the red button did nothing,
  leaving ⌘Q or the EKO menu as the only way to quit.

### Added
- **Tracks now lists your whole server library.** The section stayed empty until you typed a
  search; it now loads every track on your server the first time you open it, filling in as it
  goes. Searching still narrows to the server's own matches.

### Changed
- **Server search returns up to 200 matching tracks**, up from 50, enough to find a song in a
  library too large to browse.

## [0.4.36] - 2026-07-30

### Fixed
- **Your whole server library now loads.** EKO fetched only the first 500 albums and stopped, so
  larger libraries silently appeared truncated. It now pages through every album, showing the
  first page immediately and filling in the rest behind it.
- **Search actually searches your server**: including by song title, which wasn't possible
  before. Previously the search box could only filter the albums already on screen.

### Changed
- The server address field no longer comes pre-filled with a placeholder address you had to
  clear first.

## [0.4.35] - 2026-07-28

### Changed
- **The visualizer now opens from the menu bar** (**Visualizer ▸ On**) instead of a top-bar
  button, matching the rest of EKO's native-menu design.

## [0.4.34] - 2026-07-28

### Added
- **Free GPU visualizer (Galaxy).** A full-window particle-galaxy visualizer, driven live by
  the audio, is now free. Open it from **Visualizer ▸ On** in the menu bar. Two additional
  presets (Cymatics, Murmuration) remain Pro.

## [0.4.33] - 2026-07-28

### Fixed
- **Volume (and other settings) reset after quitting mid-playback.** Autosave was debounced
  (2500ms) and re-armed on every playback tick (~8x/sec), so the pending write could never
  fire while a track was playing, so quitting during playback silently dropped whatever changed
  that session. State is now flushed synchronously right before the window closes.

## [0.4.32] - 2026-07-28

### Added
- **Accent color picker.** A free swatch row in the top bar (orange/violet/blue/teal/graphite/cyan)
  lets you pick an accent color without needing Pro. This was already free at the engine/store
  level but had no in-app control after the old Customize panel was removed.

## [0.4.31] - 2026-07-13

### Fixed
- **Paste now works in text fields (Cmd+V).** Added a native macOS Edit menu, so Cmd+X / C / V / A
  and Undo/Redo work in inputs, most importantly pasting a password on the server connect screen.
  (macOS routes these shortcuts through the app's Edit menu, which EKO was missing.) Thanks to
  @rtconner (#3).

## [0.4.30] - 2026-07-10

### Fixed
- **"Download & Install" button styling.** The update-panel button now shows its intended
  accent colour (it had been rendering muted grey) and no longer carries a stray hard-edged
  border. It is a clean raised pill matching the transport controls.

## [0.4.29] - 2026-07-10

### Fixed
- **Spectrum/EQ display now renders on older macOS.** On older macOS versions the Now Playing
  spectrum could appear frozen or blank (a modern canvas API was missing from the system
  WebView); it now draws everywhere EKO runs.
- **Lower CPU during playback on older Intel Macs.** The spectrum and level-meter animations are
  capped to ~30fps and no longer run a runaway redraw loop, noticeably easier on older hardware
  (calmer fans).

### Changed
- Evened out the sidebar module spacing.
- README: the prebuilt DMG is correctly described as **universal** (Apple Silicon + Intel).

## [0.4.28] - 2026-07-07

### Changed
- **Tidier "update available" panel.** Release notes are now a short teaser instead of a
  wall of text, and the "Download & Install" button sits on its own line (no more awkward
  wrapping), with "Later" beneath it.

## [0.4.27] - 2026-07-07

### Fixed
- **Connecting to servers on your local network (macOS 15+).** EKO now declares Local
  Network usage, so macOS prompts to allow it. Previously a signed build could be silently
  blocked from reaching a Navidrome server by its LAN address. Allow EKO under System
  Settings → Privacy & Security → Local Network if prompted.
- **Readable in-app update notes.** The "Updates" panel now shows the release's changelog
  instead of a raw link.

## [0.4.26] - 2026-07-07

### Fixed
- **Clearer server connection errors.** When EKO can't reach a Navidrome server it now
  shows a short, actionable message (check the address / that the server is running / macOS
  Local Network permission) instead of a raw internal request dump.

## [0.4.25] - 2026-07-07

### Added
- **In-app auto-updates.** EKO now checks for new versions on launch and can download,
  install, and relaunch itself. Update packages are signed and verified against a key
  built into the app. (Previously download-only.)

### Changed
- **Universal build, now runs on Intel Macs too.** Releases ship a single universal
  (Apple Silicon + Intel) `.dmg`, so EKO runs natively on older Intel Macs as well as
  Apple Silicon.

## [0.4.24] - 2026-07-07

### Changed
- **Documentation**: updated the README install steps for signed & notarized builds
  (removed the obsolete `xattr` / Gatekeeper workaround). No app changes since 0.4.23.

## [0.4.23] - 2026-07-07

### Changed
- **Releases are now signed & notarized with an Apple Developer ID.** macOS builds are
  code-signed, notarized by Apple, and stapled (both the app and the DMG), so EKO opens
  with a normal double-click, with no more right-click → Open or `xattr` workaround on first
  launch. (The in-app auto-updater remains disabled for now; releases are download-only.)

## [0.4.22] - 2026-07-06

### Fixed
- **Sidebar OFFLINE card spacing.** The storage usage bar sat flush against the
  "N B / N GiB (N%)" line above it; it now has a small gap so it no longer touches
  the text.

## [0.4.21] - 2026-07-06

### Fixed
- **Sidebar OUTPUT showed a placeholder DAC instead of the real device.** When connected
  to a server the sidebar hardcoded `Topping E50 · USB / EXCLUSIVE · 768k` regardless of
  the actual output hardware, so e.g. MacBook Pro Speakers users were told they were on a
  Topping DAC, a mismatch with the (correct) Now Playing signal path. The card now reads
  the real CoreAudio device and its live rate/seal, consistent with the deck.
  (Thanks to @tim-lo for the first-ever bug report, #1.)

## [0.4.1] - 2026-06-25

### Added
- **Auto-updater**: the in-app update check + one-click background update (`tauri-plugin-updater`)
  is now wired and shipping (previously deferred).
- **Sleep timer**, **lyrics**, and **scrobbling**.

### Changed
- **Unified biquad DSP.** The EQ filter math is consolidated into one module
  (`src-tauri/src/biquad.rs`), used by the 10-band graphic EQ (`engine.rs`); the EQ response
  curve is computed in Rust via `engine_eq_curve`.

## [0.3.1] - 2026-06-20

Patch release: ship a working, downloadable macOS build.

### Fixed
- **macOS release pipeline**: releases now produce a working DMG **without** a paid Apple
  Developer ID: an ad-hoc (unsigned) build that opens via right-click → **Open** (or
  `xattr -dr com.apple.quarantine /Applications/EKO.app`). The workflow auto-upgrades to a
  signed + notarized build the moment the Apple signing secrets are configured. Previously every
  release run died at the codesign step ("failed to import keychain certificate").

> The **light/dark theme × user-selectable accent** UI landed in the 0.3.0 commit; 0.3.1 is the
> first release you can actually download and run cleanly.

## [0.3.0] - 2026-06-20

### Added
- **System "Now Playing" + hardware media keys (macOS)**: the lock-screen / Control-Center
  now-playing card and the F7/F8/F9 keys (and headphone controls) now drive EKO, via
  `MPNowPlayingInfoCenter` / `MPRemoteCommandCenter` (the `souvlaki` crate, `src-tauri/src/media.rs`).
  Remote commands are routed into the existing `eko:cmd` event path, so one command channel
  serves the mini player and the OS alike. Metadata, play/pause and elapsed position push on
  every transition; server cover art appears on the card.
- **Right-click context menus**: albums (Play album / Play next / Add to queue), track rows
  (Play / Play next / Add to queue) and queue rows (Play now / Remove). One reusable
  `ContextMenu` component; viewport-clamped, theme-aware, closes on outside-click / Esc / scroll.

## [0.2.0] - 2026-06-20

Security + robustness hardening over the v0.1.0 preview (no feature regressions):

- **Security:** the `stream://` proxy is now restricted to the configured Navidrome
  origin (was an open SSRF); the broad `**` filesystem capability was removed; a
  Content-Security-Policy was added; the Navidrome password moved from plaintext
  `localStorage` to the macOS Keychain.
- **Engine:** the realtime audio callback recovers from a poisoned lock instead of
  crashing; seek arithmetic is clamped; network streams get timeouts + a stall guard;
  a device error clears playback state; **the DAC's sample rate is restored on quit.**
- **Frontend:** gapless session state resets on queue edits; a poll generation guard
  fixes an after-stop race; the file-open path carries all track metadata; faster,
  stickier seek bar; ReplayGain now also works for Navidrome.

### Added

#### Audio engine
- Native Rust audio engine (`src-tauri/src/engine.rs`): replaces all use of the
  Web Audio API. `symphonia` decodes local files; `cpal` opens the output stream
  at the file's own sample rate. Both local files and Navidrome/Subsonic HTTP
  streams travel the same code path.
- Bit-perfect bypass: when EQ is flat AND software volume is at unity (1.0), the
  cpal callback uses `copy_from_slice` to write samples untouched rather than
  passing them through the DSP chain.
- 10-band RBJ biquad EQ in the engine (`engine_set_eq`); each band is a
  second-order parametric filter computed per-sample. The entire chain is skipped
  when all bands are at 0 dB.
- Software volume with square-law scaling (`engine_set_volume`). Unity (100%)
  preserves the bit-perfect bypass; any other value routes through the multiply
  path.
- 32-band Rust FFT spectrum analyser (`rustfft`); exposed via `engine_bands`
  command and polled by the frontend at animation-frame rate.
- Streaming decode into a growing `Mutex<Vec<f32>>` buffer: playback of server
  tracks starts as soon as enough samples are decoded; seek and FFT have random
  access into the full buffer without waiting for a complete download.
- `HttpSource` for Navidrome/Subsonic: `reqwest::blocking` streams server URLs
  directly into the symphonia decoder.
- `engine_list_devices` / `engine_set_device`: cpal device enumeration and
  explicit DAC selection, persisted across relaunches.
- `EngineStatus` struct exposed to the frontend: `rate` (stream rate), `src_rate`
  (file rate), `dev_rate` (actual device rate read back from CoreAudio), `bits`,
  `codec`, `device`.
- ReplayGain volume normalisation (**off by default**). Full
  stack: reads RG tags (`metadata.rs`: track/album gain + peak, tolerant `"-6.34 dB"`
  parser); `engine_set_replaygain` applies the chosen gain in dB as a linear multiplier
  folded into the volume stage; a store mode (`off`/`track`/`album`, persisted) selects
  track vs album gain and **peak-limits** positive gains to prevent clipping; an
  Off/Track/Album picker in the signal path drives it, and the seal honestly shows
  `REPLAYGAIN` when active. Unity (off / 0 dB) preserves the bit-perfect bypass, an
  invariant now pinned by a unit test (`is_bitperfect`, refactored out of the realtime
  callback). Works for **local files and Navidrome/Subsonic** (OpenSubsonic `replayGain` tags
  mapped through the same path).
- Gapless playback: same-rate tracks play through one continuous cpal
  stream with no seam (and bit-perfect); a rate change between tracks rebuilds the stream (tiny
  gap, bit-perfect preserved), exactly like Roon. Implemented by continuing the decode loop into
  a queued next source at end-of-track (`engine_enqueue` + `Source` + `open_source`), with
  per-track segment offsets (`seg_starts`) so position/seek/`seg` are reported relative to the
  current track. **The cpal callback is byte-identical**, since it reads one contiguous buffer, so
  the bit-perfect path is untouched, and a single track collapses to the previous math. The
  frontend arms the next track ~12s before the end and advances the displayed track on the
  engine's `seg` without restarting. Unit-tested boundary math (`segment_at`).
- Resume last session (local queues): the last local queue, current
  track, and position persist; on launch they're restored **paused** (never auto-playing),
  and the first play seeks to where you left off. Defensive: wrapped in the existing
  restore guard, server queues excluded (their stream URLs need a live login).

#### CoreAudio device-rate matching on macOS
- Hand-written CoreAudio HAL FFI (`src-tauri/src/coreaudio.rs`, macOS-only).
  Sets `kAudioDevicePropertyNominalSampleRate` on the selected output device to
  match the playing file's sample rate before the cpal stream opens.
- On a 44.1 kHz file the device switches to 44.1 kHz; on a 96 kHz file to 96 kHz.
  The OS mixer resample that Apple Music and most players silently apply is
  bypassed entirely, the same technique Roon and Audirvana use.
- `dev_rate` is read back from the device after the switch so the seal reflects the
  device's actual operating rate, not the intended one. If the device cannot match
  (e.g. a Bluetooth sink locked to 48 kHz) the seal honestly shows RESAMPLED.

#### Signal path display
- `SignalPath.tsx` (Concept G): SOURCE → ENGINE → OUTPUT chain rendered in the
  neumorphic deck. The ENGINE stage collapses into the bit-perfect seal, a ring
  that lights orange with a checkmark when the signal is untouched, and shows a
  warning glyph plus a label (RESAMPLED / EQ / VOLUME) for any deviation.
- Connector between SOURCE and OUTPUT is an engraved channel carved into the
  recessed panel, mask-faded at both ends.
- FORMAT badge in `DeckView.tsx` reflects the same logic: BIT-PERFECT when the
  bypass is active; PROCESSED otherwise.

#### Mini player
- `MiniWindow.tsx`: a compact always-on-top window that polls Rust state directly
  (`engine_status` / `engine_now_playing`) at 300 ms. Avoids the JS-timer-throttle
  macOS applies to hidden windows by bypassing the main-window event bridge.
- Play/pause and seek control Rust directly from the mini window; next/prev/expand
  are forwarded to the main window.
- Opened and closed via a TopBar button (`toggleCompact`).

#### Library and queue
- Queue panel (`QueuePanel.tsx`): drag-to-reorder rows, Clear button, Remove
  per-row.
- Play-Next and Add-to-Queue actions on the album detail view; backed by
  `addToQueue` / `playNext` in `usePlayerStore`.
- Library sort: Albums sortable by Artist, Title, or Year (`useUiStore.librarySort`).

#### Keyboard shortcuts
- `App.tsx` global key handler: Space/K play-pause · ← / → seek ±5 s · J / L
  seek ±10 s · ↑ / ↓ volume · N / B next / prev · Shift+← / → prev / next · M mute.
- Shortcuts are suppressed when focus is inside the search input.

#### UI and design system
- Neumorphic Braun-inspired design system in `src/player/neu.css`: dual soft
  shadows, `--out*` / `--in*` / `--bevel` tokens, `--ink*` text scale, accent
  orange `#ef6a1e`.
- Light theme (Porcelain) and dark theme (Graphite) via `[data-theme="dark"]`.
- macOS overlay titlebar (`titleBarStyle: "Overlay"`) with custom traffic-light
  header; `setDecorations` is never toggled at runtime (destroys the overlay).
- Window `minHeight` raised from 640 to 700 px to accommodate the signal-path row;
  the spectrum panel shrinks first (min 80 px) and the deck scrolls as a safety net.
- Mini-player button: four-corners SVG icon. Theme toggle: stroked crescent moon
  matching the sun glyph weight.
- IPC throttling on seek and volume drags (~20 invokes/sec) to prevent
  WKWebView bridge saturation.

#### Metadata and cover art
- `src-tauri/src/metadata.rs`: lofty-based tag reader (title, artist, album, year,
  track number). Embedded cover art extracted and served via a `stream://` custom
  protocol proxy; sidecar art (`cover.jpg` / `folder.jpg`) used as fallback.

#### Source support
- Local file playback (all formats symphonia decodes: FLAC, ALAC, MP3, AAC, WAV,
  AIFF, OGG, Opus).
- Navidrome / Subsonic streaming: album browse, track list, cover art proxy, server
  URL playback through the native engine.

### Changed
- Web Audio API removed entirely; the Rust engine is the sole audio path.

### Fixed
- ReplayGain (and any future per-track metadata) was dropped on the local-library path: the
  local scanner (`useLocal.ts`) had its own `ScannedTrack`/`toTrack` that didn't copy the new
  RG fields, so `engine_set_replaygain` always received no gain. Both track builders
  (`loader.ts` and `useLocal.ts`) now carry the ReplayGain fields through. (Caught by ear.)

[Unreleased]: https://github.com/reactivepixels/eko/compare/v0.5.5...HEAD
[0.5.5]: https://github.com/reactivepixels/eko/compare/v0.5.4...v0.5.5
[0.5.4]: https://github.com/reactivepixels/eko/compare/v0.5.3...v0.5.4
[0.5.3]: https://github.com/reactivepixels/eko/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/reactivepixels/eko/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/reactivepixels/eko/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/reactivepixels/eko/compare/v0.4.38...v0.5.0
[0.4.0]: https://github.com/reactivepixels/eko/compare/v0.3.3...v0.4.0
