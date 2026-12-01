/**
 * Instant Mix needs a Navidrome server, so the track context menu offers it only for a
 * server source and a track that carries a `subsonicId`. The hook is rendered server-side
 * (no DOM) just to read the menu builder it returns.
 */

import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useLibrary } from "./useLibrary";
import { useUiStore } from "../store/useUiStore";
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
