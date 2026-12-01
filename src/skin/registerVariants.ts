/**
 * Variant registration bootstrap (docs/component-variants-plan.md §7 Phase A).
 *
 * Explicit composition: every variant (Porcelain, Studio, Aether) is built here. Variant objects
 * are assembled at this boundary so the variant component files stay pure components (clean
 * Fast-Refresh). Imported once for its side effect by App.tsx, before first render.
 */
import { registerVariant, type VariantDefinition } from "./variants";
import {
  PorcelainVolume,
  PorcelainEq,
  PorcelainSpectrum,
  PorcelainTransport,
  PorcelainSeek,
} from "../player/variants/porcelain";
import { Meter } from "../player/Meter";
import { MiniEq } from "../player/MiniEq";
import {
  StudioVolume,
  StudioEq,
  StudioSpectrum,
  StudioTransportControls,
  StudioSeek,
} from "./studio/variants";
import {
  AetherVolume,
  AetherEq,
  AetherSpectrum,
  AetherTransport,
  AetherSeek,
} from "./aether/aether";

const variants: VariantDefinition[] = [
  {
    id: "porcelainVolume",
    slot: "volume",
    label: "Porcelain · Dial",
    Component: PorcelainVolume,
  },
  {
    id: "porcelainEq",
    slot: "eq",
    label: "Porcelain · Faders",
    Component: PorcelainEq,
  },
  {
    id: "porcelainSpectrum",
    slot: "spectrum",
    label: "Porcelain · Spectrum",
    Component: PorcelainSpectrum,
  },
  {
    id: "porcelainTransport",
    slot: "transport",
    label: "Porcelain · Buttons",
    Component: PorcelainTransport,
  },
  {
    id: "porcelainSeek",
    slot: "seek",
    label: "Porcelain · Seek",
    Component: PorcelainSeek,
  },
  // The level meter is ONE unified design for every theme (material from tokens) — a single shared
  // variant fills the meter slot across all presets.
  { id: "meter", slot: "meter", label: "Segmented LED", Component: Meter },
  // Alternative meter: the dot-matrix "mini EQ" spectrum (from the UI kits).
  { id: "miniEq", slot: "meter", label: "Mini EQ", Component: MiniEq },
  // Studio: flat-matte arc-gauge / puck (meter = shared "meter" variant)
  { id: "studioVolume", slot: "volume", label: "Studio · Arc knob", Component: StudioVolume },
  { id: "studioEq", slot: "eq", label: "Studio · Arc knobs", Component: StudioEq },
  { id: "studioSpectrum", slot: "spectrum", label: "Studio · Spectrum", Component: StudioSpectrum },
  {
    id: "studioTransport",
    slot: "transport",
    label: "Studio · Pucks",
    Component: StudioTransportControls,
  },
  { id: "studioSeek", slot: "seek", label: "Studio · Slot", Component: StudioSeek },
  // Aether: soft neumorphic, reserved accent
  { id: "aetherVolume", slot: "volume", label: "Aether · Ticked knob", Component: AetherVolume },
  { id: "aetherEq", slot: "eq", label: "Aether · Faders", Component: AetherEq },
  { id: "aetherSpectrum", slot: "spectrum", label: "Aether · Spectrum", Component: AetherSpectrum },
  {
    id: "aetherTransport",
    slot: "transport",
    label: "Aether · Round buttons",
    Component: AetherTransport,
  },
  { id: "aetherSeek", slot: "seek", label: "Aether · Seek", Component: AetherSeek },
];

variants.forEach(registerVariant);
