// Graphs in space (three dimensions), in their own base class so the view file
// stays small. Angles are degrees here and radians in the engine.

import { CameraMethods, DEGREES, durationOf, finite, orbitOf, paddingOf } from "./camera.js";
import type { CameraMoveOptions, FitViewOptions, Orbit } from "./camera.js";
import { reducedMotion } from "./motion.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** Length of the change between the plane and space when none is given, in milliseconds. */
export const DIMENSIONS_MS = 800;
/** Degrees. */
const FIELD_OF_VIEW = { least: 10, most: 120 };

export type Dimensions = 2 | 3;

/** How a graph in space looks. */
export interface SpaceOptions {
  /** `"sphere"` (default) shades the nodes, `"flat"` draws discs. */
  shading?: "sphere" | "flat";
  /** How far what is at the back fades into the background, from 0 (not at all) to 1. Default `0.7`. */
  depthFade?: number;
  /** Vertical field of view in degrees, 10 to 120: small is like a telephoto lens, large like a wide one. Default `45`. */
  fieldOfView?: number;
}

const KEYS = ["shading", "depthFade", "fieldOfView"];

export function spaceOptionsOf(engine: Sociogram): Required<SpaceOptions> {
  const [spheres = 1, depthFade = 0, fov = 0] = engine.space_look();
  const rounded = (value: number): number => Math.round(value * 1e4) / 1e4; // the engine has less precise numbers
  return { shading: spheres === 1 ? "sphere" : "flat", depthFade: rounded(depthFade), fieldOfView: rounded(fov * DEGREES) };
}

/** Throws `RangeError`, changing nothing, on a bad value or unknown key. */
export function applySpaceOptions(engine: Sociogram, patch: SpaceOptions): void {
  if (typeof patch !== "object" || patch === null) throw new RangeError("space options must be an object");
  for (const key of Object.keys(patch)) {
    if (!KEYS.includes(key)) throw new RangeError(`unknown space option "${key}"`);
  }
  const now = spaceOptionsOf(engine);
  const { shading = now.shading, depthFade = now.depthFade, fieldOfView = now.fieldOfView } = patch;
  if (shading !== "sphere" && shading !== "flat") throw new RangeError(`unknown shading "${String(shading)}"`);
  if (!(depthFade >= 0 && depthFade <= 1)) throw new RangeError("depthFade must be from 0 to 1");
  if (!(fieldOfView >= FIELD_OF_VIEW.least && fieldOfView <= FIELD_OF_VIEW.most)) {
    throw new RangeError(`fieldOfView must be from ${FIELD_OF_VIEW.least} to ${FIELD_OF_VIEW.most} degrees`);
  }
  engine.set_space_look(shading === "sphere", depthFade, fieldOfView / DEGREES);
}

/** Without WebGPU the graph stays in the plane, which only the developer is told. */
export function applyDimensions(engine: Sociogram, dimensions: Dimensions, durationMs: number): void {
  if (dimensions !== 2 && dimensions !== 3) throw new RangeError("dimensions must be 2 or 3");
  if (dimensions === 3 && !engine.on_gpu()) {
    console.warn("sociogram: three dimensions need WebGPU; the graph is shown in two");
    return;
  }
  engine.set_dimensions(dimensions, durationMs);
}

export abstract class SpaceMethods extends CameraMethods {
  /** Stop a drag or an area selection. */
  protected abstract cancelGesture(): void;

  /** 3 while the graph is in space, otherwise 2. */
  get dimensions(): Dimensions {
    return this.cameraEngine().dimensions() === 3 ? 3 : 2;
  }

  /**
   * Show the graph in the plane (2) or in space (3), with an animation (`800`
   * ms, or none for users who asked for less motion). The layout then settles
   * in the new dimension. In space, dragging turns the graph and dragging with
   * Shift pans. Without WebGPU the graph stays in the plane.
   */
  setDimensions(dimensions: Dimensions, options?: CameraMoveOptions): void {
    const engine = this.cameraEngine();
    const ms = durationOf(options, reducedMotion() ? 0 : DIMENSIONS_MS);
    this.cancelGesture();
    applyDimensions(engine, dimensions, ms);
  }

  /** From where the graph is seen, or `undefined` in the plane. */
  getOrbit(): Orbit | undefined {
    const [, , , , yaw, pitch] = this.cameraEngine().camera();
    return yaw === undefined || pitch === undefined ? undefined : orbitOf(yaw, pitch);
  }

  /** Look from these angles; one left out stays. Does nothing in the plane. */
  setOrbit(orbit: Partial<Orbit>, options?: CameraMoveOptions): void {
    const now = this.getOrbit() ?? { yaw: 0, pitch: 0 };
    const yaw = finite(orbit.yaw ?? now.yaw, "yaw");
    const pitch = finite(orbit.pitch ?? now.pitch, "pitch");
    if (Math.abs(pitch) > 90.001) throw new RangeError("pitch must be from -90 to 90 degrees");
    this.cameraEngine().set_orbit((yaw % 360) / DEGREES, pitch / DEGREES, durationOf(options));
  }

  /** Fit every node into the view, in space from the angles it is first seen from. */
  resetView(options?: FitViewOptions): void {
    this.cameraEngine().start_view(durationOf(options), paddingOf(options));
  }

  /** Change how graphs in space look. Throws `RangeError`, changing nothing, on a bad value. */
  setSpaceOptions(patch: SpaceOptions): void {
    applySpaceOptions(this.cameraEngine(), patch);
  }

  getSpaceOptions(): Required<SpaceOptions> {
    return spaceOptionsOf(this.cameraEngine());
  }
}
