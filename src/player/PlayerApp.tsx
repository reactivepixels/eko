import { useUiStore } from "../store/useUiStore";
import { useNativeMenu } from "../hooks/useNativeMenu";
import { VisualizerOverlay } from "./visualizer/VisualizerOverlay";
import { useSleepTimerMenu } from "../hooks/useSleepTimerMenu";
import { ThemeHost } from "./ThemeHost";
import "./neu.css";

/**
 * PlayerApp — the themed shell wrapper.
 *
 * ONE app, themed. `data-theme` (light/dark), `data-accent` and `data-skin` are stamped on
 * `.app`; the active skin's Shell is rendered by `ThemeHost`, which resolves it from the theme
 * registry (src/skin/registry.ts). Porcelain, Studio and Aether are all registered themes, so
 * there is no per-skin switch here.
 *
 * The GPU visualizer overlay (Galaxy, Cymatics, Murmuration) reads the shared
 * useVisualizerStore, so the open/close toggle in TopBar and the native "Visualizer" menu
 * stay in sync.
 */
export function PlayerApp() {
  const theme = useUiStore((s) => s.theme);
  const accent = useUiStore((s) => s.accent);
  const skin = useUiStore((s) => s.skin);
  useNativeMenu(); // Bridges the native "Skins" menu ↔ the UI store.
  useSleepTimerMenu(); // Bridges the native "Controls ▸ Sleep Timer" menu ↔ the player store.

  return (
    <div className="app" data-theme={theme} data-accent={accent} data-skin={skin}>
      <ThemeHost />
      <VisualizerOverlay />
    </div>
  );
}
