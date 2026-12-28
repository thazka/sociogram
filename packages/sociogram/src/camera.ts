// The camera methods of `SociogramView`, kept in their own base class so the
// view file stays small: animated fits, zoom and coordinate conversion. The public numbers are CSS pixels (like `nodeScreenPosition`),
// the engine works in drawing-buffer pixels; `ratio` converts between them.
// Bad input throws `RangeError` before the engine is touched.

import { toIndices } from "./indices.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** Animation length when none is given, in milliseconds. */
export const DEFAULT_DURATION_MS = 250;
/** Free space around a fitted view when none is given, as a fraction of the viewport. */
export const DEFAULT_PADDING = 0.1;
/** Longest animation accepted, in milliseconds (the engine enforces the same limit). */
export const MAX_DURATION_MS = 60_000;

export interface CameraMoveOptions {
  /** Milliseconds. `0` jumps at once. Default `250`. */
  duration?: number;
}

export interface FitViewOptions extends CameraMoveOptions {
  /**
   * Free space kept on each side, as a fraction of the viewport width or
   * height: `0` fills the view, `0.1` (default) leaves 10%. Below `0.5`.
   */
  padding?: number;
}

export interface ZoomToNodeOptions extends CameraMoveOptions {
  /** Zoom to end at (see {@link SociogramView.getZoom}). Default: keep the current zoom. */
  zoom?: number;
}

/** The camera moved: the world point in the middle of the view and the zoom. */
export interface CameraChange {
  x: number;
  y: number;
  /** CSS pixels per world unit. */
  zoom: number;
  /** Only in space (see `setDimensions`): the third coordinate, and the angles of {@link Orbit}. */
  z?: number;
  yaw?: number;
  pitch?: number;
}

/** From where a graph in space is seen, in degrees. Both 0: from the front, like in the plane. */
export interface Orbit {
  /** The way around, -180 to 180: positive looks from the right. */
  yaw: number;
  /** The way up, from -90 (from below) to 90 (from above). */
  pitch: number;
}

/** What one number of the engine's angles, which are in radians, is in degrees. */
export const DEGREES = 180 / Math.PI;

/** The engine's angles in degrees, `yaw` from -180 to 180. */
export function orbitOf(yaw: number, pitch: number): Orbit {
  return { yaw: (yaw - Math.round(yaw / (2 * Math.PI)) * 2 * Math.PI) * DEGREES, pitch: pitch * DEGREES };
}

export function durationOf(options: CameraMoveOptions | undefined, unset = DEFAULT_DURATION_MS): number {
  const value = options?.duration ?? unset;
  if (!Number.isFinite(value) || value < 0 || value > MAX_DURATION_MS) {
    throw new RangeError(`duration must be between 0 and ${MAX_DURATION_MS} milliseconds`);
  }
  return value;
}

export function paddingOf(options: FitViewOptions | undefined): number {
  const value = options?.padding ?? DEFAULT_PADDING;
  if (!Number.isFinite(value) || value < 0 || value >= 0.5) {
    throw new RangeError("padding must be at least 0 and less than 0.5");
  }
  return value;
}

function positive(value: number, what: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${what} must be a positive number`);
  return value;
}

export function finite(value: number, what: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${what} must be a finite number`);
  return value;
}

/** A point of the engine: two numbers, in space three. */
export function worldPoint(p: ArrayLike<number>): { x: number; y: number; z?: number } {
  const point = { x: p[0] as number, y: p[1] as number };
  return p.length > 2 ? { ...point, z: p[2] as number } : point;
}

export abstract class CameraMethods {
  #last = "";
  #seen = "";

  /** The engine; throws when the view was destroyed. */
  protected abstract cameraEngine(): Sociogram;
  /** Drawing-buffer pixels per CSS pixel. */
  protected abstract cameraRatio(): number;

  /** Fit every node into the view with an animation. See {@link FitViewOptions}. */
  fitView(options?: FitViewOptions): void {
    this.cameraEngine().fit_view(durationOf(options), paddingOf(options));
  }

  /** Fit these nodes. Throws `RangeError` for an empty list or an unknown index. */
  fitViewToNodes(indices: ArrayLike<number>, options?: FitViewOptions): void {
    const engine = this.cameraEngine();
    const list = toIndices(indices, engine.node_count());
    if (list.length === 0) throw new RangeError("fitViewToNodes: give at least one node");
    engine.fit_view_nodes(list, durationOf(options), paddingOf(options));
  }

  /** Fit these world points, flat `[x0, y0, x1, y1, ...]`; in space those of the plane `z = 0`. */
  fitViewToPoints(coordinates: ArrayLike<number>, options?: FitViewOptions): void {
    if (coordinates.length === 0 || coordinates.length % 2 !== 0) {
      throw new RangeError("fitViewToPoints: give x, y pairs (at least one)");
    }
    const xy = Float32Array.from(coordinates);
    if (xy.some((v) => !Number.isFinite(v))) throw new RangeError("fitViewToPoints: coordinates must be finite numbers");
    this.cameraEngine().fit_view_points(xy, durationOf(options), paddingOf(options));
  }

  /** Centre a node, keeping the zoom unless `options.zoom` is given. In space the camera then circles around it. */
  zoomToNode(index: number, options?: ZoomToNodeOptions): void {
    const engine = this.cameraEngine();
    const [node] = toIndices([index], engine.node_count());
    const zoom = options?.zoom === undefined ? -1 : positive(options.zoom, "zoom") * this.cameraRatio();
    engine.zoom_to_node(node as number, durationOf(options), zoom);
  }

  /** Zoom around the middle of the view; `zoom` is CSS pixels per world unit. */
  setZoom(zoom: number, options?: CameraMoveOptions): void {
    this.cameraEngine().set_zoom(positive(zoom, "zoom") * this.cameraRatio(), durationOf(options));
  }

  /** CSS pixels per world unit. */
  getZoom(): number {
    return (this.cameraEngine().camera()[2] ?? 1) / this.cameraRatio();
  }

  /**
   * CSS pixels from the top-left of the canvas to a world point. `z` counts only
   * in space, where a point behind the camera gives `NaN`.
   */
  worldToScreen(x: number, y: number, z = 0): { x: number; y: number } {
    const [sx = Number.NaN, sy = Number.NaN] = this.cameraEngine().world_to_screen(finite(x, "x"), finite(y, "y"), finite(z, "z"));
    const ratio = this.cameraRatio();
    return { x: sx / ratio, y: sy / ratio };
  }

  /**
   * The world point under a position in CSS pixels from the top-left of the
   * canvas. In space, with `z`, the one as far away as the middle of the view.
   */
  screenToWorld(x: number, y: number): { x: number; y: number; z?: number } {
    const ratio = this.cameraRatio();
    const p = this.cameraEngine().screen_to_world(finite(x, "x") * ratio, finite(y, "y") * ratio);
    return worldPoint(p);
  }

  /** How long a world distance is on screen, in CSS pixels; in space, in the middle of the view. */
  worldToScreenRadius(radius: number): number {
    return finite(radius, "radius") * this.getZoom();
  }

  /** Whether the camera moved since this was last asked. */
  protected cameraMoved(): boolean {
    const now = String(this.cameraEngine().camera());
    if (now === this.#seen) return false;
    this.#seen = now;
    return true;
  }

  /** The camera when it differs from the last one reported, otherwise `undefined`. */
  protected nextCameraChange(): CameraChange | undefined {
    const camera = this.cameraEngine().camera();
    const [x, y, zoom, z, yaw, pitch] = camera;
    if (x === undefined || y === undefined || zoom === undefined) return undefined;
    const now = String(camera);
    if (now === this.#last) return undefined;
    this.#last = now;
    const change: CameraChange = { x, y, zoom: zoom / this.cameraRatio() };
    if (z === undefined || yaw === undefined || pitch === undefined) return change;
    return { ...change, z, ...orbitOf(yaw, pitch) };
  }
}
