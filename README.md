<div align="center">

# EKO

**The beautiful native Mac client for Navidrome & self-hosted music.**

Bit-perfect Rust audio engine · neumorphic Braun-inspired UI · Navidrome/Subsonic + local files.

[![Latest release](https://img.shields.io/github/v/release/reactivepixels/eko?color=ef6a1e)](https://github.com/reactivepixels/eko/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/reactivepixels/eko/total?color=2c2b27)](https://github.com/reactivepixels/eko/releases)
[![CI](https://github.com/reactivepixels/eko/actions/workflows/ci.yml/badge.svg)](https://github.com/reactivepixels/eko/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-ef6a1e.svg)](./LICENSE)
[![Platform: macOS](https://img.shields.io/badge/platform-macOS-2c2b27.svg)](#requirements)
[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24c8db.svg)](https://tauri.app)

<img src="./screenshots/eko-demo.gif" alt="EKO demo: browsing a library, Now Playing with the bit-perfect signal-path seal, EQ presets, and the light/dark Porcelain skin" width="820" />

</div>

---

## Why EKO

Most desktop players quietly resample your music through the OS mixer before it reaches
your DAC. EKO doesn't. It decodes natively and plays each track **at its own sample rate**,
copying the decoded samples to the output **untouched**, the same thing Roon and Audirvana
do, in a small, fast, beautiful app you own.

> Bit-perfect, stated honestly. The untouched-samples path is taken only when volume is
> at unity, the EQ is flat, and the output device's rate matches the file's. Change any of
> those and EKO tells you: the signal-path seal reads `BIT-PERFECT`, or downgrades to
> `RESAMPLED`, `EQ` or `VOLUME`. You can check the claim in the UI at any time.

On macOS, EKO sets the output device's nominal sample rate to match the file (via the
CoreAudio HAL) so a 44.1 kHz track plays at 44.1 and a 96 kHz track plays at 96, with no silent
system resample. Watch **Audio MIDI Setup** follow the music.

## Download

[Download the latest macOS build](https://github.com/reactivepixels/eko/releases/latest). It is a universal `.dmg` (Apple Silicon and Intel). No build step needed.

Or install with [Homebrew](https://brew.sh):

```sh
brew tap reactivepixels/eko
brew install --cask eko
```

EKO is signed and notarized by Apple, so it opens with a normal double-click, with no Gatekeeper prompts or workarounds needed.

> Prefer to build it yourself? See [Requirements](#requirements) and [Build from source](#build-from-source) below, but the download above is the easiest way in.

## Features

- **Native bit-perfect engine**: `symphonia` decode → `cpal` output at the file's own sample
  rate, with a true bit-perfect bypass when nothing is touching the samples. Supports FLAC,
  ALAC, MP3, AAC, WAV, AIFF, OGG, and Opus.
- **CoreAudio device-rate matching**: EKO owns the output device's nominal rate while playing,
  the way the high-end players do. No OS mixer resample.
- **Honest signal path**: a Roon-style `SOURCE → OUTPUT` chain with a dedicated bit-perfect
  seal that reflects the *actual* state, never an assumption.
- **Real 10-band graphic EQ**: RBJ peaking biquads in the engine (fully bypassed when flat).
- **Parametric EQ with AutoEQ import**: up to 20 bands with a preamp. Load an AutoEQ
  `ParametricEQ.txt` to match your headphones. Turn it off and the bit-perfect path is back.
- **Spectrum analyser**: a 32-band FFT driven by the engine, rendered as segmented LEDs.
- **GPU visualizer**: full-window WebGL scenes shaped by the music in real time: Galaxy (a
  quarter-million particles simulated on the GPU), Cymatics and Murmuration (menu bar:
  Visualizer).
- **Output device selection**: pick your DAC explicitly.
- **ReplayGain**: track/album volume normalisation read from tags and applied as engine gain
  (off = bit-perfect preserved).
- **Gapless playback**: seamless same-rate album playback with no gap between tracks.
- **Local library & servers**: browse and sort a local library, plus Navidrome / OpenSubsonic
  streaming (multi-server), all through the one engine.
- **Offline playback**: keep Navidrome tracks on your Mac and play them with no connection.
- **Smart playlists & instant mix (Navidrome)**: rule-based playlists that stay up to date, and
  a one-click mix built from any track or album.
- **Queue management**: reorder the queue, play-next / add-to-queue.
- **Lyrics, scrobbling & sleep timer**: synced/plain lyrics, Last.fm-style scrobbling, and a
  sleep timer (Controls menu).
- **macOS media keys & Now Playing**: F7/F8/F9 and the Control-Center now-playing card drive EKO.
- **Auto-updater**: checks GitHub Releases and offers a one-click background update.
- **Mini player**: a compact always-on-top window that reads engine state directly.
- **Keyboard-first**: space/⏯, seek, volume, next/prev, mute, all from the keyboard.
- **Skins**: the neumorphic Porcelain skin (light "Porcelain" + dark "Graphite"),
  plus Studio and Aether (menu bar: Skins), with a user-selectable accent.

## Screenshots

<p align="center">
  <img src="./screenshots/eko-light.webp" alt="EKO Now Playing, light (Porcelain): Jeff Buckley, Grace, FLAC 44.1k 16-bit, bit-perfect, with the signal-path seal, spectrum and 10-band EQ" width="840" />
  <br><sub><em>Now Playing, light (Porcelain)</em></sub>
</p>

<p align="center">
  <img src="./screenshots/eko-dark.webp" alt="EKO Now Playing, dark (Graphite): MF DOOM, MM..FOOD, FLAC 96k 24-bit, bit-perfect" width="840" />
  <br><sub><em>Now Playing, dark (Graphite)</em></sub>
</p>

<p align="center">
  <img src="./screenshots/eko-mini.webp" alt="EKO mini player, a compact always-on-top window showing Jeff Buckley, Lilac Wine, with transport controls" width="560" />
  <br><sub><em>Mini player, always-on-top, reads engine state directly</em></sub>
</p>

The site and docs are live at **[reactivepixels.com/eko](https://reactivepixels.com/eko)**:
[landing](https://reactivepixels.com/eko) · [docs](https://reactivepixels.com/eko/docs.html).

## Requirements

- macOS (Apple Silicon or Intel). EKO is macOS-only for v1: the bit-perfect device-rate
  matching uses the CoreAudio HAL, which has no cross-platform equivalent. The prebuilt DMG is
  universal: a single signed and notarized download runs natively on both Apple Silicon and
  Intel Macs.
- A DAC or audio interface to hear the difference (though it's a better path on any output).

## Build from source

**Prerequisites**

- [Rust](https://rustup.rs) (stable) and [Node.js](https://nodejs.org) 22+ (an `.nvmrc` pins it, `nvm use`).
- Xcode command-line tools (`xcode-select --install`).

**Steps**

```bash
git clone https://github.com/reactivepixels/eko.git
cd eko
npm install
npm run tauri dev      # run in development
# or
npm run tauri build    # produce a release .app / .dmg in src-tauri/target/release/bundle
```

**Handy scripts**

```bash
npm run typecheck      # tsc --noEmit
npm run lint           # eslint
npm run format:check   # prettier --check
npm test               # vitest

# Rust checks
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

## How it works

EKO is **Tauri 2**: a Rust core with a React + TypeScript webview. The defining decision is
that **all audio lives in Rust, in one engine**: local files and Navidrome streams both decode
in `symphonia` and play through `cpal` at the file's native rate. The frontend is purely UI +
state (Zustand); it never touches samples. The Rust side is a workspace: `eko-core` (engine, EQ, offline
cache), `eko-net` (OpenSubsonic client), `eko-tauri` (the app shell and menus) and `eko-cli`
(a terminal client).

Read the full **[architecture deep-dive](./docs/architecture/overview.md)** and the
**[decision records](./docs/architecture/adr/)** for the *why* behind the one-engine design,
CoreAudio rate-switching, and more.

```
┌── React + TS UI (Zustand state, Tauri invoke/events) ──┐
│  transport · signal path · EQ · spectrum · library     │
└─────────────────────────▲──────────────────────────────┘
                          │  commands / status
┌─────────────────────────┴──────────────────────────────┐
│  Rust engine (src-tauri)                               │
│  symphonia decode → cpal @ native rate → CoreAudio     │
│  nominal-rate match → DAC   (bit-perfect bypass)       │
└────────────────────────────────────────────────────────┘
```

## Tech stack

Tauri 2 · Rust (`symphonia`, `cpal`, `rustfft`) · React 19 + TypeScript · Vite · Zustand.

## Contributing

Contributions are welcome. Start with **[CONTRIBUTING.md](./CONTRIBUTING.md)**. It gets you
building in a few minutes and explains where things live. Please also read the
[Code of Conduct](./CODE_OF_CONDUCT.md). Audio-path and startup changes need real-ear
verification. The PR template walks you through it.

## Roadmap & status

EKO is pre-1.0 and actively developed. The bit-perfect engine, gapless playback, ReplayGain,
the graphic and parametric EQ, Navidrome streaming, offline playback, smart playlists, lyrics
and scrobbling all ship today. Releases are signed and notarized. Next up is more polish and
more skins.

## License

[MIT](./LICENSE). Use the code freely.

The **EKO** name and logo are unregistered trademarks of Reactive Pixels. The MIT license covers
the code, not the brand: forks and derivative works must use a different name and mark. See the
[NOTICE](./NOTICE) file (referenced from [LICENSE](./LICENSE)) for the full brand notice.
</content>
