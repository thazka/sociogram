// Applies the create-time options of `SociogramView` to a fresh engine. Throws
// (`RangeError` for bad values) without freeing the engine: the caller does.

import { mergeSettings, settingsFromArray, settingsToArray } from "./simulation.js";
import type { SociogramOptions } from "./types.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

export function applyCreateOptions(engine: Sociogram, options: SociogramOptions): void {
  const heat = options.dragHeat ?? 0.3;
  if (!Number.isFinite(heat) || heat < 0 || heat > 1) throw new RangeError("dragHeat must be between 0 and 1");
  engine.set_drag_heat(heat);
  engine.set_dim_unselected(options.dimUnselected ?? true);
  if (options.simulationEnabled !== undefined) engine.set_simulation_enabled(options.simulationEnabled ? 1 : 2);
  if (options.layout !== undefined) {
    const merged = mergeSettings(settingsFromArray(engine.layout_settings()), options.layout);
    engine.set_layout_settings(settingsToArray(merged));
  }
}
