# EKO: Architecture Overview

EKO is a macOS music player built for audio fidelity first. The central
architectural premise is simple: **one native Rust audio engine handles
everything**: local files and server streams, decode and output, DSP and
bypass. The React/TypeScript UI is purely a control surface that reads
state from that engine. Nothing audio-related runs in JavaScript.

This document covers the end-to-end signal path, how the bit-perfect bypass
works and how it stays honest, the streaming buffer design, the Rust crate
layout, the frontend/backend split, and the macOS-specific decisions.

---

## 1. The one-engine philosophy

Early in EKO's development the player used the Web Audio API for decoding and
output. Web Audio is convenient but it is incompatible with the goal: the browser
audio pipeline resamples everything to the OS mixer rate, applies its own gain
staging, and gives you no access to device-rate control. Bit-perfect output, the
kind that does not touch the samples between the file and the DAC, is impossible
through Web Audio.

EKO replaced it entirely. Today the engine lives in `src-tauri/crates/eko-core/src/engine.rs` and
is the only audio path. Every source (a local FLAC, a cached offline file,
a Navidrome stream, a Subsonic HTTP URL) is decoded in Rust via `symphonia`, rate-matched to the
device via the CoreAudio HAL, and output via `cpal`. The JavaScript side never
touches a sample.

This means one code path to maintain, one bit-perfect guarantee to uphold, and
one place to look when something sounds wrong.

The engine also owns the queue. Track advance, repeat and shuffle, ReplayGain
selection, scrobble timing and the sleep timer run in the engine's player core
(`src-tauri/crates/eko-core/src/player/`), not in the webview. A hidden window
is throttled by macOS, so anything that depended on it would stall.

---

## 2. Signal path end-to-end

```
┌─────────────────────────────────────────────────────────────────────────┐
│  SOURCE                                                                 │
│  local file  ──► FileSource (std::fs)                                  │
│  server URL  ──► HttpSource (reqwest::blocking, streaming)              │
└──────────────────────────┬──────────────────────────────────────────────┘
                           │ bytes
                           ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  DECODE  (symphonia)                                                     │
│  Probe format → select decoder (FLAC/ALAC/MP3/AAC/WAV/AIFF/OGG Vorbis) │
│  Decode packets → interleaved f32 samples at src_rate / src_channels    │
│  Convert to f32 / interleave / channel-map                              │
│  Append to Mutex<Vec<f32>> shared buffer (growing, random-access)       │
└──────────────────────────┬───────────────────────────────────────────────┘
                           │ shared sample buffer
                           ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  CPAL OUTPUT STREAM  (opened at src_rate / src_channels)                │
│                                                                          │
│  Per-sample in the callback:                                             │
│                                                                          │
│  if EQ flat/off AND volume == 1.0 AND no ReplayGain AND dev_rate        │
│     == src_rate                                                         │
│  └─► BYPASS: copy_from_slice (samples touch nothing)          ◄── ●     │
│                                                                          │
│  else                                                                    │
│  └─► graphic or parametric EQ ──► ReplayGain + square-law volume       │
│                                                                          │
└──────────────────────────┬───────────────────────────────────────────────┘
                           │ PCM at src_rate
                           ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  COREAUDIO HAL  (eko-core/src/coreaudio.rs, macOS-only)                 │
│  kAudioDevicePropertyNominalSampleRate set to src_rate before stream     │
│  opens.  dev_rate read back after set → seal reflects reality.           │
│  EKO owns the device rate while a stream is active.                     │
└──────────────────────────┬───────────────────────────────────────────────┘
                           │ PCM at dev_rate (== src_rate when bit-perfect)
                           ▼
                        DAC / speakers
```

The key insight is the ordering: EKO tells the CoreAudio HAL what rate the
device should run at *before* cpal opens the stream. If the device accepts the
rate, the samples it receives are at the file's native rate and the OS never
resamples them. If the device refuses (e.g. a Bluetooth sink locked to 48 kHz),
`dev_rate` comes back different from `src_rate` and the seal says RESAMPLED. EKO
never silently lies about what's happening.

### Seeking in a server stream (known limitation)

A Navidrome / Subsonic stream is downloaded and decoded **front-to-back into one growing
buffer**. `HttpSource` is forward-only (`is_seekable()` is `false`). So you can only seek
into the part that has already arrived: a forward seek past the downloaded edge is
**clamped to it** (`engine_seek` → `Cmd::Seek` → `.min(track_end)` in `engine.rs`). On a
freshly-started track or a slow/remote link this reads as "can't seek too far ahead" until
more has streamed in. The download runs flat-out (network-bound, no throttle/backpressure),
so on a fast connection the whole track buffers within seconds and you can then seek
anywhere. Local files seek freely because the whole file is on disk.

This is **by design**: it keeps streaming bit-perfect (EKO decodes the original file, never a
server transcode). True instant seek-anywhere would re-request the stream with an HTTP
`Range` at the estimated byte offset and resync the decoder there (still bit-perfect), a
possible future improvement.

---

## 3. The bit-perfect bypass and the honest seal

"Bit-perfect" is a specific claim, not a marketing slogan. EKO defines it as:

> The samples written to the hardware are identical to the samples decoded from
> the source file: no resampling, no gain change, no filtering.

That claim holds only when **all** of these conditions are met simultaneously:

| Condition | Why it matters |
|---|---|
| Software volume == 1.0 (unity) | Any other value applies a per-sample multiply |
| EQ flat or off (graphic bands at 0 dB, or parametric EQ off) | Any active band runs the biquad filter chain |
| No ReplayGain applied | A ReplayGain gain is a per-sample multiply |
| Device rate == file rate | Mismatch means the OS or cpal is resampling |

The bypass is a single `if` in the cpal callback. When the condition is true the
callback calls `copy_from_slice` directly from the shared buffer into the output
buffer, with no DSP, no multiply and no branch on each sample. When false, the full chain
runs.

`EngineStatus` reports `rate` (stream rate), `src_rate` (decoded file rate), and
`dev_rate` (actual device rate read back from CoreAudio). The frontend seal
(`SignalPath.tsx`) reads all three plus the EQ and volume state and renders:

- BIT-PERFECT (orange ring, checkmark): bypass active, all conditions met.
- RESAMPLED: `dev_rate != src_rate`.
- EQ: the graphic or parametric EQ is active.
- VOLUME: software volume not unity.
- REPLAYGAIN: a ReplayGain adjustment is applied.

The seal reflects the engine's actual state on each status poll. It cannot be
forced; it turns on when the physics are right.

---

## 4. Streaming decode into a growing buffer

Server tracks (Navidrome/Subsonic) present a challenge: you cannot seek into a
stream that hasn't been downloaded yet, and you cannot run FFT on samples you
don't have. EKO's solution is the shared `Mutex<Vec<f32>>` buffer.

`HttpSource` uses `reqwest::blocking` in the decode thread. As the network
delivers bytes, symphonia decodes packets and appends the resulting f32 samples to
the shared buffer. Meanwhile the cpal callback reads ahead from wherever playback
is positioned in that buffer. If the callback catches up to the decode frontier
(buffer starvation), it inserts silence and retries, because audio dropouts are
preferable to a crash.

Because the buffer grows monotonically (no circular ring, the whole decoded file
accumulates), seek is a simple index write and FFT has random access. The
trade-off is memory: a 50-minute 96/24 stereo album is roughly 100 MB in f32.
That is acceptable for a desktop audiophile player. Local files take the same
path, which keeps the cpal callback identical regardless of source.

---

## 5. Crates, frontend and backend

The Rust side is a Cargo workspace in `src-tauri/`:

- `eko-core`: the audio engine, graphic and parametric EQ, CoreAudio rate matching,
  tag reading, the engine-owned queue and the offline cache.
- `eko-net`: the OpenSubsonic / Navidrome client.
- `eko-tauri`: the app shell. Tauri builder, native menus, IPC command wrappers, the
  `stream://` proxy and media-key integration.
- `eko-cli`: a terminal client that drives the same engine and client.

Because the engine does not depend on Tauri, the desktop app and the terminal client
share one playback path.

```
┌───────────────────────────────────────────────────────────────────────┐
│  RUST (src-tauri/crates)                                              │
│                                                                       │
│  engine.rs      (eko-core) audio engine, decode / DSP / output       │
│  coreaudio.rs   (eko-core) CoreAudio HAL FFI (rate-set, rate-read)   │
│  metadata.rs    (eko-core) lofty tag reader + cover art              │
│  player/        (eko-core) engine-owned queue and track advance      │
│  offline.rs     (eko-core) offline cache                             │
│  stream.rs      (eko-tauri) stream:// proxy                          │
│  cover_cache.rs (eko-tauri) cover-art cache behind the proxy         │
│  lib.rs, commands/ (eko-tauri) Tauri builder, native menus, IPC      │
└──────────────────────────────────┬────────────────────────────────────┘
                                   │  Tauri invoke / events (IPC)
┌──────────────────────────────────▼────────────────────────────────────┐
│  TYPESCRIPT / REACT (Vite 8, WKWebView)                               │
│                                                                       │
│  src/audio/nativeEngine.ts   thin invoke wrappers + bands poller     │
│  src/store/usePlayerStore.ts Zustand: queue, transport, EQ,          │
│                              volume, outputDevice, engineInfo         │
│  src/store/useUiStore.ts     view / source / theme / sort / layout   │
│  src/player/*.tsx            all UI components                        │
└───────────────────────────────────────────────────────────────────────┘
```

The IPC surface is narrow and deliberate. The frontend invokes named commands
(`player_play`, `player_pause`, `player_seek`, `engine_set_eq`, `engine_set_volume`,
`engine_set_device` and friends) and polls `engine_poll` and `engine_bands` on a timer.
Track advance, the queue and scrobble timing live in the engine's player core, not in
the webview, so playback keeps going when the window is hidden. The shell emits a few
events (`menu-action` for the native menus and `offline-progress` for downloads). If
something looks wrong in the UI, start by checking what `engine_poll` returns.

### IPC throttling

The WKWebView IPC bridge has finite bandwidth. During drag interactions (seek
scrub, volume dial) the frontend generates many events per second. EKO throttles
`invoke` calls to approximately 20 per second during active drags, which is enough for
smooth visual feedback without flooding the bridge. Volume and seek values are
always applied at pointer-up regardless of throttle state.

### Zustand state stores

`usePlayerStore` owns everything that changes during playback: the queue array,
`currentIndex`, transport state (playing/paused/stopped), the software volume
value, the selected output device name, and `engineInfo` (the decoded
`EngineStatus` from the last status poll). Components subscribe to only the
slices they read; unrelated re-renders are not triggered.

`useUiStore` owns view state (deck vs library), active source (local vs
Navidrome), theme, skin, accent and visualizer state, library sort order, queue panel
open/closed, and compact (mini-player) mode.

### Other pieces

- Offline cache: `eko-core/src/offline.rs` downloads the original bytes of a Navidrome
  track into plain `<trackId>.<codec>` files under the app cache directory (`offline/`),
  with an index file beside them. A cached track plays through the same file path as any
  local file, so the realtime path is unchanged.
- Smart playlists and instant mix: `src/smartPlaylists/`.
- Skins: `src/skin/` holds the registry for Porcelain, Studio and Aether.
- GPU visualizer: `src/player/visualizer/`.

---

## 6. macOS-specific decisions

### Overlay titlebar

The main window uses `titleBarStyle: "Overlay"` so the macOS traffic-light
buttons float over the custom header rather than occupying a separate system bar.
`setDecorations` must never be toggled at runtime. Doing so destroys the overlay
and cannot be recovered without a window rebuild. This is a hard constraint in
the codebase.

### Hidden-window timer throttling

macOS throttles JavaScript timers in hidden or minimised windows. The mini player
window is separate (always-on-top) and its JavaScript timers would stall if it
relied on the main window forwarding events. EKO sidesteps this by having the
mini player call `engine_status` and `engine_now_playing` directly from its own
Tauri context. The Rust engine is the single source of truth; both windows read
it independently. No main→mini event bridge exists; don't reintroduce one.

### CoreAudio ownership

EKO sets the device's nominal sample rate when it opens a stream and does not
restore it when the stream closes. This mirrors Roon's and Audirvana's behaviour:
the player owns the device rate while it is active. Other applications that open
the same device after EKO will inherit whatever rate EKO left it at. This is a
deliberate trade-off: restoring the rate on close would require detecting all
playback-end conditions, including abnormal termination.

---

## 7. Known limits and honest caveats

**macOS only (v1).** CoreAudio HAL rate-setting has no equivalent on iOS
(`AVAudioSession` controls the session rate, not the hardware), so the bit-perfect
bypass cannot be offered on iOS in the same form. The iOS port is parked until
the macOS app has traction.

**Mutex in the callback.** The cpal output callback acquires a `Mutex` to read
from the shared sample buffer. In real-time audio this is technically incorrect:
a lock in the audio thread can cause a priority inversion that produces a dropout.
In practice, contention is very low (the decode thread appends quickly and
releases; the callback holds for a bounded read), and no dropouts have been
observed. A lock-free ring buffer would be the correct fix if this becomes a
problem.

**No MQA or DSD.** symphonia does not decode either format.

**No exclusive (hog) mode.** cpal does not expose CoreAudio exclusive mode
cleanly. EKO sets the device rate via the HAL, which covers the main goal
(no OS resample), but other applications can still open the same device
concurrently.
