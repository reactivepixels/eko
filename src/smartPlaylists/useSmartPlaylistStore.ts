/**
 * Smart playlist store — persists definitions to localStorage, evaluates them
 * on demand against the Subsonic server, and provides Instant Mix.
 *
 * Persistence: localStorage key "eko.smartplaylists.v1" (JSON array of SmartPlaylistDef).
 * No Rust / Tauri config commands needed — fully frontend.
 */

import { create } from "zustand";
import {
  getRandomSongs,
  getStarred2,
  getAlbumList2,
  getAlbum,
  getSimilarSongs2,
  getArtistInfo2,
  mimeForSong,
  type SubSong,
} from "../subsonic/nativeSubsonic";
import { usePlayerStore } from "../store/usePlayerStore";
import {
  applyClientFilters,
  sortSongs,
  deserializeDefs,
  newSmartPlaylistDef,
  type SmartPlaylistDef,
  type SmartRule,
  type ExtendedSong,
} from "./smartPlaylist";
import type { Track } from "../types";

// ---- Helpers ----------------------------------------------------------------

const STORAGE_KEY = "eko.smartplaylists.v1";

function loadDefs(): SmartPlaylistDef[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? deserializeDefs(raw) : [];
  } catch {
    return [];
  }
}

function saveDefs(defs: SmartPlaylistDef[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(defs));
  } catch {
    /* ignore quota errors */
  }
}

/**
 * `SubSong` (wire) → `Track` (app), for smart-playlist and Instant Mix results.
 *
 * Twin of `toTrack` in `src/subsonic/useSubsonic.ts`, pinned by the shared contract test
 * (`toTrack.test.ts`). The twin is kept on purpose and the contract test stops the two
 * drifting; they could be merged later. Keep the two in step: any change to one belongs in
 * the other.
 *
 * **Exported solely so `src/subsonic/toTrack.test.ts` can reach it.** That suite's stated
 * purpose is to pin the `||`-versus-`??` normalisation in *both* twins; while this was
 * private it could only reach one of them, so half the surface it claims to guard was
 * unguarded. Do not import it elsewhere: merging the twins is deliberately deferred,
 * and a second production consumer would make a later merge harder.
 */
export function subSongToTrack(s: SubSong): Track {
  return {
    id: s.id,
    subsonicId: s.id,
    path: "",
    // Carried through, not rebuilt: URL signing needs the server password, which lives in
    // Rust now, so these pre-signed fields are the only handles the frontend gets on this
    // track's audio and art. Dropping `coverUrl` silently kills album art everywhere
    // (`coverAt(undefined, …)` returns null); dropping `downloadUrl` kills offline caching.
    streamSrcUrl: s.streamSrcUrl,
    downloadUrl: s.downloadUrl,
    coverUrl: s.coverUrl,
    server: s.server,
    // `||`, NOT `??` — `eko-net` returns `""` for an untagged field where the old
    // TypeScript client left it `undefined`, and `"" ?? null` is `""`, which would flow
    // past every downstream `?? "Unknown"` fallback and render blank (macOS lock screen
    // included). See the long-form note at `useSubsonic.ts`'s `toTrack`.
    title: s.title || null,
    artist: s.artist || null,
    album: s.album || null,
    duration: s.duration ?? 0,
    bitrate: s.bitRate ?? null,
    sampleRate: s.samplingRate ?? null,
    channels: s.channelCount ?? 2,
    mime: mimeForSong(s),
    coverArt: s.coverArt,
    rgTrackGain: s.replayGain?.trackGain ?? null,
    rgAlbumGain: s.replayGain?.albumGain ?? null,
    rgTrackPeak: s.replayGain?.trackPeak ?? null,
    rgAlbumPeak: s.replayGain?.albumPeak ?? null,
  };
}

/**
 * Fetch songs for a single server-side rule. Returns raw SubSong[] (extended
 * shape from server may carry extra fields like userRating / playCount).
 */
async function fetchRuleSet(rule: SmartRule, limit: number): Promise<SubSong[]> {
  switch (rule.field) {
    case "starred": {
      const { song } = await getStarred2();
      return song ?? [];
    }
    case "recentlyAdded": {
      const albums = await getAlbumList2("newest", Math.min(50, Math.ceil(limit / 5)));
      const songLists = await Promise.all(albums.map((a) => getAlbum(a.id).then((r) => r.songs)));
      return songLists.flat();
    }
    case "frequent": {
      const albums = await getAlbumList2("frequent", Math.min(50, Math.ceil(limit / 5)));
      const songLists = await Promise.all(albums.map((a) => getAlbum(a.id).then((r) => r.songs)));
      return songLists.flat();
    }
    case "genre": {
      const genre = String(rule.value ?? "");
      return getRandomSongs(limit * 2, genre || undefined);
    }
    case "random":
    default: {
      const size = typeof rule.value === "number" ? rule.value : limit * 2;
      return getRandomSongs(Math.min(size, 500));
    }
  }
}

/**
 * Evaluate a smart playlist definition against the server and return
 * the resulting Track list (ready for the player queue).
 */
export async function evaluateSmartPlaylist(def: SmartPlaylistDef): Promise<Track[]> {
  const serverRules = def.rules.filter(
    (r) =>
      r.field === "starred" ||
      r.field === "recentlyAdded" ||
      r.field === "frequent" ||
      r.field === "genre" ||
      r.field === "random",
  );

  // If no server-side rules, fall back to a random pool for client filtering.
  const effectiveServerRules =
    serverRules.length > 0 ? serverRules : [{ field: "random" as const }];

  let songs: SubSong[];

  if (effectiveServerRules.length === 1) {
    songs = await fetchRuleSet(effectiveServerRules[0], def.limit);
  } else if (def.combiner === "AND") {
    // AND: intersect by song id — keep only songs present in ALL server rule sets.
    const sets = await Promise.all(effectiveServerRules.map((r) => fetchRuleSet(r, def.limit)));
    const idSets = sets.map((s) => new Set(s.map((x) => x.id)));
    const first = sets[0] ?? [];
    songs = first.filter((s) => idSets.every((set) => set.has(s.id)));
  } else {
    // OR: union — deduplicate by id.
    const sets = await Promise.all(effectiveServerRules.map((r) => fetchRuleSet(r, def.limit)));
    const seen = new Set<string>();
    songs = [];
    for (const set of sets) {
      for (const s of set) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          songs.push(s);
        }
      }
    }
  }

  // Apply client-side predicates.
  const filtered = applyClientFilters(
    songs as unknown as ExtendedSong[],
    def,
  ) as unknown as SubSong[];

  // Sort + limit.
  const sorted = sortSongs(filtered as unknown as ExtendedSong[], def.sort) as unknown as SubSong[];
  const limited = sorted.slice(0, def.limit);

  return limited.map(subSongToTrack);
}

// ---- Instant Mix ------------------------------------------------------------

/**
 * Build an Instant Mix from a seed track.
 * Strategy:
 *   1. getSimilarSongs2(trackId, 50) — server-side similarity (Last.fm/MusicBrainz).
 *   2. If result is < 10 tracks, supplement with same-genre random songs.
 *   3. Deduplicate and shuffle.
 * Returns 25–50 tracks.
 */
export async function buildInstantMix(
  trackId: string,
  genre?: string,
  targetCount = 50,
): Promise<Track[]> {
  const similar = await getSimilarSongs2(trackId, targetCount);
  const seen = new Set(similar.map((s) => s.id));
  seen.add(trackId); // don't include the seed itself

  const pool = similar.filter((s) => s.id !== trackId);

  // Supplement with genre-random songs if we don't have enough.
  if (pool.length < Math.max(10, targetCount / 2)) {
    const extra = await getRandomSongs(targetCount * 2, genre || undefined);
    for (const s of extra) {
      if (!seen.has(s.id)) {
        seen.add(s.id);
        pool.push(s);
      }
    }
  }

  // Shuffle + limit.
  const shuffled = sortSongs(pool as unknown as ExtendedSong[], "random") as unknown as SubSong[];
  return shuffled.slice(0, targetCount).map(subSongToTrack);
}

/**
 * Build an Instant Mix from an artist (by artist id).
 * Strategy:
 *   1. getArtistInfo2(artistId) → similar artists.
 *   2. getRandomSongs scoped to genre (if seed album has one) or plain random.
 *   3. Deduplicate + shuffle.
 */
export async function buildArtistMix(
  artistId: string,
  genre?: string,
  targetCount = 50,
): Promise<Track[]> {
  const info = await getArtistInfo2(artistId);
  const similarArtists = info.similarArtist ?? [];

  // Fetch albums for up to 5 similar artists.
  const pool: SubSong[] = [];
  const seen = new Set<string>();

  const toFetch = similarArtists.slice(0, 5);
  for (const a of toFetch) {
    try {
      const albums = await getAlbumList2("alphabeticalByArtist", 10, 0, {});
      const artistAlbums = albums.filter((al) => al.artistId === a.id);
      for (const al of artistAlbums.slice(0, 3)) {
        const { songs } = await getAlbum(al.id);
        for (const s of songs) {
          if (!seen.has(s.id)) {
            seen.add(s.id);
            pool.push(s);
          }
        }
      }
    } catch {
      // skip artists that 404
    }
  }

  // Supplement with genre-random if needed.
  if (pool.length < Math.max(10, targetCount / 2)) {
    const extra = await getRandomSongs(targetCount * 2, genre || undefined);
    for (const s of extra) {
      if (!seen.has(s.id)) {
        seen.add(s.id);
        pool.push(s);
      }
    }
  }

  const shuffled = sortSongs(pool as unknown as ExtendedSong[], "random") as unknown as SubSong[];
  return shuffled.slice(0, targetCount).map(subSongToTrack);
}

// ---- Store ------------------------------------------------------------------

interface SmartPlaylistState {
  defs: SmartPlaylistDef[];
  /** The def currently open in the builder (null = list view). */
  editing: SmartPlaylistDef | null;
  /** Loading/error state per playlist id during evaluation. */
  loading: Record<string, boolean>;
  error: Record<string, string | null>;
  /** Instant Mix loading state. */
  mixLoading: boolean;
  /**
   * Last Instant Mix failure. **Currently written but not rendered.** Instant Mix is
   * invoked from the library's track/album context menus (`useLibrary.ts`), not from
   * `SmartPlaylistsView`, so the one view that renders smart-playlist errors is not the
   * view the user is looking at when a mix fails; showing it there would be worse than
   * showing nothing. A correct surface needs an app-wide toast/banner, which does not
   * exist yet — building one is a feature, out of scope for this port. Until then the
   * failure is logged (see the catch blocks below), matching how `OfflinePanel` reports
   * `cache_track` failures.
   */
  mixError: string | null;

  // --- actions ---
  createDef: () => void;
  updateEditing: (patch: Partial<SmartPlaylistDef>) => void;
  addRule: (rule: SmartRule) => void;
  removeRule: (index: number) => void;
  updateRule: (index: number, patch: Partial<SmartRule>) => void;
  saveEditing: () => void;
  cancelEditing: () => void;
  openForEdit: (id: string) => void;
  deleteDef: (id: string) => void;
  /** Play a smart playlist (re-evaluate rules and replace the queue). */
  play: (id: string) => Promise<void>;
  /** Preview track count (evaluate rules, return count without playing). */
  previewCount: (def: SmartPlaylistDef) => Promise<number>;
  /** Instant Mix from a track. */
  instantMixFromTrack: (trackId: string, genre?: string) => Promise<void>;
  /** Instant Mix from an artist id. */
  instantMixFromArtist: (artistId: string, genre?: string) => Promise<void>;
}

export const useSmartPlaylistStore = create<SmartPlaylistState>((set, get) => ({
  defs: loadDefs(),
  editing: null,
  loading: {},
  error: {},
  mixLoading: false,
  mixError: null,

  createDef: () => {
    const def = newSmartPlaylistDef();
    set({ editing: def });
  },

  updateEditing: (patch) => {
    set((s) => ({
      editing: s.editing ? { ...s.editing, ...patch } : null,
    }));
  },

  addRule: (rule) => {
    set((s) => ({
      editing: s.editing ? { ...s.editing, rules: [...s.editing.rules, rule] } : null,
    }));
  },

  removeRule: (index) => {
    set((s) => ({
      editing: s.editing
        ? { ...s.editing, rules: s.editing.rules.filter((_, i) => i !== index) }
        : null,
    }));
  },

  updateRule: (index, patch) => {
    set((s) => {
      if (!s.editing) return {};
      const rules = s.editing.rules.map((r, i) => (i === index ? { ...r, ...patch } : r));
      return { editing: { ...s.editing, rules } };
    });
  },

  saveEditing: () => {
    const { editing, defs } = get();
    if (!editing) return;
    const exists = defs.findIndex((d) => d.id === editing.id);
    const updated =
      exists >= 0 ? defs.map((d, i) => (i === exists ? editing : d)) : [...defs, editing];
    saveDefs(updated);
    set({ defs: updated, editing: null });
  },

  cancelEditing: () => set({ editing: null }),

  openForEdit: (id) => {
    const def = get().defs.find((d) => d.id === id);
    if (def) set({ editing: { ...def } });
  },

  deleteDef: (id) => {
    const updated = get().defs.filter((d) => d.id !== id);
    saveDefs(updated);
    set({ defs: updated });
  },

  play: async (id) => {
    const def = get().defs.find((d) => d.id === id);
    if (!def) return;
    set((s) => ({ loading: { ...s.loading, [id]: true }, error: { ...s.error, [id]: null } }));
    try {
      const tracks = await evaluateSmartPlaylist(def);
      usePlayerStore.getState().setQueue(tracks, true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      set((s) => ({ error: { ...s.error, [id]: msg } }));
    } finally {
      set((s) => ({ loading: { ...s.loading, [id]: false } }));
    }
  },

  previewCount: async (def) => {
    try {
      const tracks = await evaluateSmartPlaylist(def);
      return tracks.length;
    } catch {
      return 0;
    }
  },

  instantMixFromTrack: async (trackId, genre) => {
    set({ mixLoading: true, mixError: null });
    try {
      const tracks = await buildInstantMix(trackId, genre);
      usePlayerStore.getState().setQueue(tracks, true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("instantMixFromTrack error:", msg);
      set({ mixError: msg });
    } finally {
      set({ mixLoading: false });
    }
  },

  instantMixFromArtist: async (artistId, genre) => {
    set({ mixLoading: true, mixError: null });
    try {
      const tracks = await buildArtistMix(artistId, genre);
      usePlayerStore.getState().setQueue(tracks, true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("instantMixFromArtist error:", msg);
      set({ mixError: msg });
    } finally {
      set({ mixLoading: false });
    }
  },
}));
