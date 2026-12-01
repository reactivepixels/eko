/**
 * The library `SubSong` → `Track` boundary: `toTrack` in `useSubsonic.ts`, which serves the
 * library, search and playlists.
 *
 * The assertions themselves live in `./toTrackContract.ts` — see that file for what is being
 * pinned and why (one operator: `||` and not `??`, or seven downstream placeholders render
 * blank). They are shared because there is a second implementation of the same contract,
 * `subSongToTrack` in `smartPlaylists/useSmartPlaylistStore.ts`, and the two must not drift.
 *
 * Pure — no Tauri, no store, in keeping with the other suites here.
 */

import { toTrack } from "./useSubsonic";
import { describeNormaliserContract } from "./toTrackContract";

describeNormaliserContract("toTrack (library, search, playlists)", toTrack);
