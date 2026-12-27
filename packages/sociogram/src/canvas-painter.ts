// Drawing without WebGPU: repeats on a 2D canvas what the engine worked out.
// Everything about how the graph looks is decided there (see `canvas.rs`).

import type { CanvasPicture, Sociogram } from "./wasm/sociogram_web.js";

/** The lists of a picture; see `Picture` in the engine. */
export type Picture = Pick<
  CanvasPicture,
  "background" | "runs" | "items" | "stamp_runs" | "stamp_items" | "new_stamps"
>;

/** Canvases that pictures copy from; the engine knows what is on them. */
export interface Sheets {
  /** The images of the nodes: square, with a cell for every one of them. */
  images?: HTMLCanvasElement;
  /** Shapes that many nodes share. */
  stamps?: CanvasRenderingContext2D;
}

const CIRCLE = 0;
const LINE = 1;
const IMAGE = 3;
const STAMP = 4;
/** Numbers per run: kind, count, how many to draw at once, line width, colour. */
const RUN = 8;
/** Side of an image on the sheet; `IMAGE_CELL` in the engine. */
const CELL = 64;
/** Side of the sheet of stamps; `ACROSS * STAMP_CELL` in the engine. */
const STAMPS_SIDE = 2048;
const FULL_TURN = 2 * Math.PI;

/** The colour that starts at `at` in a list of red, green, blue and alpha from 0 to 1. */
function css(list: Float32Array, at: number): string {
  const byte = (i: number): number => Math.round(Math.min(Math.max(list[at + i] as number, 0), 1) * 255);
  return `rgba(${byte(0)},${byte(1)},${byte(2)},${Math.min(list[at + 3] as number, 1)})`;
}

export function paintPicture(ctx: CanvasRenderingContext2D, picture: Picture, sheets: Sheets = {}): void {
  paintStamps(picture, sheets);
  ctx.fillStyle = css(picture.background, 0);
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  paintItems(ctx, picture.runs, picture.items, sheets);
}

function paintStamps(picture: Picture, sheets: Sheets): void {
  const runs = picture.stamp_runs;
  if (sheets.stamps === undefined) {
    if (runs.length === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = STAMPS_SIDE;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;
    sheets.stamps = ctx;
  } else if (picture.new_stamps) {
    sheets.stamps.clearRect(0, 0, STAMPS_SIDE, STAMPS_SIDE);
  }
  paintItems(sheets.stamps, runs, picture.stamp_items, {});
}

function paintItems(ctx: CanvasRenderingContext2D, runs: Float32Array, items: Float32Array, sheets: Sheets): void {
  let at = 0;

  const circle = (): void => {
    ctx.arc(items[at] as number, items[at + 1] as number, items[at + 2] as number, 0, FULL_TURN);
    at += 3;
  };
  // The outline of a polygon is closed by filling it.
  const points = (): void => {
    const end = at + 1 + 2 * (items[at] as number);
    ctx.moveTo(items[at + 1] as number, items[at + 2] as number);
    for (at += 3; at < end; at += 2) ctx.lineTo(items[at] as number, items[at + 1] as number);
  };
  const image = (): void => {
    const [x, y, r, slot] = items.subarray(at, at + 4) as unknown as [number, number, number, number];
    at += 4;
    const sheet = sheets.images;
    if (sheet === undefined) return;
    const cells = sheet.width / CELL;
    ctx.drawImage(sheet, (slot % cells) * CELL, Math.floor(slot / cells) * CELL, CELL, CELL, x - r, y - r, 2 * r, 2 * r);
  };
  const stamp = (): void => {
    const x = items[at] as number;
    const y = items[at + 1] as number;
    const r = items[at + 2] as number;
    const side = items[at + 5] as number;
    if (sheets.stamps !== undefined) {
      const from = sheets.stamps.canvas;
      ctx.drawImage(from, items[at + 3] as number, items[at + 4] as number, side, side, x - r, y - r, 2 * r, 2 * r);
    }
    at += 6;
  };

  for (let run = 0; run < runs.length; run += RUN) {
    const kind = runs[run] as number;
    const count = runs[run + 1] as number;
    const together = runs[run + 2] as number;
    if (kind === IMAGE || kind === STAMP) {
      const copy = kind === IMAGE ? image : stamp;
      ctx.globalAlpha = Math.min(runs[run + 7] as number, 1);
      for (let i = 0; i < count; i++) copy();
      ctx.globalAlpha = 1;
      continue;
    }
    if (kind === LINE) {
      ctx.lineWidth = runs[run + 3] as number;
      ctx.strokeStyle = css(runs, run + 4);
    } else {
      ctx.fillStyle = css(runs, run + 4);
    }
    const add = kind === CIRCLE ? circle : points;
    for (let i = 0; i < count; ) {
      ctx.beginPath();
      for (const end = Math.min(i + together, count); i < end; i++) add();
      if (kind === LINE) ctx.stroke();
      else ctx.fill();
    }
  }
}

const sheetsOf = new WeakMap<Sociogram, Sheets>();

/** The sheets of this view, with its new images put on them. */
function updatedSheets(engine: Sociogram): Sheets {
  let sheets = sheetsOf.get(engine);
  if (sheets === undefined) sheetsOf.set(engine, (sheets = {}));
  const images = engine.take_new_images();
  if (images === undefined) return sheets;
  try {
    const { cells, slots, rgba } = images;
    if (cells !== undefined) {
      const empty = document.createElement("canvas");
      empty.width = empty.height = cells * CELL;
      sheets.images = empty;
    }
    const sheet = sheets.images;
    const ctx = sheet?.getContext("2d");
    if (sheet === undefined || !ctx) return sheets;
    const size = CELL * CELL * 4;
    slots.forEach((slot, i) => {
      const across = sheet.width / CELL;
      const pixels = new ImageData(new Uint8ClampedArray(rgba.subarray(i * size, (i + 1) * size)), CELL);
      ctx.putImageData(pixels, (slot % across) * CELL, Math.floor(slot / across) * CELL);
    });
    return sheets;
  } finally {
    images.free();
  }
}

function paintAndFree(ctx: CanvasRenderingContext2D, engine: Sociogram, picture: CanvasPicture): void {
  try {
    paintPicture(ctx, picture, updatedSheets(engine));
  } finally {
    picture.free();
  }
}

/** Draws the engine's current picture on `canvas`. */
export function canvasPainter(canvas: HTMLCanvasElement): (engine: Sociogram) => void {
  // Opaque, like the picture of the GPU, which also makes it cheaper to show.
  const ctx = canvas.getContext("2d", { alpha: false });
  if (ctx === null) throw new Error("the canvas is already used in another way, so nothing can be drawn on it");
  return (engine) => paintAndFree(ctx, engine, engine.picture());
}

/** The current view as a canvas of its own, `scale` times larger. */
export function scaledCanvas(engine: Sociogram, scale: number, width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("2D canvas is unavailable");
  paintAndFree(ctx, engine, engine.scaled_picture(scale));
  return ctx;
}
