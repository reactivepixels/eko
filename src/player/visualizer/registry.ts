/**
 * Visualizer registry: Galaxy, Cymatics and Murmuration.
 * The overlay + native menu pick from this array by `id`. Galaxy is the default.
 */

import type { VisualizerDef } from "./types";
import { galaxy } from "./galaxy";
import { cymatics } from "./cymatics";
import { murmuration } from "./murmuration";

export const visualizers: VisualizerDef[] = [galaxy, cymatics, murmuration];
