/* eslint-disable react-refresh/only-export-components -- dev-only harness entry, not HMR-relevant */
/**
 * DEV VISUAL HARNESS — renders the REAL player deck + transport in a plain browser so the UI can
 * be screenshotted while developing (the app proper needs the Tauri runtime). Tauri IPC is mocked
 * and the stores are seeded with a playing track. Choose skin/theme/accent via URL params:
 *   /harness.html?skin=aether&theme=light&accent=cyan
 *
 * Visualizer preview: add ?viz=galaxy (or ?viz=1) to skip the deck entirely and open the
 * GPU visualizer overlay with a synthetic 32-band spectrum (bass pulse ~120bpm + mid noise +
 * sweeping treble) — identical to the concept's synth() feed.
 *
 * Run: `npm run dev` then screenshot http://localhost:1420/harness.html?...
 * This is a dev tool only — not part of any build entry.
 */
import React from "react";
import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore, type Skin, type Theme, type Accent } from "../store/useUiStore";
import { nativeEngine } from "../audio/nativeEngine";
import type { Track } from "../types";

// real player surfaces
import { TopBar } from "../player/TopBar";
import { DeckShell } from "../player/DeckShell";
import { TransportShell } from "../player/TransportShell";
import { ConnectPanel } from "../windows/ConnectPanel";
import { UpdatePanel } from "../player/UpdatePanel";
import { useUpdaterStore } from "../store/useUpdaterStore";

// Visualizer overlay: only rendered when ?viz= is in the URL
import { VisualizerOverlay } from "../player/visualizer/VisualizerOverlay";
import { useVisualizerStore } from "../player/visualizer/useVisualizerStore";

// register variant/theme machinery + load all the skins' CSS
import { installRoundRectPolyfill } from "../lib/roundRectPolyfill";
import "../skin/registerThemes";
import "../skin/registerVariants";
import "../player/neu.css";
import "../skin/aether/aether.css";
import "../skin/studio/studio-tokens.css";

installRoundRectPolyfill();

mockWindows("main");
mockIPC(() => Promise.resolve(null)); // every IPC call → no-op; actions won't crash

const mockTrack: Track = {
  id: "1",
  path: "/music/track.flac",
  title: "Glass Horizon",
  artist: "Tycho",
  album: "Weather the Storm",
  duration: 282,
  bitrate: 1411,
  sampleRate: 96000,
  channels: 2,
  mime: "audio/flac",
};

usePlayerStore.setState({
  tracks: [mockTrack],
  currentIndex: 0,
  isPlaying: true,
  currentTime: 118,
  duration: 282,
  volume: 0.72,
  gains: [3, 4, 2, 0, -1, 1, 3, 4, 2, -1],
  preamp: 0,
  presetName: "Flat",
});

const params = new URLSearchParams(location.search);
const skin = (params.get("skin") ?? "porcelain") as Skin;
const theme = (params.get("theme") ?? "dark") as Theme;
const accent = (params.get("accent") ?? "cyan") as Accent;
useUiStore.setState({ skin, theme, accent });

// ── Visualizer harness preview ─────────────────────────────────────────────
// ?viz=galaxy or ?viz=1 — open the overlay with a synthetic spectrum feed.
const vizParam = params.get("viz");
const vizMode = Boolean(vizParam && vizParam !== "0" && vizParam !== "false");

if (vizMode) {
  const vizId = vizParam === "1" || vizParam === "true" ? "galaxy" : (vizParam ?? "galaxy");

  // Force engineActive so useSpectrum().read() returns data (not null).
  usePlayerStore.setState({ engineActive: true });

  // Synthetic 32-band spectrum feed — mirrors the concept's synth() function.
  // Bass pulse ~120bpm + mid noise + sweeping treble.
  const NB = 32;
  function pnoise(i: number, t: number): number {
    return 0.5 + 0.34 * Math.sin(i * 0.73 + t * 1.7) + 0.16 * Math.sin(i * 1.93 - t * 1.13);
  }
  function synth(t: number): number[] {
    const beatHz = 120 / 60;
    const bp = (t * beatHz) % 1;
    const kick = Math.exp(-bp * 7);
    const bb = (t * beatHz) % 2;
    const snare = bb > 1 ? Math.exp(-(bb - 1) * 9) * 0.7 : 0;
    const sweep = 18 + 13 * (0.5 + 0.5 * Math.sin(t * 0.5));
    const bands: number[] = new Array(NB);
    for (let b = 0; b < NB; b++) {
      let v: number;
      if (b < 6) {
        v = kick * (1 - b / 8) + 0.1;
      } else if (b < 18) {
        v =
          0.15 +
          0.2 * Math.max(0, pnoise(b, t) - 0.4) +
          snare * Math.max(0, 1 - Math.abs(b - 9) / 6);
      } else {
        const d = Math.abs(b - sweep);
        v = 0.05 + 0.5 * Math.exp((-d * d) / 8) + 0.05 * Math.max(0, pnoise(b, t * 1.4) - 0.5);
      }
      bands[b] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
    return bands;
  }

  const startT = performance.now();
  // Monkey-patch nativeEngine.getBands to return the synthetic spectrum.
  // The rAF loop in VisualizerOverlay calls useSpectrum().read() → getBands() each frame.
  (nativeEngine as { getBands: () => number[] }).getBands = () => {
    const t = (performance.now() - startT) / 1000;
    return synth(t);
  };

  // Open the overlay with the requested preset
  useVisualizerStore.setState({ open: true, presetId: vizId });
}

function Surfaces() {
  // Every skin now runs on the generic slot-composed shell; the skin only supplies material.
  return (
    <>
      <TopBar />
      <main className="main">
        <DeckShell />
      </main>
      <TransportShell />
    </>
  );
}

// ?connect=1 — render the server-connect overlay (it lives OUTSIDE .app in the real
// app, so render it as a sibling here to verify it carries its own theme context).
const connectMode = Boolean(params.get("connect"));

// ?update=1 — preview the sidebar "Updates" panel in its "available" state.
const updateMode = Boolean(params.get("update"));
if (updateMode) {
  useUpdaterStore.setState({
    phase: "available",
    availableVersion: "0.4.28",
    releaseNotes:
      "Connecting to servers on your local network (macOS 15+). EKO now declares Local " +
      "Network usage, so macOS prompts to allow it — previously a signed build could be " +
      "silently blocked from reaching a Navidrome server by its LAN address.\n" +
      'Readable in-app update notes. The "Updates" panel now shows the release changelog.',
  });
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <div className="app" data-skin={skin} data-theme={theme} data-accent={accent}>
      {updateMode ? (
        <div style={{ maxWidth: 264, padding: 16, margin: "48px auto" }}>
          <UpdatePanel />
        </div>
      ) : vizMode ? (
        <VisualizerOverlay />
      ) : (
        <Surfaces />
      )}
    </div>
    {connectMode && <ConnectPanel />}
  </React.StrictMode>,
);
