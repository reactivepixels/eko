/**
 * The smart-playlist `SubSong` → `Track` boundary: `subSongToTrack` in `useSmartPlaylistStore.ts`,
 * which serves smart playlists and Instant Mix.
 *
 * Same contract as the library twin (`src/subsonic/toTrack.test.ts`), asserted from the single
 * shared definition in `src/subsonic/toTrackContract.ts` so the two cannot drift — plus the
 * field-for-field agreement check, which needs both twins in scope and therefore can only live
 * on this side.
 *
 * It sits next to the store it tests; the library twin's test sits next to `useSubsonic.ts`.
 *
 * Pure — no Tauri, no store.
 */

import { describe, it, expect } from "vitest";
import { toTrack } from "../subsonic/useSubsonic";
import { subSongToTrack } from "./useSmartPlaylistStore";
import { describeNormaliserContract, agreementCases } from "../subsonic/toTrackContract";

describeNormaliserContract("subSongToTrack (smart playlists, Instant Mix)", subSongToTrack);

/**
 * The twins are byte-identical in behaviour today. This is the guard that says so directly,
 * rather than leaving it to be inferred from two passing copies of the same contract: if one
 * twin gains a field, a default or an operator the other lacks, this fails regardless of
 * whether anyone thought to add a case for it.
 */
describe("the two normalisers agree, field for field", () => {
  it.each(agreementCases)("produces an identical Track for a %s song", (_label, song) => {
    expect(subSongToTrack(song)).toEqual(toTrack(song));
    // `toEqual` ignores keys whose value is `undefined`; compare the key sets too so a
    // field present-but-undefined in one twin and absent in the other still shows up.
    expect(Object.keys(subSongToTrack(song)).sort()).toEqual(Object.keys(toTrack(song)).sort());
  });
});
