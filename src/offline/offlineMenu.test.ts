/**
 * Unit tests for the offline context-menu items.
 *
 * Two things are being pinned here.
 *
 * 1. **The helpers own the offline labels.** `useQueue.rowMenuItems`,
 *    `useLibrary.trackMenuItems` and `useLibrary.albumMenuItems` spread these helpers into the
 *    arrays they already build, so no offline label should be hand-copied into `src/hooks/`.
 *
 * 2. **The helper must omit the item rather than offer a broken one.** A local file has
 *    no `subsonicId` and nothing to download; a server track with no `downloadUrl` has no
 *    route to its original bytes. Both must yield no item at all.
 *
 * Pure — no DOM, no Tauri IPC. The helpers are plain functions that read
 * `useOfflineStore` imperatively, so cache state is set with `setState` and the store
 * actions are replaced with spies.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
// `?raw` (declared by `vite/client`) rather than `node:fs`: this tsconfig carries no Node
// types, and the alternative would be pulling `@types/node` in for one assertion.
import useQueueSource from "../hooks/useQueue.ts?raw";
import useLibrarySource from "../hooks/useLibrary.ts?raw";

// `getAlbum` is the only thing `offlineMenu` takes from this module, and it is an `invoke`
// wrapper — stubbed so the album handler's track-list assembly can be tested without IPC.
const { getAlbum } = vi.hoisted(() => ({ getAlbum: vi.fn() }));
vi.mock("../subsonic/nativeSubsonic", () => ({ getAlbum }));

import { offlineTrackMenuItems, offlineAlbumMenuItems } from "./offlineMenu";
import { useOfflineStore, type CacheEntry } from "./useOfflineStore";
import type { MenuItem } from "../player/ContextMenu";
import type { SubSong } from "../subsonic/nativeSubsonic";
import type { DownloadUrl, StreamSrcUrl, Track } from "../types";

// ── fixtures ──────────────────────────────────────────────────────────────────

const DOWNLOAD_URL = "https://music.example.com/rest/download?id=so-1" as DownloadUrl;
const STREAM_URL = "https://music.example.com/rest/stream?id=so-1" as StreamSrcUrl;

/** A server track, as `toTrack` would build it: `subsonicId` plus both pre-signed URLs. */
function serverTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "so-1",
    subsonicId: "so-1",
    path: "",
    title: "Track",
    artist: "Artist",
    album: "Album",
    duration: 200,
    bitrate: 1000,
    sampleRate: 44100,
    channels: 2,
    mime: "audio/flac",
    streamSrcUrl: STREAM_URL,
    downloadUrl: DOWNLOAD_URL,
    ...overrides,
  };
}

/** A local file: a `path`, and no `subsonicId` — which is what distinguishes the sources. */
function localTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "/Music/a.flac",
    path: "/Music/a.flac",
    title: "Track",
    artist: "Artist",
    album: "Album",
    duration: 200,
    bitrate: 1000,
    sampleRate: 44100,
    channels: 2,
    mime: "audio/flac",
    ...overrides,
  };
}

const SERVER = "https://a.example.com";
const OTHER_SERVER = "https://b.example.com";

function cached(trackId: string, partial = false, server = SERVER): CacheEntry {
  return {
    trackId,
    server,
    fileName: `${trackId}.flac`,
    bytes: 1024,
    codec: "flac",
    cachedAt: 1,
    lastPlayedAt: 0,
    partial,
    transcoded: false,
  };
}

/** Non-separator labels, in order — what the user actually reads. */
function labels(items: MenuItem[]): string[] {
  return items.filter((i) => !("separator" in i)).map((i) => (i as { label: string }).label);
}

/** The single action in a one-item contribution. Fails loudly if the shape is not that. */
function onlyAction(items: MenuItem[]) {
  const actions = items.filter((i) => !("separator" in i)) as Extract<
    MenuItem,
    { label: string }
  >[];
  expect(actions).toHaveLength(1);
  return actions[0];
}

const cacheTrack = vi.fn();
const cacheAlbum = vi.fn();
const removeOffline = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  cacheTrack.mockResolvedValue(cached("so-1"));
  cacheAlbum.mockResolvedValue(undefined);
  removeOffline.mockResolvedValue(undefined);
  useOfflineStore.setState({
    entries: [],
    progress: {},
    server: SERVER,
    cacheTrack,
    cacheAlbum,
    removeOffline,
  });
});

// ── Track items ──────────────────────────────────────────────────────────

describe("offlineTrackMenuItems", () => {
  it('offers "Make available offline" for an uncached server track', () => {
    const items = offlineTrackMenuItems(serverTrack());
    expect(labels(items)).toEqual(["Make available offline"]);
  });

  it("contributes its own leading separator, so the caller never leaves a stray divider", () => {
    // The callers spread this straight into an existing array. If the separator lived on the
    // caller's side it would survive an empty result and leave a stray divider.
    expect(offlineTrackMenuItems(serverTrack())[0]).toEqual({ separator: true });
  });

  it("omits the item entirely for a local file (no subsonicId, nothing to download)", () => {
    // Not "disabled" — an offline copy of a file already on disk is meaningless, not merely
    // unavailable, so there must be no row at all.
    expect(offlineTrackMenuItems(localTrack())).toEqual([]);
  });

  it("omits the item for a server track with no pre-signed download URL", () => {
    // No `download` URL means no route to the original bytes, and the stream endpoint is not
    // an acceptable substitute — so nothing is offered.
    expect(offlineTrackMenuItems(serverTrack({ downloadUrl: undefined }))).toEqual([]);
  });

  it("omits the item when the track is undefined (an out-of-range queue row)", () => {
    expect(offlineTrackMenuItems(undefined)).toEqual([]);
  });

  it("passes the track's downloadUrl to cacheTrack — never the streamSrcUrl", () => {
    // The `DownloadUrl` brand makes the substitution a compile error, which no runtime test
    // can reproduce; this pins the other half — that the value read is in fact the
    // `download` URL and not the (possibly transcoded) `stream` one sitting beside it.
    onlyAction(offlineTrackMenuItems(serverTrack())).onSelect();
    expect(cacheTrack).toHaveBeenCalledWith("so-1", DOWNLOAD_URL, "flac");
    expect(cacheTrack).not.toHaveBeenCalledWith("so-1", STREAM_URL, expect.anything());
  });

  it("derives the codec label from the track's MIME type and never guesses mp3", () => {
    onlyAction(offlineTrackMenuItems(serverTrack({ mime: "audio/mpeg" }))).onSelect();
    expect(cacheTrack).toHaveBeenLastCalledWith("so-1", DOWNLOAD_URL, "mp3");
    onlyAction(offlineTrackMenuItems(serverTrack({ mime: "audio/x-flac" }))).onSelect();
    expect(cacheTrack).toHaveBeenLastCalledWith("so-1", DOWNLOAD_URL, "flac");
    onlyAction(offlineTrackMenuItems(serverTrack({ mime: "audio/aiff" }))).onSelect();
    expect(cacheTrack).toHaveBeenLastCalledWith("so-1", DOWNLOAD_URL, "aiff");
    onlyAction(offlineTrackMenuItems(serverTrack({ mime: undefined }))).onSelect();
    expect(cacheTrack).toHaveBeenLastCalledWith("so-1", DOWNLOAD_URL, "");
  });

  it('offers "Remove download" once the track is cached', () => {
    useOfflineStore.setState({ entries: [cached("so-1")] });
    const items = offlineTrackMenuItems(serverTrack());
    expect(labels(items)).toEqual(["Remove download"]);
    const action = onlyAction(items);
    expect(action.danger).toBe(true);
    action.onSelect();
    expect(removeOffline).toHaveBeenCalledWith("so-1");
  });

  it("does not treat another server's copy of the same id as cached", () => {
    useOfflineStore.setState({ entries: [cached("so-1", false, OTHER_SERVER)] });
    expect(labels(offlineTrackMenuItems(serverTrack()))).toEqual(["Make available offline"]);
  });

  it("treats a partial entry as not cached, matching isOffline and the Rust skip check", () => {
    useOfflineStore.setState({ entries: [cached("so-1", true)] });
    expect(labels(offlineTrackMenuItems(serverTrack()))).toEqual(["Make available offline"]);
  });

  it("disables the item while that track's download is in flight", () => {
    useOfflineStore.setState({
      progress: {
        "so-1": { trackId: "so-1", bytesDownloaded: 10, bytesTotal: 100, status: "downloading" },
      },
    });
    const action = onlyAction(offlineTrackMenuItems(serverTrack()));
    expect(action.disabled).toBe(true);
    action.onSelect();
    expect(cacheTrack).not.toHaveBeenCalled();
  });

  it("is unaffected by another track's download being in flight", () => {
    useOfflineStore.setState({
      progress: {
        "so-9": { trackId: "so-9", bytesDownloaded: 10, bytesTotal: 100, status: "downloading" },
      },
    });
    expect(onlyAction(offlineTrackMenuItems(serverTrack())).disabled).toBeUndefined();
  });
});

// ── Album items ──────────────────────────────────────────────────────────

describe("offlineAlbumMenuItems", () => {
  it('offers "Make album available offline", with its own leading separator', () => {
    const items = offlineAlbumMenuItems("al-1");
    expect(labels(items)).toEqual(["Make album available offline"]);
    expect(items[0]).toEqual({ separator: true });
  });

  it("is disabled while any download is in flight, so a double-click cannot fire twice", () => {
    // The gate is coarse on purpose: an album card knows only its id, so there is no per-track
    // progress to consult until `getAlbum` has returned — by which point a second click has
    // already landed. Album-level feedback is thin, which makes an impatient double-click
    // likely, so the item goes flat rather than firing a second bulk fetch.
    useOfflineStore.setState({
      progress: {
        "so-9": { trackId: "so-9", bytesDownloaded: 1, bytesTotal: 100, status: "downloading" },
      },
    });
    const action = onlyAction(offlineAlbumMenuItems("al-1"));
    expect(action.disabled).toBe(true);
    expect(action.label).toBe("Downloading…");
  });

  it("is not disabled by a non-downloading progress entry", () => {
    useOfflineStore.setState({
      progress: {
        "so-9": { trackId: "so-9", bytesDownloaded: 100, bytesTotal: 100, status: "evicting" },
      },
    });
    expect(onlyAction(offlineAlbumMenuItems("al-1")).disabled).toBeUndefined();
  });
});

// ── How album caching gets its track list ────────────────────────────────

describe("offlineAlbumMenuItems — assembling the album's track list", () => {
  /** A `SubSong` as `getAlbum` returns it: a `suffix` and a pre-signed `downloadUrl`. */
  function song(id: string, overrides: Partial<SubSong> = {}): SubSong {
    return {
      id,
      title: id,
      artist: "Artist",
      album: "Album",
      suffix: "flac",
      downloadUrl: `https://music.example.com/rest/download?id=${id}` as DownloadUrl,
      streamSrcUrl: `https://music.example.com/rest/stream?id=${id}` as StreamSrcUrl,
      ...overrides,
    };
  }

  /**
   * Trigger the album handler and let it finish. `onSelect` is fire-and-forget, and
   * everything after it — the `getAlbum` await, the filtering, the `cacheAlbum` await — is a
   * microtask chain, so yielding one macrotask drains all of it deterministically (no
   * polling, so "nothing was queued" is a safe assertion afterwards).
   */
  async function selectAlbumItem(albumId = "al-1"): Promise<void> {
    onlyAction(offlineAlbumMenuItems(albumId)).onSelect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getAlbum).toHaveBeenCalledWith(albumId);
  }

  it("fetches the album, because a LibraryCard carries no tracks", async () => {
    // The album context menu is built from a `LibraryCard` — id, name, artist, cover. The
    // songs, their download URLs and their codecs only exist on the server's response.
    getAlbum.mockResolvedValue({ album: { id: "al-1" }, songs: [song("so-1"), song("so-2")] });
    await selectAlbumItem();
    expect(cacheAlbum).toHaveBeenCalledWith(
      ["so-1", "so-2"],
      [
        "https://music.example.com/rest/download?id=so-1",
        "https://music.example.com/rest/download?id=so-2",
      ],
      ["flac", "flac"],
    );
  });

  it("sends download URLs, never the stream URLs sitting beside them", async () => {
    getAlbum.mockResolvedValue({ album: { id: "al-1" }, songs: [song("so-1")] });
    await selectAlbumItem();
    const urls = (cacheAlbum.mock.calls[0] as unknown[][])[1] as string[];
    expect(urls.every((u) => u.includes("/download"))).toBe(true);
    expect(urls.some((u) => u.includes("/stream"))).toBe(false);
  });

  it("skips a song with no download URL rather than falling back to its stream URL", async () => {
    getAlbum.mockResolvedValue({
      album: { id: "al-1" },
      songs: [song("so-1"), song("so-2", { downloadUrl: undefined }), song("so-3")],
    });
    await selectAlbumItem();
    expect((cacheAlbum.mock.calls[0] as unknown[][])[0]).toEqual(["so-1", "so-3"]);
  });

  it("skips already-cached songs", async () => {
    // A narrowing, not a guarantee: this reads state when `getAlbum` returns, while Rust's own
    // skip check runs per track on a background thread, potentially minutes later. The event
    // that actually closes the hole is Rust's terminal `"done"` on a skip — see
    // `a_skipped_already_cached_track_still_emits_a_terminal_event` in `offline.rs`.
    useOfflineStore.setState({ entries: [cached("so-1")] });
    getAlbum.mockResolvedValue({ album: { id: "al-1" }, songs: [song("so-1"), song("so-2")] });
    await selectAlbumItem();
    expect((cacheAlbum.mock.calls[0] as unknown[][])[0]).toEqual(["so-2"]);
  });

  it("skips songs already in flight, rather than re-marking them", async () => {
    // Reachable because the handler reads the store when it *runs*, not when the item was
    // built: the menu can be open with the item enabled, a single-track download can start,
    // and only then does the click land. Submitting an already-marked id gains nothing and
    // muddies the progress map. (The item's own gate covers the plain double-click.)
    getAlbum.mockResolvedValue({ album: { id: "al-1" }, songs: [song("so-1"), song("so-2")] });
    const action = onlyAction(offlineAlbumMenuItems("al-1")); // built while nothing is in flight
    useOfflineStore.setState({
      progress: {
        "so-1": { trackId: "so-1", bytesDownloaded: 5, bytesTotal: 100, status: "downloading" },
      },
    });

    action.onSelect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((cacheAlbum.mock.calls[0] as unknown[][])[0]).toEqual(["so-2"]);
  });

  it("still queues a song whose id is cached only on another server", async () => {
    useOfflineStore.setState({ entries: [cached("so-1", false, OTHER_SERVER)] });
    getAlbum.mockResolvedValue({ album: { id: "al-1" }, songs: [song("so-1")] });
    await selectAlbumItem();
    expect((cacheAlbum.mock.calls[0] as unknown[][])[0]).toEqual(["so-1"]);
  });

  it("does not call cacheAlbum at all when every song is already cached", async () => {
    useOfflineStore.setState({ entries: [cached("so-1"), cached("so-2")] });
    getAlbum.mockResolvedValue({ album: { id: "al-1" }, songs: [song("so-1"), song("so-2")] });
    await selectAlbumItem();
    expect(cacheAlbum).not.toHaveBeenCalled();
  });

  it("falls back to the content type, then an empty label, when the server sends no suffix", async () => {
    getAlbum.mockResolvedValue({
      album: { id: "al-1" },
      songs: [
        song("so-1", { suffix: undefined, contentType: "audio/mpeg" }),
        song("so-2", { suffix: undefined, contentType: undefined }),
      ],
    });
    await selectAlbumItem();
    expect((cacheAlbum.mock.calls[0] as unknown[][])[2]).toEqual(["mp3", ""]);
  });

  it("logs a failed fetch and does not queue anything — there is no toast surface", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    getAlbum.mockRejectedValue(new Error("HTTP 404"));
    onlyAction(offlineAlbumMenuItems("al-1")).onSelect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(err).toHaveBeenCalled();
    expect(cacheAlbum).not.toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("no offline labels in the menu builders", () => {
  // The helpers above are the only place offline labels live. A label literal appearing in the
  // shared builders would duplicate that logic and drift from it.
  const BUILDERS: [string, string][] = [
    ["src/hooks/useQueue.ts", useQueueSource],
    ["src/hooks/useLibrary.ts", useLibrarySource],
  ];
  const LABELS = ["Make available offline", "Remove download", "Make album available offline"];

  for (const [file, src] of BUILDERS) {
    it(`${file} carries no offline label of its own`, () => {
      for (const label of LABELS) {
        expect(src, `${file} must not spell out "${label}" itself`).not.toContain(label);
      }
    });
  }
});
