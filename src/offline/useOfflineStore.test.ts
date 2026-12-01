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

import { useOfflineStore, type CacheEntry } from "./useOfflineStore";
import type { DownloadUrl } from "../types";

const DOWNLOAD_URL = "https://music.example.com/rest/download?id=so-1" as DownloadUrl;

function entry(trackId: string): CacheEntry {
  return {
    trackId,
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
