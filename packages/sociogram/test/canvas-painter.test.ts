import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasPainter, paintPicture } from "../src/canvas-painter.js";
import type { Picture } from "../src/canvas-painter.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

/** A 2D context that writes down what it is told. */
function recorder() {
  const log: string[] = [];
  let path: string[] = [];
  const ctx = {
    canvas: { width: 30, height: 20 },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    globalAlpha: 1,
    fillRect: (...a: number[]) => void log.push(`rect ${a.join(",")} ${ctx.fillStyle}`),
    beginPath: () => void (path = []),
    moveTo: (x: number, y: number) => void path.push(`${x},${y}`),
    lineTo: (x: number, y: number) => void path.push(`-${x},${y}`),
    arc: (x: number, y: number, r: number, from: number, to: number) =>
      void path.push(`${x},${y} r${r}${to - from === 2 * Math.PI ? "" : " not a circle"}`),
    stroke: () => void log.push(`stroke ${path.join(" ")} w${ctx.lineWidth} ${ctx.strokeStyle}`),
    clearRect: (...a: number[]) => void log.push(`clear ${a.join(",")}`),
    drawImage: (from: { name?: string }, ...a: number[]) => void log.push(`copy ${from.name} ${a.join(",")} a${ctx.globalAlpha}`),
    putImageData: (pixels: ImageData, x: number, y: number) => void log.push(`put ${pixels.data[0]} ${pixels.width} at ${x},${y}`),
    fill: () => void log.push(`fill ${path.join(" ")} ${ctx.fillStyle}`),
  };
  return { log, ctx: ctx as unknown as CanvasRenderingContext2D };
}

const nothing = (): Picture => ({
  background: Float32Array.of(0, 0, 0, 1),
  runs: new Float32Array(),
  items: new Float32Array(),
  stamp_runs: new Float32Array(),
  stamp_items: new Float32Array(),
  new_stamps: false,
});
const WHITE = [1, 1, 1, 1];

/** The canvases that the painter makes for itself. */
function madeCanvases() {
  const made: { name: string; width: number; height: number; log: string[] }[] = [];
  vi.stubGlobal("document", {
    createElement: () => {
      const { ctx, log } = recorder();
      const canvas = { name: `sheet${made.length}`, width: 0, height: 0, log, getContext: () => Object.assign(ctx, { canvas }) };
      made.push(canvas);
      return canvas;
    },
  });
  vi.stubGlobal("ImageData", class {
    constructor(readonly data: Uint8ClampedArray, readonly width: number) {}
  });
  return made;
}
afterEach(() => void vi.unstubAllGlobals());

describe("paintPicture", () => {
  it("fills the background, then draws the items in order, run by run", () => {
    const { log, ctx } = recorder();
    paintPicture(ctx, {
      ...nothing(),
      background: Float32Array.of(1, 0, 0, 1),
      runs: Float32Array.of(1, 2, 4, 1.5, 0, 1, 0, 0.5, 1, 1, 1, 3, 0, 0, 1, 1, 0, 2, 1, 0, 1, 1, 1, 1, 2, 1, 1, 0, 0, 0, 0, 0.25),
      items: Float32Array.of(2, 1, 2, 3, 4, 3, 5, 6, 7, 8, 9, 10, 2, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 3, 0, 0, 5, 0, 5, 5),
    });
    expect(log).toEqual([
      "rect 0,0,30,20 rgba(255,0,0,1)",
      "stroke 1,2 -3,4 5,6 -7,8 -9,10 w1.5 rgba(0,255,0,0.5)",
      "stroke 9,10 -11,12 w3 rgba(0,0,255,1)",
      "fill 1,2 r3 rgba(255,255,255,1)",
      "fill 4,5 r6 rgba(255,255,255,1)",
      "fill 0,0 -5,0 -5,5 rgba(0,0,0,0.25)",
    ]);
  });

  it("draws every link of a long run once, as many together as the run says", () => {
    const { log, ctx } = recorder();
    const count = 10;
    const items = Float32Array.from({ length: count * 5 }, (_, i) => (i % 5 === 0 ? 2 : i));
    paintPicture(ctx, { ...nothing(), items, runs: Float32Array.of(1, count, 4, 1, ...WHITE) });
    const strokes = log.slice(1);
    expect(strokes).toHaveLength(3);
    const drawn = strokes.flatMap((s) => s.match(/ \d+,\d+ -\d+,\d+/g) ?? []);
    expect(drawn).toEqual(Array.from({ length: count }, (_, k) => ` ${5 * k + 1},${5 * k + 2} -${5 * k + 3},${5 * k + 4}`));
  });

  it("copies images from their cell, as faint as the node, and nothing without a sheet", () => {
    const picture = { ...nothing(), runs: Float32Array.of(3, 1, 1, 0, 1, 1, 1, 0.25, 0, 1, 1, 0, ...WHITE), items: Float32Array.of(50, 60, 10, 5, 1, 2, 3) };
    const { log, ctx } = recorder();
    const images = { name: "photos", width: 3 * 64 } as unknown as HTMLCanvasElement;
    paintPicture(ctx, picture, { images });
    expect(log.slice(1)).toEqual(["copy photos 128,64,64,64,40,50,20,20 a0.25", "fill 1,2 r3 rgba(255,255,255,1)"]);
    expect(ctx.globalAlpha).toBe(1);
    const without = recorder();
    paintPicture(without.ctx, picture);
    expect(without.log.slice(1)).toEqual(["fill 1,2 r3 rgba(255,255,255,1)"]);
  });

  it("draws stamps once, copies them later, and empties their sheet when told", () => {
    const made = madeCanvases();
    const { log, ctx } = recorder();
    const sheets = {};
    const copies = { ...nothing(), runs: Float32Array.of(4, 1, 1, 0, 1, 1, 1, 0.5), items: Float32Array.of(50, 60, 5, 64, 0, 14) };
    const first = { ...copies, new_stamps: true, stamp_runs: Float32Array.of(0, 1, 1, 0, ...WHITE), stamp_items: Float32Array.of(71, 7, 6) };
    paintPicture(ctx, first, sheets);
    paintPicture(ctx, copies, sheets);
    expect(made.map((c) => [c.width, c.height])).toEqual([[2048, 2048]]);
    expect(made[0]?.log).toEqual(["fill 71,7 r6 rgba(255,255,255,1)"]);
    const copy = "copy sheet0 64,0,14,14,45,55,10,10 a0.5";
    expect(log.filter((l) => l.startsWith("copy"))).toEqual([copy, copy]);
    paintPicture(ctx, first, sheets);
    expect(made[0]?.log.slice(1)).toEqual(["clear 0,0,2048,2048", "fill 71,7 r6 rgba(255,255,255,1)"]);
    expect(made).toHaveLength(1);
  });

  it("keeps colours in range", () => {
    const { log, ctx } = recorder();
    paintPicture(ctx, { ...nothing(), background: Float32Array.of(2, -1, 0.5, 3) });
    expect(log).toEqual(["rect 0,0,30,20 rgba(255,0,128,1)"]);
  });
});

describe("canvasPainter", () => {
  const canvasOf = (ctx: CanvasRenderingContext2D | null) => ({ getContext: vi.fn(() => ctx) }) as unknown as HTMLCanvasElement;

  it("gives the memory of the picture back, also when drawing fails", () => {
    const { ctx, log } = recorder();
    const picture = { ...nothing(), free: vi.fn() };
    const engine = { picture: () => picture, take_new_images: () => undefined } as unknown as Sociogram;
    canvasPainter(canvasOf(ctx))(engine);
    expect(log).toHaveLength(1);
    expect(picture.free).toHaveBeenCalledTimes(1);
    ctx.fillRect = () => {
      throw new Error("lost");
    };
    expect(() => canvasPainter(canvasOf(ctx))(engine)).toThrow("lost");
    expect(picture.free).toHaveBeenCalledTimes(2);
  });

  it("puts new images on the sheet of their view and keeps those that are there", () => {
    const made = madeCanvases();
    const batch = (cells: number | undefined, slots: number[]) => ({
      cells, slots: Uint32Array.from(slots), free: vi.fn(),
      rgba: Uint8Array.from({ length: slots.length * 64 * 64 * 4 }, (_, i) => 7 + (slots[Math.floor(i / (64 * 64 * 4))] ?? 0)),
    });
    const batches = [batch(2, [0, 3]), undefined, batch(undefined, [1]), batch(1, [])];
    const queue = [...batches];
    const picture = { ...nothing(), runs: Float32Array.of(3, 1, 1, 0, ...WHITE), items: Float32Array.of(5, 5, 5, 0), free: vi.fn() };
    const engine = { picture: () => picture, take_new_images: () => queue.shift() } as unknown as Sociogram;
    const { ctx, log } = recorder();
    const paint = canvasPainter(canvasOf(ctx));
    for (const _ of batches) paint(engine);
    expect(made.map((c) => c.width)).toEqual([128, 64]);
    expect(made[0]?.log).toEqual(["put 7 64 at 0,0", "put 10 64 at 64,64", "put 8 64 at 64,0"]);
    expect(log.filter((l) => l.startsWith("copy")).map((l) => l.split(" ")[1])).toEqual(["sheet0", "sheet0", "sheet0", "sheet1"]);
    for (const b of batches) if (b) expect(b.free).toHaveBeenCalledTimes(1);
  });

  it("says so when the canvas is taken", () => {
    expect(() => canvasPainter(canvasOf(null))).toThrow(/already used/);
  });
});
