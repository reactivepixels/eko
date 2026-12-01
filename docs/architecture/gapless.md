# Gapless playback

## The tension
EKO's identity is bit-perfect: output at the file's own sample rate, with untouched
samples. Gapless playback needs one continuous output stream across tracks, but a stream
runs at one device rate. So:

- Tracks that share a sample rate (a normal album, all 44.1/16 or all 96/24) play through
  one stream, gaplessly and bit-perfectly.
- When the rate changes between tracks, the stream is torn down and rebuilt at the new
  rate. That leaves a short gap, and the samples stay bit-perfect. EKO does not resample
  the next track to hide the seam.

This is how Roon behaves too. A rate change in the middle of an album is rare, so the gap
is rare.

## How it works
The decode loop resamples every chunk to the session's output rate and appends it to the
shared sample buffer. The output callback only reads that buffer, so joining a track is
just more appending.

1. When the decoder reaches the end of the current track, it asks the engine-owned queue
   what comes next (`Continuer::next_after` in `engine.rs`). The queue lives in
   `src-tauri/crates/eko-core/src/player/`, not in the webview, so this works with the
   window hidden.
2. If there is a next item, the engine opens it. Local files, offline-cache files and
   server URLs are all handled here, so a stream starts downloading before the seam.
3. If the next track has the same native sample rate as the current one, its decoder takes
   over the same loop and its samples are appended after a recorded boundary. The seam is
   a pure join, and it stays bit-perfect when the output rate equals the file rate.
4. If the rate differs, the engine keeps the opened track, ends the session with a
   rate-change reason, and the player starts a fresh stream at the new rate with the track
   it already opened. A server stream is not downloaded twice.
5. The playhead crossing a boundary advances the queue and announces the new track once.
   Playback is not restarted.

The comparison uses the file's native rate, not the device rate. On a device locked to
another rate (a 44.1 kHz album on a 48 kHz Bluetooth output) every track resamples
identically, so the join still works.

## Edge cases
- The scrub bar and duration describe the current track. The engine keeps a start offset
  for each track in the buffer and reports position relative to the current one.
- Seeking stays inside the current track.
- A next item that cannot be opened ends the session with an open-failed reason, and the
  player decides what to do with it, instead of stalling the stream.
