// Node images: which picture every node gets (a plan for the engine), and the
// download of those pictures. Pictures arrive one at a time; a newer request
// or new data cancels the older one.

import { SHAPE_NAMES } from "./node-shapes.js";

/** Side of a picture as the engine wants it, in pixels. */
export const IMAGE_CELL = 64;
/** Most different pictures shown at once. */
export const MAX_IMAGES = 4096;
/** Downloads running at the same time. */
export const IMAGE_CONCURRENCY = 8;

export type ImageFit = "cover" | "contain";

export interface NodeImageSpec {
  /** One image URL per node (`data:` URLs work); anything else means no image. */
  values?: ArrayLike<unknown>;
  /** URL from a value. Return nothing for no image. */
  fn?: (value: unknown, index: number) => string | null | undefined;
  /** Radius of images in pixels at zoom 1, like node sizes. Default: the size of the node. */
  size?: number;
  /** One radius per node; wins over `size` where it is a positive number. */
  sizes?: ArrayLike<unknown>;
  /**
   * `"cover"` fills the circle and cuts the edges (faces), `"contain"` shows the
   * whole picture on white (logos). Default `"auto"`: `contain` for
   * organization and media nodes, `cover` otherwise.
   */
  fit?: ImageFit | "auto";
  /** Ring in the node colour around the picture, as a fraction of the radius, 0 to 0.9. Default `0.16`. */
  ring?: number;
  /** Show the type icon in the corner of large pictures of person, organization and media nodes. Default `true`. */
  badge?: boolean;
  /** Hide the node's shape behind a loaded picture. Default `true`. */
  hideShape?: boolean;
}

export interface ImageItem {
  url: string;
  fit: ImageFit;
}

export interface ImagePlan {
  /** Atlas slot per node, -1 for none. */
  slots: Int32Array;
  /** Picture radius per node, 0 for the node size. */
  radii: Float32Array;
  /** What goes into each slot. */
  items: ImageItem[];
  ring: number;
  badge: boolean;
  hideShape: boolean;
  /** Nodes left without a picture because there are more than `MAX_IMAGES` different ones. */
  skipped: number;
}

const KEYS = ["values", "fn", "size", "sizes", "fit", "ring", "badge", "hideShape"];
const LOGOS = new Set<number>([SHAPE_NAMES.indexOf("organization"), SHAPE_NAMES.indexOf("media")]);

function size(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** `shapes` are the current node shapes (none: all circles). Throws `RangeError` for bad options. */
export function planNodeImages(spec: NodeImageSpec, count: number, shapes: Uint8Array | undefined): ImagePlan {
  if (typeof spec !== "object" || spec === null) throw new RangeError("expected an object with image options");
  for (const key of Object.keys(spec)) {
    if (!KEYS.includes(key)) throw new RangeError(`unknown option "${key}"`);
  }
  if (spec.values === undefined && spec.fn === undefined) throw new RangeError("images need values or fn");
  for (const [name, list] of [["values", spec.values], ["sizes", spec.sizes]] as const) {
    if (list !== undefined && list.length !== count) {
      throw new RangeError(`${name} must have one entry per node (${count} expected, got ${list.length})`);
    }
  }
  if (spec.size !== undefined && size(spec.size) === undefined) throw new RangeError("size must be a positive number");
  const fit = spec.fit ?? "auto";
  if (fit !== "auto" && fit !== "cover" && fit !== "contain") throw new RangeError('fit must be "auto", "cover" or "contain"');
  const ring = spec.ring ?? 0.16;
  if (!Number.isFinite(ring) || ring < 0 || ring > 0.9) throw new RangeError("ring must be from 0 to 0.9");
  for (const key of ["badge", "hideShape"] as const) {
    if (spec[key] !== undefined && typeof spec[key] !== "boolean") throw new RangeError(`${key} must be true or false`);
  }
  const slots = new Int32Array(count).fill(-1);
  const radii = new Float32Array(count);
  const items: ImageItem[] = [];
  const taken = new Map<string, number>();
  let skipped = 0;
  for (let i = 0; i < count; i++) {
    const url = spec.fn === undefined ? spec.values?.[i] : spec.fn(spec.values?.[i], i);
    if (typeof url !== "string" || url === "") continue;
    const how: ImageFit = fit === "auto" ? (LOGOS.has(shapes?.[i] ?? 0) ? "contain" : "cover") : fit;
    const key = `${how} ${url}`;
    let slot = taken.get(key);
    if (slot === undefined) {
      if (items.length === MAX_IMAGES) {
        skipped++;
        continue;
      }
      slot = items.length;
      items.push({ url, fit: how });
      taken.set(key, slot);
    }
    slots[i] = slot;
    radii[i] = size(spec.sizes?.[i]) ?? spec.size ?? 0;
  }
  return { slots, radii, items, ring, badge: spec.badge ?? true, hideShape: spec.hideShape ?? true, skipped };
}

/** Turns a URL into an `IMAGE_CELL` square of RGBA pixels. */
export type Rasterize = (item: ImageItem, signal: AbortSignal) => Promise<Uint8Array>;

/** Where a picture of `width` by `height` goes in the cell. */
export function placement(width: number, height: number, fit: ImageFit): { x: number; y: number; w: number; h: number } {
  const w0 = width > 0 ? width : IMAGE_CELL;
  const h0 = height > 0 ? height : IMAGE_CELL;
  // A contained logo stays inside the circle that is cut out of the cell.
  const room = IMAGE_CELL * 0.72;
  const scale = fit === "cover" ? Math.max(IMAGE_CELL / w0, IMAGE_CELL / h0) : Math.min(room / w0, room / h0);
  const w = w0 * scale;
  const h = h0 * scale;
  return { x: (IMAGE_CELL - w) / 2, y: (IMAGE_CELL - h) / 2, w, h };
}

/** Load through an image element (which also reads SVG), without credentials, and draw into the cell. */
export const browserRasterize: Rasterize = async (item, signal) => {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  const stop = (): void => void (image.src = "");
  signal.addEventListener("abort", stop, { once: true });
  try {
    image.src = item.url;
    await image.decode();
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = IMAGE_CELL;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx === null) throw new Error("2D canvas is unavailable");
    if (item.fit === "contain") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, IMAGE_CELL, IMAGE_CELL);
    }
    ctx.imageSmoothingQuality = "high";
    const at = placement(image.naturalWidth, image.naturalHeight, item.fit);
    ctx.drawImage(image, at.x, at.y, at.w, at.h);
    return new Uint8Array(ctx.getImageData(0, 0, IMAGE_CELL, IMAGE_CELL).data.buffer);
  } finally {
    signal.removeEventListener("abort", stop);
  }
};

export interface ImageLoad {
  /** Resolves when every picture has arrived or failed, or the load was cancelled. */
  done: Promise<void>;
  cancel(): void;
}

/** Fetch every item, a few at a time. Nothing is reported after `cancel`. */
export function loadImages(
  items: readonly ImageItem[],
  rasterize: Rasterize,
  arrived: (slot: number, pixels: Uint8Array) => void,
  failed: (url: string, error: Error) => void,
): ImageLoad {
  const abort = new AbortController();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!abort.signal.aborted && next < items.length) {
      const slot = next++;
      const item = items[slot] as ImageItem;
      try {
        const pixels = await rasterize(item, abort.signal);
        if (!abort.signal.aborted) arrived(slot, pixels);
      } catch (e) {
        if (!abort.signal.aborted) failed(item.url, e instanceof Error ? e : new Error(String(e)));
      }
    }
  };
  const done = Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, items.length) }, worker)).then(() => {});
  return { done, cancel: () => abort.abort() };
}
