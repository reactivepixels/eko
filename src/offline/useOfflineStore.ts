/**
 * Offline cache store.
 *
 * Wraps the Rust `offline` module commands and provides React-friendly state:
 * the list of cached entries, per-track download progress, and aggregate stats.
 *
 * Usage:
 *   const { entries, stats, cacheTrack, removeOffline } = useOfflineStore();
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import type { DownloadUrl } from "../types";

// ── Types mirroring Rust structs ─────────────────────────────────────────────

export interface CacheEntry {
  trackId: string;
  /** The server the track was cached from (its base URL). */
  server?: string;
  fileName: string;
  /** Byte count of the cached audio file. */
  bytes: number;
  codec: string;
  cachedAt: number; // unix seconds
  lastPlayedAt: number; // unix seconds; 0 = never played
  partial: boolean;
  transcoded: boolean;
}

export interface CacheStats {
  usedBytes: number;
  capBytes: number;
  trackCount: number;
  /**
   * Still on the wire (`eko_core::offline::CacheStats` reports it), so it stays
   * declared here: these interfaces mirror the Rust structs. Nothing in the UI reads it:
   * the toggle that set it never worked and was removed. See the note in `OfflinePanel.tsx`.
   */
  transcodeMode: boolean;
}

export interface CacheProgress {
  trackId: string;
  bytesDownloaded: number;
  bytesTotal: number;
  /** "downloading" | "done" | "error" | "evicting" */
  status: string;
  error?: string;
}

// ── Store state ───────────────────────────────────────────────────────────────

interface OfflineState {
  /** All cached entries (from `offline_list`). */
  entries: CacheEntry[];
  /** Aggregate statistics. */
  stats: CacheStats | null;
  /** Per-track download progress (keyed by trackId). Cleared on done/error. */
  progress: Record<string, CacheProgress>;
  /** True once the store has been loaded at least once. */
  loaded: boolean;
  /**
   * The connected server's key (its base URL without a trailing slash), or `null` when
   * none is connected. Track ids are only unique per server, so a cached entry counts for
   * a track only when both match. See `followServer`.
   */
  server: string | null;
  /** Record the connected server and reload the entry list for it. */
  setServer: (server: string | null) => Promise<void>;

  // ── Actions ──────────────────────────────────────────────────────────────
  /** Load (or refresh) the entry list and stats from Rust. */
  load: () => Promise<void>;
  /**
   * Cache a single track. Emits progress via events.
   *
   * `downloadUrl` is a branded `DownloadUrl`: the Subsonic `download` endpoint, original
   * bytes. The brand is the enforcement: passing a `streamSrcUrl` (the `stream` endpoint,
   * which the server may transcode) is a **compile error** rather than a silent, untestable
   * loss of bit-perfection. Read it off `Track.downloadUrl` / `SubSong.downloadUrl`.
   */
  cacheTrack: (trackId: string, downloadUrl: DownloadUrl, codec: string) => Promise<CacheEntry>;
  /** Cache all tracks in an album in a background thread. Same URL rule. */
  cacheAlbum: (trackIds: string[], downloadUrls: DownloadUrl[], codecs: string[]) => Promise<void>;
  /**
   * Remove a cached track's offline copy. `server` names whose copy; it defaults to the
   * connected server. Rust removes nothing across servers unless none is connected and none
   * is named.
   */
  removeOffline: (trackId: string, server?: string | null) => Promise<void>;
  /** Set the cache size cap in bytes (0 = default 5 GiB). */
  setCacheLimit: (bytes: number) => Promise<void>;
  /** Subscribe to `offline-progress` events from Rust. Safe to call multiple times. */
  listenForProgress: () => Promise<void>;
}

// ── Derived helpers ───────────────────────────────────────────────────────────

/** The key Rust files a server under: its base URL without trailing slashes. */
export function serverKey(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

/**
 * True if the given track on the given server is fully cached (not partial, not in-flight).
 * With no server (nothing connected) nothing counts: the same id may exist on several.
 */
export function isOffline(
  entries: CacheEntry[],
  trackId: string | undefined,
  server: string | null | undefined,
): boolean {
  if (!trackId || !server) return false;
  return entries.some((e) => e.trackId === trackId && e.server === server && !e.partial);
}

/** A stable React key / busy key for an entry: server and id together. */
export function entryKey(e: Pick<CacheEntry, "server" | "trackId">): string {
  return `${e.server ?? ""}|${e.trackId}`;
}

/**
 * Keep the offline store pointed at the connected server. Calls `setServer` now and on every
 * change of the connected server (connect, switch, disconnect), which also covers
 * `autoConnect` at startup: the first `load` runs before any server is connected, so the
 * list it fetched is not the connected server's.
 */
export function followServer(source: {
  getState: () => { config: { baseUrl: string } | null };
  subscribe: (listener: (state: { config: { baseUrl: string } | null }) => void) => () => void;
}): () => void {
  const keyOf = (s: { config: { baseUrl: string } | null }) =>
    s.config ? serverKey(s.config.baseUrl) : null;
  let current = keyOf(source.getState());
  void useOfflineStore.getState().setServer(current);
  return source.subscribe((state) => {
    const next = keyOf(state);
    if (next === current) return;
    current = next;
    void useOfflineStore.getState().setServer(next);
  });
}

// ── Store ─────────────────────────────────────────────────────────────────────

let listenerAttached = false;

export const useOfflineStore = create<OfflineState>((set, get) => ({
  entries: [],
  stats: null,
  progress: {},
  loaded: false,
  server: null,

  setServer: async (server) => {
    set({ server, entries: [] });
    await get().load();
  },

  load: async () => {
    try {
      const [entries, stats] = await Promise.all([
        invoke<CacheEntry[]>("offline_list"),
        invoke<CacheStats>("offline_stats"),
      ]);
      set({ entries, stats, loaded: true });
    } catch (err) {
      console.error("offline_list/offline_stats error:", err);
      set({ loaded: true });
    }
  },

  cacheTrack: async (trackId, downloadUrl, codec) => {
    // Optimistically mark as in-progress.
    set((s) => ({
      progress: {
        ...s.progress,
        [trackId]: { trackId, bytesDownloaded: 0, bytesTotal: 0, status: "downloading" },
      },
    }));
    try {
      const entry = await invoke<CacheEntry>("cache_track", { trackId, downloadUrl, codec });
      // Refresh the list after a successful cache.
      await get().load();
      return entry;
    } catch (err) {
      set((s) => {
        const p = { ...s.progress };
        delete p[trackId];
        return { progress: p };
      });
      throw err;
    }
  },

  cacheAlbum: async (trackIds, downloadUrls, codecs) => {
    // Mark all tracks as in-progress.
    set((s) => {
      const progress = { ...s.progress };
      for (const id of trackIds) {
        progress[id] = { trackId: id, bytesDownloaded: 0, bytesTotal: 0, status: "downloading" };
      }
      return { progress };
    });
    try {
      await invoke("cache_album", { trackIds, downloadUrls, codecs });
    } catch (err) {
      // Roll the optimistic marks back, exactly as `cacheTrack` does. The asymmetry here was
      // a real trap. `cache_album` can reject the invoke (for example when the cache is not
      // initialised) *after* every id has been marked "downloading". Nothing then clears
      // them: the rejection means no background thread was ever spawned, so no
      // `offline-progress` event with a terminal status is coming. Those tracks would show a permanently disabled "Downloading…" row
      // in the context menu (and, being uncached, no "Remove download" either), so they
      // could not be cached again for the rest of the session.
      set((s) => {
        const progress = { ...s.progress };
        for (const id of trackIds) delete progress[id];
        return { progress };
      });
      throw err;
    }
  },

  removeOffline: async (trackId, server) => {
    const target = server ?? get().server;
    await invoke("remove_offline", { trackId, server: target });
    set((s) => ({
      entries: s.entries.filter(
        (e) => !(e.trackId === trackId && (!target || e.server === target)),
      ),
    }));
    // Refresh stats.
    await get().load();
  },

  setCacheLimit: async (bytes) => {
    await invoke("set_cache_limit", { bytes });
    await get().load();
  },

  listenForProgress: async () => {
    if (listenerAttached) return;
    listenerAttached = true;
    await listen<CacheProgress>("offline-progress", (event) => {
      const p = event.payload;
      set((s) => {
        if (p.status === "done" || p.status === "error") {
          const progress = { ...s.progress };
          delete progress[p.trackId];
          // Reload the entry list to pick up the newly cached track.
          void get().load();
          return { progress };
        }
        return {
          progress: {
            ...s.progress,
            [p.trackId]: p,
          },
        };
      });
    });
  },
}));
