<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/eko-wordmark-dark.svg" />
    <img src="./docs/assets/eko-wordmark-light.svg" height="56" alt="EKO" />
  </picture>
</h1>

### A beautiful, bit-perfect Mac player for Navidrome and your own music.

Free and open source. Every feature included.

<a href="https://github.com/reactivepixels/eko/releases/latest"><img src="https://img.shields.io/badge/Download_for_macOS-1d1d1f?style=for-the-badge&logo=apple&logoColor=white" alt="Download EKO for macOS" height="42" /></a>

`brew install --cask reactivepixels/eko/eko`

[Website](https://www.reactivepixels.com/eko) · [Docs](https://www.reactivepixels.com/eko/docs) · [Changelog](./CHANGELOG.md)

[![Latest release](https://img.shields.io/github/v/release/reactivepixels/eko?color=ef6a1e&label=release)](https://github.com/reactivepixels/eko/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/reactivepixels/eko/total?color=2c2b27)](https://github.com/reactivepixels/eko/releases)
[![CI](https://github.com/reactivepixels/eko/actions/workflows/ci.yml/badge.svg)](https://github.com/reactivepixels/eko/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2c2b27.svg)](./LICENSE)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./screenshots/eko-dark.webp" />
  <img src="./screenshots/eko-light.webp" width="900" alt="EKO's Now Playing screen: album art, the format, the signal path from source to output with a bit-perfect seal, a live spectrum and a 10-band EQ" />
</picture>

</div>

<br />

<table>
<tr>
<td width="50%" valign="top">

### Hear the file, not the mixer

macOS plays everything at the output device's current rate and resamples whatever doesn't match.
EKO switches your DAC to each track's own sample rate and hands it the samples untouched.

</td>
<td width="50%" valign="top">

### See the signal path

The seal shows `BIT-PERFECT` while the samples reach your DAC unchanged. Touch the volume, the EQ
or the rate and it shows what changed.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Built for the Mac

A Rust audio engine, no Electron. Media keys, Control Center, a mini player and a
universal build signed and notarized by Apple.

</td>
<td width="50%" valign="top">

### Yours, all of it

MIT licensed. No tiers, no sign-up, no tracking. Every feature ships to everyone.

</td>
</tr>
</table>

## What's inside

<table>
<tr>
<th width="33%">Sound</th>
<th width="33%">Library</th>
<th width="33%">Look and feel</th>
</tr>
<tr>
<td valign="top">

- Bit-perfect playback
- Device rate matched per track
- Gapless and ReplayGain
- 10-band graphic EQ
- Parametric EQ with AutoEQ import
- FLAC, ALAC, WAV, AIFF, MP3, AAC, Ogg Vorbis

</td>
<td valign="top">

- Navidrome and OpenSubsonic
- Multiple servers
- Local folders too
- Offline playback
- Smart playlists and instant mix
- Synced lyrics and scrobbling

</td>
<td valign="top">

- Porcelain, Studio and Aether skins, light or dark
- Pick your own accent colour
- GPU visualizers: Galaxy, Cymatics, Murmuration
- Mini player, always on top
- Keyboard-first, with media keys
- One-click updates

</td>
</tr>
</table>

<table>
<tr>
<td width="50%" align="center">
  <img src="./screenshots/eko-galaxy.webp" alt="The Galaxy visualizer filling the window: a cloud of glowing coloured particles shaped by the music" />
  <br /><sub>Galaxy visualizer</sub>
</td>
<td width="50%" align="center">
  <img src="./screenshots/eko-parametric-eq.webp" alt="The parametric EQ in the Studio skin with an AutoEQ headphone profile loaded: a response curve and six filter bands" />
  <br /><sub>Parametric EQ with an AutoEQ profile</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
  <img src="./screenshots/eko-library.webp" alt="The album library in the Porcelain skin: a grid of album covers with the sidebar on the left" />
  <br /><sub>Library, Porcelain skin</sub>
</td>
<td width="50%" align="center">
  <img src="./screenshots/eko-mini.webp" alt="EKO's mini player: album art, track title, a progress bar and transport buttons" />
  <br /><sub>Mini player</sub>
</td>
</tr>
</table>

## Install

**[Download the latest release](https://github.com/reactivepixels/eko/releases/latest)**, open the
`.dmg` and drag EKO to Applications. One universal build runs natively on Apple Silicon and Intel,
on macOS 10.13 or later.

Or with Homebrew:

```sh
brew install --cask reactivepixels/eko/eko
```

EKO checks for new versions by itself and installs them with one click.

## Build from source

You need Rust (stable), Node 22 (`nvm use` picks it up) and the Xcode command-line tools.

```sh
git clone https://github.com/reactivepixels/eko.git
cd eko
npm install
npm run tauri dev
```

[CONTRIBUTING.md](./CONTRIBUTING.md) covers the project layout, the checks CI runs, and how to
make a release build.

## How it works

EKO is a Tauri 2 app. All audio lives in one Rust engine: local files and Navidrome streams both
decode in `symphonia` and play through `cpal` at the file's own rate, with CoreAudio switching the
device to match. The React + TypeScript interface never touches a sample.

The [architecture overview](./docs/architecture/overview.md) and the
[decision records](./docs/architecture/adr/) explain why it's built this way.

## Contributing

Bug reports, ideas and pull requests are all welcome. Start with
[CONTRIBUTING.md](./CONTRIBUTING.md) and the [Code of Conduct](./CODE_OF_CONDUCT.md). Changes to
the audio path get checked by ear before they merge. Report security issues privately through
[SECURITY.md](./SECURITY.md).

## License

[MIT](./LICENSE). The EKO name and logo aren't covered by the licence, so forks need a name of
their own. See [NOTICE](./NOTICE).
