/** The album / playlist page in each load state. Server-side render, no DOM. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LibraryView } from "./LibraryView";
import type { LibraryDetail } from "../hooks/useLibrary";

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

  it("still reports a playlist that really is empty", () => {
    expect(html()).toContain("0 tracks");
    expect(html()).not.toContain("Retry");
  });
});
