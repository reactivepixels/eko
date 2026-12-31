/** The album / playlist page in each load state. Server-side render, no DOM. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LibraryView } from "./LibraryView";
import type { LibraryDetail } from "../hooks/useLibrary";
import type { Track } from "../types";

const page = vi.hoisted(() => ({ detail: null as LibraryDetail | null }));
vi.mock("../hooks/useLibrary", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../hooks/useLibrary")>();
  // An open detail page needs no server, only a library section that isn't the empty state.
  return {
    ...mod,
    useLibrary: () => ({
      ...mod.useLibrary(),
      source: "server",
      section: "playlists",
      connected: true,
      detail: page.detail,
    }),
  };
});

// Without a DOM no row can be measured, so draw them all.
vi.mock("../hooks/useVirtualWindow", () => ({
  useVirtualWindow: (count: number) => ({ startIndex: 0, endIndex: count }),
}));

const detail: LibraryDetail = { name: "Mix", artist: "Playlist", cover: null, tracks: [] };
const html = () => renderToStaticMarkup(<LibraryView />);

beforeEach(() => {
  page.detail = detail;
});

describe("detail page", () => {
  it("says a failed load failed, instead of showing an empty playlist", () => {
    page.detail = { ...detail, retry: () => {} };
    expect(html()).toContain("Couldn&#x27;t load tracks.");
    expect(html()).toContain("Retry");
    expect(html()).not.toContain("0 tracks");
    expect(html().match(/aria-disabled="true"/g)).toHaveLength(3);
  });

  it("claims no track count while loading", () => {
    page.detail = { ...detail, loading: true };
    expect(html()).toContain("Loading tracks…");
    expect(html()).not.toContain("0 tracks");
  });

  it("gives every row its own key when a playlist repeats a song", () => {
    // With repeated keys, rows from the cached copy stay on screen after the refetch.
    const song = (id: string) => ({ id, title: id }) as Track;
    page.detail = { ...detail, tracks: [song("a"), song("a"), song("b")] };
    const keys: (string | null)[] = [];
    const visit = (node: ReactNode) =>
      Children.forEach(node, (child) => {
        if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return;
        if (child.props.className?.startsWith("trow")) keys.push(child.key);
        // The rows are inside VirtualTrackList, so look at what it renders.
        if (typeof child.type === "function" && "tracks" in child.props)
          visit((child.type as (props: object) => ReactNode)(child.props));
        visit(child.props.children);
      });
    function Probe() {
      visit(LibraryView());
      return null;
    }
    renderToStaticMarkup(<Probe />);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });

  it("still reports a playlist that really is empty", () => {
    expect(html()).toContain("0 tracks");
    expect(html()).not.toContain("Retry");
  });
});
