/**
 * Instant Mix needs a Navidrome server, so the track context menu offers it only for a
 * server source and a track that carries a `subsonicId`. The hook is rendered server-side
 * (no DOM) just to read the menu builder it returns.
 */

import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { compareLibraryCards, useLibrary, type LibraryCard } from "./useLibrary";
import { useUiStore } from "../store/useUiStore";
import { useSubsonic } from "../subsonic/useSubsonic";
import { usePlayerStore } from "../store/usePlayerStore";
import type { MenuItem } from "../player/ContextMenu";
import type { Track } from "../types";

// Zustand serves `getInitialState()` to server renders, so a plain `setState` is invisible to
// `renderToStaticMarkup`. Read the live state instead.
vi.mock("../store/useUiStore", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../store/useUiStore")>();
  const real = mod.useUiStore;
  const live = Object.assign(
    (selector?: (s: ReturnType<typeof real.getState>) => unknown) =>
      selector ? selector(real.getState()) : real.getState(),
    real,
  );
  return { ...mod, useUiStore: live };
});

vi.mock("../subsonic/useSubsonic", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../subsonic/useSubsonic")>();
  const real = mod.useSubsonic;
  const live = Object.assign(
    (selector?: (s: ReturnType<typeof real.getState>) => unknown) =>
      selector ? selector(real.getState()) : real.getState(),
    real,
  );
  return { ...mod, useSubsonic: live };
});

const LABEL = "Instant Mix from this track";

function menuFor(source: "local" | "server", track: Partial<Track>): MenuItem[] {
  useUiStore.setState({ source });
  let items: MenuItem[] = [];
  function Probe() {
    items = useLibrary().trackMenuItems([track as Track], 0);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return items;
}

const labels = (items: MenuItem[]) =>
  items.flatMap((i) => ("label" in i && typeof i.label === "string" ? [i.label] : []));

describe("track context menu", () => {
  it("instant_mix_only_for_server_tracks", () => {
    expect(labels(menuFor("local", { id: "l1" }))).not.toContain(LABEL);
    expect(labels(menuFor("local", { id: "l1", subsonicId: "so-1" }))).not.toContain(LABEL);
    expect(labels(menuFor("server", { id: "s1" }))).not.toContain(LABEL);
    expect(labels(menuFor("server", { id: "s1", subsonicId: "so-1" }))).toContain(LABEL);
  });
});

describe("compareLibraryCards", () => {
  const cards: LibraryCard[] = [
    { id: "1", name: "Zebra", artist: "Beta", sub: "", cover: null, year: 2010 },
    { id: "2", name: "Alpha", artist: "Alpha", sub: "", cover: null, year: 2020 },
    { id: "3", name: "Middle", artist: "Beta", sub: "", cover: null, year: 2005 },
  ];

  const card = (name: string): LibraryCard => ({
    id: name,
    name,
    artist: "",
    sub: "",
    cover: null,
  });

  it("sorts by artist, then year, then name", () => {
    const out = [...cards].sort((a, b) => compareLibraryCards(a, b, "artist"));
    expect(out.map((c) => c.id)).toEqual(["2", "3", "1"]);
  });

  it("sorts by album title", () => {
    const out = [...cards].sort((a, b) => compareLibraryCards(a, b, "name"));
    expect(out.map((c) => c.id)).toEqual(["2", "3", "1"]);
  });

  it("sorts by year descending, then artist", () => {
    const out = [...cards].sort((a, b) => compareLibraryCards(a, b, "year"));
    expect(out.map((c) => c.id)).toEqual(["2", "1", "3"]);
  });

  it("orders symbols, digits, case and accents exactly as localeCompare does", () => {
    const names = ["1", "[x", "¡a", "Zebra", "apple", "Apple", "Éclair", "eclair", "(What)", "_a"];
    for (const a of names)
      for (const b of names)
        expect(Math.sign(compareLibraryCards(card(a), card(b), "name"))).toBe(
          Math.sign(a.localeCompare(b)),
        );
  });

  it("sorts to one order whatever order the cards arrive in", () => {
    // Comparing some pairs by code unit and others by collator put these three in a cycle.
    const sorted = (names: string[]) =>
      names
        .map(card)
        .sort((a, b) => compareLibraryCards(a, b, "name"))
        .map((c) => c.name);
    const expected = ["1", "[x", "¡a"].sort((a, b) => a.localeCompare(b));
    expect(sorted(["1", "[x", "¡a"])).toEqual(expected);
    expect(sorted(["[x", "¡a", "1"])).toEqual(expected);
    expect(sorted(["¡a", "1", "[x"])).toEqual(expected);
  });
});

describe("playFrom", () => {
  it("leaves the queue alone when there are no tracks to play", () => {
    const playing = { id: "q1", title: "Playing" } as Track;
    usePlayerStore.setState({ tracks: [playing], currentIndex: 0 });
    let snap: ReturnType<typeof useLibrary> | null = null;
    function Probe() {
      snap = useLibrary();
      return null;
    }
    renderToStaticMarkup(<Probe />);
    snap!.playFrom([], 0);
    expect(usePlayerStore.getState().tracks).toEqual([playing]);
    expect(usePlayerStore.getState().currentIndex).toBe(0);
  });
});

describe("server search query matching", () => {
  it("falls back to instant local filtering while search3 results belong to an older query", () => {
    useUiStore.setState({ source: "server", libSection: "albums", query: "amber" });
    useSubsonic.setState({
      connected: true,
      albums: [
        { id: "a1", name: "Amber Horizon", artist: "Tycho" },
        { id: "a2", name: "Velvet Echo", artist: "Boards" },
      ],
      searchResults: {
        query: "amb",
        albums: [{ id: "a9", name: "Old Server Hit", artist: "Someone" }],
        tracks: [],
      },
    });
    let snap: ReturnType<typeof useLibrary> | null = null;
    function Probe() {
      snap = useLibrary();
      return null;
    }
    renderToStaticMarkup(<Probe />);
    expect(snap!.serverSearchActive).toBe(false);
    expect(snap!.visibleCards.map((c) => c.id)).toEqual(["a1"]);
    // Still waiting, even before the debounce sends the request.
    expect(snap!.searching).toBe(true);

    // Once search3 completes for "amber", server results take over.
    useSubsonic.setState({
      searchResults: {
        query: "amber",
        albums: [{ id: "a9", name: "Server Amber Hit", artist: "Someone" }],
        tracks: [],
      },
    });
    renderToStaticMarkup(<Probe />);
    expect(snap!.serverSearchActive).toBe(true);
    expect(snap!.visibleCards.map((c) => c.id)).toEqual(["a9"]);
    expect(snap!.searching).toBe(false);
  });
});
