// Creating the engine for a canvas and applying the create-time options of
// `SociogramView`. Bad options throw `RangeError` and free the engine again.

import { canvasPainter } from "./canvas-painter.js";
import { WebGpuUnsupportedError } from "./errors.js";
import { resolveKeyboard } from "./keyboard.js";
import { linkClickCode } from "./link-click.js";
import { DEFAULT_LABEL_OPTIONS, resolveLabelOptions } from "./labels.js";
import { DEFAULT_LINK_HOVER, linkOptionsFromArray, linkOptionsToArray, mergeLinkHover, mergeLinkOptions, splitLinkOptions } from "./link-options.js";
import { resolveCpuLimit } from "./renderer.js";
import type { GraphSize, Renderer } from "./renderer.js";
import { clampSide } from "./resize.js";
import { mergeSettings, settingsFromArray, settingsToArray } from "./simulation.js";
import { applyDimensions, applySpaceOptions } from "./space-methods.js";
import type { SociogramOptions } from "./types.js";
import { Sociogram } from "./wasm/sociogram_web.js";

function applyCreateOptions(engine: Sociogram, options: SociogramOptions): void {
  const heat = options.dragHeat ?? 0.3;
  if (!Number.isFinite(heat) || heat < 0 || heat > 1) throw new RangeError("dragHeat must be between 0 and 1");
  engine.set_drag_heat(heat);
  engine.set_dim_unselected(options.dimUnselected ?? true);
  engine.set_link_click_selection(linkClickCode(options.selectLinkOnClick ?? true));
  if (options.simulationEnabled !== undefined) engine.set_simulation_enabled(options.simulationEnabled ? 1 : 2);
  if (options.layout !== undefined) {
    const merged = mergeSettings(settingsFromArray(engine.layout_settings()), options.layout);
    engine.set_layout_settings(settingsToArray(merged));
  }
  if (options.links !== undefined) {
    // The look goes to the engine now; the hover part is checked now and applied by the view.
    const { look, hover } = splitLinkOptions(options.links);
    mergeLinkHover(DEFAULT_LINK_HOVER, hover);
    engine.set_link_look(linkOptionsToArray(mergeLinkOptions(linkOptionsFromArray(engine.link_look()), look)));
  }
  if (options.space !== undefined) applySpaceOptions(engine, options.space);
  if (options.dimensions !== undefined) applyDimensions(engine, options.dimensions, 0);
  // Fail now, not after the view exists.
  resolveLabelOptions(DEFAULT_LABEL_OPTIONS, options.labels);
  resolveKeyboard(options.keyboard);
}

/** An engine and what else it takes to show its pictures. */
export interface Engine {
  engine: Sociogram;
  /** Without WebGPU: draws the engine's current picture on the canvas. */
  paint?: (engine: Sociogram) => void;
  /** Without WebGPU: the largest graph it takes. */
  cpuLimit?: GraphSize;
}

/** The WebAssembly module must be loaded. Rejects with `WebGpuUnsupportedError` when the GPU cannot be used. */
export async function createEngine(canvas: HTMLCanvasElement, renderer: Renderer, options: SociogramOptions): Promise<Engine> {
  const cpuLimit = resolveCpuLimit(options.cpuLimit);
  // Size the drawing buffer before the surface is created, so the first
  // frame is already at device resolution.
  const ratio = Math.min(options.maxPixelRatio ?? Infinity, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  canvas.width = clampSide(rect.width * ratio);
  canvas.height = clampSide(rect.height * ratio);
  const made: Engine = renderer === "cpu" ? createOnCpu(canvas, cpuLimit) : { engine: await createOnGpu(canvas) };
  const { engine } = made;
  try {
    applyCreateOptions(engine, options);
  } catch (e) {
    engine.free();
    throw e;
  }
  return made;
}

async function createOnGpu(canvas: HTMLCanvasElement): Promise<Sociogram> {
  try {
    return await Sociogram.create(canvas);
  } catch (e) {
    throw new WebGpuUnsupportedError(e instanceof Error ? e.message : String(e));
  }
}

function createOnCpu(canvas: HTMLCanvasElement, cpuLimit: GraphSize | undefined): Engine {
  const paint = canvasPainter(canvas);
  const engine = Sociogram.create_on_cpu(canvas.width, canvas.height);
  if (cpuLimit === undefined) return { engine, paint };
  engine.set_size_limit(cpuLimit.nodes, cpuLimit.links);
  return { engine, paint, cpuLimit };
}
