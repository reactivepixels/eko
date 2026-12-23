import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchPlaylistRefresh } from "./playlistRefresh";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("playlist refresh while the player is open", () => {
  const refresh = vi.fn();
  beforeEach(() => {
    refresh.mockReset();
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  });

  it("pauses while hidden, checks on return and stops on cleanup", () => {
    const stop = watchPlaylistRefresh(5, refresh);
    vi.advanceTimersByTime(299_999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);

    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(600_000);
    expect(refresh).toHaveBeenCalledTimes(1);

    Object.assign(document, { hidden: false });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenCalledTimes(3);
    stop?.();
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(300_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("does not poll or refresh on focus when switched off", () => {
    watchPlaylistRefresh(0, refresh);
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(3_600_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
