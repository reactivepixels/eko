import { afterEach, expect, it, vi } from "vitest";
import { watchPlaylistRefresh } from "./playlistRefresh";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("checks every five minutes, pauses while hidden and stops on cleanup", () => {
  const refresh = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));

  const stop = watchPlaylistRefresh(refresh);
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
  stop();
  window.dispatchEvent(new Event("focus"));
  vi.advanceTimersByTime(300_000);
  expect(refresh).toHaveBeenCalledTimes(3);
});
