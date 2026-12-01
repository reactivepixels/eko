import { describe, it, expect } from "vitest";
// `?raw` (declared by `vite/client`) rather than `node:fs`: this tsconfig carries no Node
// types: same reasoning as `offline/offlineMenu.test.ts`.
import appSource from "./App.tsx?raw";
import libSource from "../src-tauri/crates/eko-tauri/src/lib.rs?raw";
import capabilitySource from "../src-tauri/crates/eko-tauri/capabilities/default.json?raw";

/**
 * Closing the main window hides it; it never destroys it.
 *
 * Playback runs in the Rust engine, so it carries on after the window goes away. In 0.5.1 the
 * close handler destroyed the window, which left music playing with nothing to bring the
 * player back: the hidden mini window kept the app alive, and neither the Dock icon nor any
 * menu item could recreate the main window.
 *
 * The fix has two halves, both asserted here:
 *  - the webview's close handler calls preventDefault() and hides the window (public issue #4
 *    is why the handler must be guarded: a throw before preventDefault would fall through);
 *  - the Rust side shows the window again from a Dock click (RunEvent::Reopen) and from the
 *    Window menu.
 */

const permissions: string[] = JSON.parse(capabilitySource).permissions;

// The `onCloseRequested(...)` call, from the callback open-brace to its closing `});`.
const closeHandler = (() => {
  const at = appSource.indexOf("onCloseRequested");
  if (at < 0) return null;
  const rest = appSource.slice(at);
  return rest.slice(0, rest.indexOf("});") + 3);
})();

describe("window close", () => {
  it("registers a close-requested listener", () => {
    expect(closeHandler).not.toBeNull();
  });

  it("prevents the default destroy before doing anything that could throw", () => {
    const body = closeHandler ?? "";
    const prevent = body.indexOf("preventDefault()");
    expect(prevent).toBeGreaterThan(-1);
    expect(prevent).toBeLessThan(body.indexOf("saveState()"));
  });

  it("hides the window instead of destroying it", () => {
    expect(closeHandler).toMatch(/\.hide\(\)/);
    expect(closeHandler).not.toMatch(/destroy\(/);
    expect(permissions).toContain("core:window:allow-hide");
  });

  it("brings the window back from the Dock icon and the Window menu", () => {
    expect(libSource).toMatch(/RunEvent::Reopen/);
    expect(libSource).toMatch(/"window:main"/);
  });
});
