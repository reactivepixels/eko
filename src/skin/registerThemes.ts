/**
 * Theme registration bootstrap (docs/skin-registry-plan.md §2.2).
 *
 * Explicit composition, NOT scattered import-time side effects, so registration order is
 * deterministic and debuggable. Porcelain registers first (it is the resolve fallback), then
 * Studio and Aether.
 *
 * Imported once for its side effect by `App.tsx`, before the first render, so the registry is
 * populated before `ThemeHost` resolves a theme.
 */
import { registerTheme, type ThemeDefinition } from "./registry";
import { PorcelainShell } from "../player/porcelain/PorcelainShell";
import { StudioShell } from "./studio/StudioShell";
import { AetherShell } from "./aether/AetherShell";

// Theme objects are built here at the composition boundary so the Shell files stay pure
// components (clean Fast-Refresh).
const themes: ThemeDefinition[] = [
  { id: "porcelain", label: "Porcelain", Shell: PorcelainShell },
  { id: "studio", label: "Studio", Shell: StudioShell },
  { id: "aether", label: "Aether", Shell: AetherShell },
];

themes.forEach(registerTheme);
