/**
 * Smart Playlists and Offline need a Navidrome server, so the sidebar offers them only when
 * the active source is "server". Server-side render, no DOM: the sidebar is a pure function
 * of the stores here, and effects are not needed to see which nav items it lists.
 */

import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Sidebar } from "./Sidebar";
import { useUiStore } from "../store/useUiStore";
import { useOfflineStore } from "../offline/useOfflineStore";

// Zustand serves `getInitialState()` to server renders, so a plain `setState` is invisible to
// `renderToStaticMarkup`. Read the live state instead.
function liveStore<S>(real: { getState: () => S }) {
  return Object.assign(
    (selector?: (s: S) => unknown) => (selector ? selector(real.getState()) : real.getState()),
    real,
  );
}

vi.mock("../store/useUiStore", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../store/useUiStore")>();
  return { ...mod, useUiStore: liveStore(mod.useUiStore) };
});

vi.mock("../offline/useOfflineStore", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../offline/useOfflineStore")>();
  return { ...mod, useOfflineStore: liveStore(mod.useOfflineStore) };
});

function sidebarHtml(source: "local" | "server"): string {
  useUiStore.setState({ source });
  return renderToStaticMarkup(<Sidebar />);
}

describe("sidebar", () => {
  it("sidebar_server_features_follow_source", () => {
    const local = sidebarHtml("local");
    expect(local).not.toContain('data-nav="smart-playlists"');
    expect(local).not.toContain('data-nav="offline"');
    // The always-available items are still there.
    expect(local).toContain('data-nav="playlists"');
    expect(local).toContain('data-nav="deck"');

    const server = sidebarHtml("server");
    expect(server).toContain('data-nav="smart-playlists"');
    expect(server).toContain('data-nav="offline"');
  });

  it("sidebar_offline_panel_follows_source", () => {
    // The boot-time load fills `stats` for every source, so the panel must be gated by source.
    useOfflineStore.setState({
      stats: { usedBytes: 0, capBytes: 5 * 1024 ** 3, trackCount: 0, transcodeMode: false },
    });
    expect(sidebarHtml("local")).not.toContain("offline-panel");
    expect(sidebarHtml("server")).toContain("offline-panel");
  });
});
