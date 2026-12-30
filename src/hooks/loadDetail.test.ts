/**
 * Opening an album or playlist: paint the last loaded copy, then always ask the server again.
 *
 * Runs the real store against mocked IPC wrappers, so both halves are covered: that the store
 * refetches instead of answering from its cache, and that `loadDetail` puts the right thing on
 * screen when the answer is new, late or missing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubSong } from "../subsonic/nativeSubsonic";
import type { LibraryDetail } from "./useLibrary";

const { getAlbum, getPlaylist } = vi.hoisted(() => ({ getAlbum: vi.fn(), getPlaylist: vi.fn() }));
vi.mock("../subsonic/nativeSubsonic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../subsonic/nativeSubsonic")>()),
  setConfig: vi.fn(async () => {}),
  getAlbum,
  getPlaylist,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const { useSubsonic } = await import("../subsonic/useSubsonic");
const { loadDetail } = await import("./useLibrary");

const songs = (...ids: string[]) =>
  ids.map((id) => ({ id, title: id, artist: "", album: "" })) as SubSong[];
const album = { id: "al1", name: "Amber", artist: "Tycho" };
const store = () => useSubsonic.getState();
const ids = (d: { tracks: { id: string }[] } | undefined) => d?.tracks.map((t) => t.id);

const header: LibraryDetail = {
  name: "Mix",
  artist: "Playlist",
  cover: null,
  tracks: [],
  loading: true,
};
const always = () => true;
/** Load the playlist the way the detail page does. */
const fetchPlaylist = async (): Promise<LibraryDetail> => ({
  ...header,
  loading: false,
  tracks: (await store().openPlaylist("p1")).tracks,
});

beforeEach(async () => {
  getAlbum.mockReset();
  getPlaylist.mockReset();
  await store().disconnect(); // empties both caches
});

describe("store", () => {
  it("asks the server on every open and keeps the newest copy", async () => {
    getPlaylist.mockResolvedValueOnce({ name: "Mix", songs: songs("a") });
    getPlaylist.mockResolvedValueOnce({ name: "Mix", songs: songs("a", "b") });
    expect(store().getCachedPlaylist("p1")).toBeUndefined();
    await store().openPlaylist("p1");
    expect(ids(store().getCachedPlaylist("p1"))).toEqual(["a"]);
    expect(ids(await store().openPlaylist("p1"))).toEqual(["a", "b"]);
    expect(ids(store().getCachedPlaylist("p1"))).toEqual(["a", "b"]);

    getAlbum.mockResolvedValueOnce({ album, songs: songs("a") });
    getAlbum.mockResolvedValueOnce({ album, songs: songs("b") });
    await store().openAlbum("al1");
    expect(ids(await store().openAlbum("al1"))).toEqual(["b"]);
    expect(ids(store().getCachedAlbum("al1"))).toEqual(["b"]);
  });

  it("does not cache an answer that outlives its connection", async () => {
    let answer!: (v: unknown) => void;
    getAlbum.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const pending = store().openAlbum("al1");
    await store().disconnect();
    answer({ album, songs: songs("old") });
    await pending;
    expect(store().getCachedAlbum("al1")).toBeUndefined();
  });
});

describe("loadDetail", () => {
  it("shows the cached copy at once, then the edited playlist", async () => {
    getPlaylist.mockResolvedValueOnce({ name: "Mix", songs: songs("a") });
    getPlaylist.mockResolvedValueOnce({ name: "Mix", songs: songs("a", "new") });
    const cached = await fetchPlaylist();
    const show = vi.fn();
    const done = loadDetail(cached, fetchPlaylist, always, show);
    expect(show.mock.calls).toEqual([[cached]]);
    await done;
    expect(show).toHaveBeenCalledTimes(2);
    expect(ids(show.mock.lastCall![0])).toEqual(["a", "new"]);
  });

  it("keeps the cached copy when the refetch fails", async () => {
    getPlaylist.mockResolvedValueOnce({ name: "Mix", songs: songs("a") });
    getPlaylist.mockRejectedValueOnce(new Error("offline"));
    const cached = await fetchPlaylist();
    const show = vi.fn();
    await loadDetail(cached, fetchPlaylist, always, show);
    expect(show.mock.calls).toEqual([[cached]]);
  });

  it("offers a working retry when nothing could be shown", async () => {
    getPlaylist.mockRejectedValueOnce(new Error("offline"));
    getPlaylist.mockResolvedValueOnce({ name: "Mix", songs: songs("a") });
    const shown: LibraryDetail[] = [];
    await loadDetail(header, fetchPlaylist, always, (d) => shown.push(d));
    expect(shown).toEqual([header, { ...header, loading: false, retry: expect.any(Function) }]);

    shown[1].retry!();
    await vi.waitFor(() => expect(shown).toHaveLength(4));
    expect(shown[2]).toEqual(header);
    expect(shown[3].retry).toBeUndefined();
    expect(ids(shown[3])).toEqual(["a"]);
  });

  it("drops an answer or a failure once the user has moved on", async () => {
    const late = [
      async () => ({ ...header, loading: false }),
      async () => Promise.reject(new Error("offline")),
    ];
    for (const answer of late) {
      let current = true;
      const show = vi.fn();
      const done = loadDetail(header, answer, () => current, show);
      current = false;
      await done;
      expect(show.mock.calls).toEqual([[header]]);
    }
  });
});
