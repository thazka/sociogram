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
}

function duration(options: CameraMoveOptions | undefined): number {
  const value = options?.duration ?? DEFAULT_DURATION_MS;
  if (!Number.isFinite(value) || value < 0 || value > MAX_DURATION_MS) {
    throw new RangeError(`duration must be between 0 and ${MAX_DURATION_MS} milliseconds`);
  }
  return value;
}

function padding(options: FitViewOptions | undefined): number {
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

function finite(value: number, what: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${what} must be a finite number`);
  return value;
}

export abstract class CameraMethods {
  #last: CameraChange | undefined;
  #seen = "";

  /** The engine; throws when the view was destroyed. */
  protected abstract cameraEngine(): Sociogram;
  /** Drawing-buffer pixels per CSS pixel. */
  protected abstract cameraRatio(): number;

  /** Fit every node into the view with an animation. See {@link FitViewOptions}. */
  fitView(options?: FitViewOptions): void {
    this.cameraEngine().fit_view(duration(options), padding(options));
  }

  /** Fit these nodes. Throws `RangeError` for an empty list or an unknown index. */
  fitViewToNodes(indices: ArrayLike<number>, options?: FitViewOptions): void {
    const engine = this.cameraEngine();
    const list = toIndices(indices, engine.node_count());
    if (list.length === 0) throw new RangeError("fitViewToNodes: give at least one node");
    engine.fit_view_nodes(list, duration(options), padding(options));
  }

  /** Fit these world points, flat `[x0, y0, x1, y1, ...]`. */
  fitViewToPoints(coordinates: ArrayLike<number>, options?: FitViewOptions): void {
    if (coordinates.length === 0 || coordinates.length % 2 !== 0) {
      throw new RangeError("fitViewToPoints: give x, y pairs (at least one)");
    }
    const xy = Float32Array.from(coordinates);
    if (xy.some((v) => !Number.isFinite(v))) throw new RangeError("fitViewToPoints: coordinates must be finite numbers");
    this.cameraEngine().fit_view_points(xy, duration(options), padding(options));
  }

  /** Centre a node, keeping the zoom unless `options.zoom` is given. */
  zoomToNode(index: number, options?: ZoomToNodeOptions): void {
    const engine = this.cameraEngine();
    const [node] = toIndices([index], engine.node_count());
    const zoom = options?.zoom === undefined ? -1 : positive(options.zoom, "zoom") * this.cameraRatio();
    engine.zoom_to_node(node as number, duration(options), zoom);
  }

  /** Zoom around the middle of the view; `zoom` is CSS pixels per world unit. */
  setZoom(zoom: number, options?: CameraMoveOptions): void {
    this.cameraEngine().set_zoom(positive(zoom, "zoom") * this.cameraRatio(), duration(options));
  }

  /** CSS pixels per world unit. */
  getZoom(): number {
    return (this.cameraEngine().camera()[2] ?? 1) / this.cameraRatio();
  }

  /** CSS pixels from the top-left of the canvas to a world point. */
  worldToScreen(x: number, y: number): { x: number; y: number } {
    const p = this.cameraEngine().world_to_screen(finite(x, "x"), finite(y, "y"));
    const ratio = this.cameraRatio();
    return { x: (p[0] as number) / ratio, y: (p[1] as number) / ratio };
  }

  /** The world point under a position in CSS pixels from the top-left of the canvas. */
  screenToWorld(x: number, y: number): { x: number; y: number } {
    const ratio = this.cameraRatio();
    const p = this.cameraEngine().screen_to_world(finite(x, "x") * ratio, finite(y, "y") * ratio);
    return { x: p[0] as number, y: p[1] as number };
  }

  /** How long a world distance is on screen, in CSS pixels. */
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
    const [x, y, z] = this.cameraEngine().camera();
    if (x === undefined || y === undefined || z === undefined) return undefined;
    const last = this.#last;
    if (last !== undefined && last.x === x && last.y === y && last.zoom === z) return undefined;
    this.#last = { x, y, zoom: z };
    return { x, y, zoom: z / this.cameraRatio() };
  }
}
