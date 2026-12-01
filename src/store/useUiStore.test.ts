import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialSkin, useUiStore } from "./useUiStore";

// Vitest runs in a node environment, so give the store an in-memory localStorage.
function stubLocalStorage(): void {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("initialSkin restores any registered skin", () => {
  beforeEach(stubLocalStorage);

  it.each(["studio", "aether", "porcelain"])("restores a persisted %s", (skin) => {
    localStorage.setItem("eko.skin", skin);
    expect(initialSkin()).toBe(skin);
  });

  it("falls back to porcelain for a garbage value", () => {
    localStorage.setItem("eko.skin", "bogus");
    expect(initialSkin()).toBe("porcelain");
  });

  it("falls back to porcelain when nothing is persisted", () => {
    expect(initialSkin()).toBe("porcelain");
  });
});

describe("setSkin", () => {
  beforeEach(stubLocalStorage);

  it("switches to any registered skin with no gate", () => {
    useUiStore.getState().setSkin("studio");
    expect(useUiStore.getState().skin).toBe("studio");
    expect(localStorage.getItem("eko.skin")).toBe("studio");
    useUiStore.getState().setSkin("aether");
    expect(useUiStore.getState().skin).toBe("aether");
    useUiStore.getState().setSkin("porcelain");
    expect(useUiStore.getState().skin).toBe("porcelain");
  });
});

describe("setSource", () => {
  beforeEach(() => {
    useUiStore.setState({ source: "server", libSection: "albums" });
  });

  it.each(["offline", "smart-playlists"] as const)(
    "resets a server-only %s view to albums when switching to local",
    (section) => {
      useUiStore.setState({ libSection: section });
      useUiStore.getState().setSource("local");
      expect(useUiStore.getState().source).toBe("local");
      expect(useUiStore.getState().libSection).toBe("albums");
    },
  );

  it("keeps a view that works for local sources", () => {
    useUiStore.setState({ libSection: "artists" });
    useUiStore.getState().setSource("local");
    expect(useUiStore.getState().libSection).toBe("artists");
  });

  it("keeps the offline view when switching to a server", () => {
    useUiStore.setState({ source: "local", libSection: "offline" });
    useUiStore.getState().setSource("server");
    expect(useUiStore.getState().libSection).toBe("offline");
  });
});
