/**
 * Unit tests for the offline store's optimistic-progress bookkeeping.
 *
 * `cacheTrack` and `cacheAlbum` both mark ids as `"downloading"` *before* the invoke, and the
 * only thing that ever clears a mark is an `offline-progress` event with a terminal status
 * (`done`/`error`) — or an explicit rollback here. So a rejected invoke that leaves marks
 * behind strands them permanently: the offline context menu then shows a disabled
 * "Downloading…" row for a track that is neither downloading nor cached, and since it is not
 * cached there is no "Remove download" either. That track cannot be cached again for the rest
 * of the session.
 *
 * `cache_album` can reject the invoke *after* every id has been marked, so this is reachable in
 * normal use.
 *
 * Tauri is mocked; these are pure state-transition tests.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { create } from "zustand";
import {
  useOfflineStore,
  followServer,
  entryKey,
  isOffline,
  type CacheEntry,
} from "./useOfflineStore";
import type { DownloadUrl } from "../types";

const DOWNLOAD_URL = "https://music.example.com/rest/download?id=so-1" as DownloadUrl;

function entry(trackId: string, server = "https://a.example.com"): CacheEntry {
  return {
    trackId,
    server,
    fileName: `${trackId}.flac`,
    bytes: 1024,
    codec: "flac",
    cachedAt: 1,
    lastPlayedAt: 0,
    partial: false,
    transcoded: false,
  };
}

/** Ids currently marked as downloading. */
function downloadingIds(): string[] {
  return Object.values(useOfflineStore.getState().progress)
    .filter((p) => p.status === "downloading")
    .map((p) => p.trackId)
    .sort();
}

beforeEach(() => {
  invoke.mockReset();
  useOfflineStore.setState({ entries: [], stats: null, progress: {}, loaded: false });
});

describe("cacheAlbum — optimistic marks", () => {
  it("marks every submitted id as downloading", async () => {
    invoke.mockResolvedValue(undefined);
    await useOfflineStore.getState().cacheAlbum(["so-1", "so-2"], [DOWNLOAD_URL], ["flac"]);
    expect(downloadingIds()).toEqual(["so-1", "so-2"]);
  });

  it("rolls every mark back when the invoke rejects, and rethrows", async () => {
    // The bug this pins: without the rollback, all three ids stay "downloading" forever,
    // because a rejected `cache_album` never spawned the thread that would emit a terminal
    // event for them.
    invoke.mockRejectedValue("the cache is full");

    await expect(
      useOfflineStore.getState().cacheAlbum(["so-1", "so-2", "so-3"], [], []),
    ).rejects.toBe("the cache is full");

    expect(downloadingIds()).toEqual([]);
    expect(useOfflineStore.getState().progress).toEqual({});
  });

  it("rolls back only its own ids, leaving an unrelated download alone", async () => {
    useOfflineStore.setState({
      progress: {
        "other-1": {
          trackId: "other-1",
          bytesDownloaded: 5,
          bytesTotal: 100,
          status: "downloading",
        },
      },
    });
    invoke.mockRejectedValue("nope");

    await expect(useOfflineStore.getState().cacheAlbum(["so-1"], [], [])).rejects.toBe("nope");

    expect(downloadingIds()).toEqual(["other-1"]);
  });
});

describe("cacheTrack — optimistic marks (the behaviour cacheAlbum mirrors)", () => {
  it("marks the id, then clears it when the invoke rejects, and rethrows", async () => {
    invoke.mockRejectedValue("HTTP 404");
    await expect(useOfflineStore.getState().cacheTrack("so-1", DOWNLOAD_URL, "flac")).rejects.toBe(
      "HTTP 404",
    );
    expect(downloadingIds()).toEqual([]);
  });

  it("returns the entry and reloads the list on success", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "cache_track") return Promise.resolve(entry("so-1"));
      if (cmd === "offline_list") return Promise.resolve([entry("so-1")]);
      if (cmd === "offline_stats")
        return Promise.resolve({ usedBytes: 1024, capBytes: 2048, trackCount: 1 });
      return Promise.resolve(undefined);
    });

    const got = await useOfflineStore.getState().cacheTrack("so-1", DOWNLOAD_URL, "flac");
    expect(got.trackId).toBe("so-1");
    expect(useOfflineStore.getState().entries).toEqual([entry("so-1")]);
  });
});

describe("server awareness", () => {
  const A = "https://a.example.com";
  const B = "https://b.example.com";

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue([]);
    useOfflineStore.setState({ entries: [], server: null, progress: {} });
  });

  it("matches a cached entry on server and id, never on id alone", () => {
    const entries = [entry("123", A)];
    expect(isOffline(entries, "123", A)).toBe(true);
    expect(isOffline(entries, "123", B)).toBe(false);
    expect(isOffline(entries, "123", null)).toBe(false);
  });

  it("gives two servers' entries with the same id different keys", () => {
    expect(entryKey(entry("123", A))).not.toBe(entryKey(entry("123", B)));
  });

  it("reloads the list when the connected server changes, including a later autoConnect", async () => {
    const source = create<{ config: { baseUrl: string } | null }>(() => ({ config: null }));
    const stop = followServer(source);
    await vi.waitFor(() => expect(useOfflineStore.getState().loaded).toBe(true));
    const loadsBefore = invoke.mock.calls.filter((c) => c[0] === "offline_list").length;

    source.setState({ config: { baseUrl: `${A}/` } });
    await vi.waitFor(() => expect(useOfflineStore.getState().server).toBe(A));
    await vi.waitFor(() =>
      expect(invoke.mock.calls.filter((c) => c[0] === "offline_list").length).toBe(loadsBefore + 1),
    );

    source.setState({ config: { baseUrl: B } });
    await vi.waitFor(() => expect(useOfflineStore.getState().server).toBe(B));
    stop();
  });

  it("removes the named server's copy and leaves the other server's entry", async () => {
    // Rust's list after the removal: only A's copy is left.
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "offline_list" ? [entry("123", A)] : undefined),
    );
    useOfflineStore.setState({ entries: [entry("123", A), entry("123", B)], server: null });
    await useOfflineStore.getState().removeOffline("123", B);
    expect(invoke).toHaveBeenCalledWith("remove_offline", { trackId: "123", server: B });
    const left = useOfflineStore.getState().entries;
    expect(left.map((e) => e.server)).toEqual([A]);
  });
});
