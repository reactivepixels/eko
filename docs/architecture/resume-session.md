# Resume last session

On launch EKO restores the track, queue and position you were on, paused. Press play and
you carry on from there. It never starts playing by itself.

## What is saved
`saveState` in `src/store/persist.ts` writes a `lastSession` entry to localStorage along
with the other settings:

```ts
lastSession?: { tracks: Track[]; index: number; positionSec: number } | null;
```

It is written through the debounced autosave, so playback ticks do not cause a write per
tick. State is also flushed when the window closes.

Only a local queue is saved. A Navidrome track's stream URL depends on a live login, so
when the current track comes from a server, no session is saved and the next launch starts
empty.

## Restore
`restoreState` in the same file runs at startup, inside a `try/catch`.

1. If there is no `lastSession`, nothing changes.
2. Every saved track must have a non-empty path and a finite duration. Otherwise the whole
   session is ignored.
3. The queue, current index and position go into the player store. The index is clamped to
   the queue.
4. The deck shows the track paused at the saved position. A position of one second or less
   is treated as the start of the track.
5. `pendingResumeSec` holds the position. When the player is set up it hands the queue and
   the resume position to the engine (`player.restore`), and the first press of play starts
   from there. Starting playback clears the pending value.

## Edge cases
- A corrupt saved blob falls back to a fresh session without an error.
- A saved session always restores as paused.
