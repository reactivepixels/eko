# ReplayGain

ReplayGain evens out loudness between tracks and albums. It is off by default. Off keeps
the bit-perfect path, because any gain other than unity touches the samples.

## Modes
Choose Off, Track or Album in the signal-path panel.

- Off: no gain is applied.
- Track: the track's `REPLAYGAIN_TRACK_GAIN` is used.
- Album: the album gain is used, and a track with no album gain falls back to its track
  gain.
- A track with no ReplayGain tags gets no gain, so it stays bit-perfect.

## Where the tags come from
Local files: `metadata.rs` in `eko-core` reads `REPLAYGAIN_TRACK_GAIN`,
`REPLAYGAIN_ALBUM_GAIN` (dB) and the matching peak tags (linear). The parser accepts
`"-6.34 dB"`, `"+3 dB"` and `"-6.34"`, in any case.

Navidrome: the OpenSubsonic `replayGain` object on a song (`trackGain`, `albumGain`,
`trackPeak`, `albumPeak`) fills the same fields, so server tracks normalise too, on servers
that send it.

## How the gain is chosen
The decision is made in Rust, in `signal_path.rs` (`replaygain_decision`), when a track
starts and whenever you change the mode.

1. Pick the gain and peak for the mode.
2. Limit the gain so the peak cannot clip. With peak `p`, the largest safe gain is
   `-20 * log10(p)` dB, and the chosen gain is the smaller of the two. With no peak tag,
   the tagged gain is used as is.
3. The engine turns the result into a linear multiplier (`10^(dB/20)`, clamped to 0 to 4)
   and applies it in the output callback together with the volume.

## The seal
The bypass in the output callback is taken only when the EQ is flat, the volume is at
unity and the ReplayGain multiplier is exactly 1.0. A correction smaller than 0.01 dB is
treated as none for the seal. When ReplayGain is active the seal reads REPLAYGAIN and the
signal path shows the mode and the applied dB, for example `Album · -6.5 dB`.
