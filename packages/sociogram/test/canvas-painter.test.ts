import { describe, expect, it, vi } from "vitest";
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
    fillRect: (...a: number[]) => void log.push(`rect ${a.join(",")} ${ctx.fillStyle}`),
    beginPath: () => void (path = []),
    moveTo: (x: number, y: number) => void path.push(`${x},${y}`),
    lineTo: (x: number, y: number) => void path.push(`-${x},${y}`),
    arc: (x: number, y: number, r: number, from: number, to: number) =>
      void path.push(`${x},${y} r${r}${to - from === 2 * Math.PI ? "" : " not a circle"}`),
    stroke: () => void log.push(`stroke ${path.join(" ")} w${ctx.lineWidth} ${ctx.strokeStyle}`),
    fill: () => void log.push(`fill ${path.join(" ")} ${ctx.fillStyle}`),
  };
  return { log, ctx: ctx as unknown as CanvasRenderingContext2D };
}

const nothing = (): Picture => ({
  background: Float32Array.of(0, 0, 0, 1),
  links: new Float32Array(),
  link_runs: new Float32Array(),
  nodes: new Float32Array(),
  node_runs: new Float32Array(),
});

describe("paintPicture", () => {
  it("fills the background, then draws the links, then the nodes, run by run", () => {
    const { log, ctx } = recorder();
    paintPicture(ctx, {
      background: Float32Array.of(1, 0, 0, 1),
      links: Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12),
      link_runs: Float32Array.of(2, 1.5, 0, 1, 0, 0.5, 1, 3, 0, 0, 1, 1),
      nodes: Float32Array.of(1, 2, 3, 4, 5, 6),
      node_runs: Float32Array.of(1, 1, 1, 1, 1, 1, 0, 0, 0, 0.25),
    });
    expect(log).toEqual([
      "rect 0,0,30,20 rgba(255,0,0,1)",
      "stroke 1,2 -3,4 5,6 -7,8 w1.5 rgba(0,255,0,0.5)",
      "stroke 9,10 -11,12 w3 rgba(0,0,255,1)",
      "fill 1,2 r3 rgba(255,255,255,1)",
      "fill 4,5 r6 rgba(0,0,0,0.25)",
    ]);
  });

  it("draws every link of a long run once, a few with each stroke", () => {
    const { log, ctx } = recorder();
    const count = 10;
    const links = Float32Array.from({ length: count * 4 }, (_, i) => i);
    paintPicture(ctx, { ...nothing(), links, link_runs: Float32Array.of(count, 1, 1, 1, 1, 1) });
    const strokes = log.slice(1);
    expect(strokes).toHaveLength(3);
    const drawn = strokes.flatMap((s) => s.match(/ \d+,\d+ -\d+,\d+/g) ?? []);
    expect(drawn).toEqual(Array.from({ length: count }, (_, k) => ` ${4 * k},${4 * k + 1} -${4 * k + 2},${4 * k + 3}`));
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
    const engine = { picture: () => picture } as unknown as Sociogram;
    canvasPainter(canvasOf(ctx))(engine);
    expect(log).toHaveLength(1);
    expect(picture.free).toHaveBeenCalledTimes(1);
    ctx.fillRect = () => {
      throw new Error("lost");
    };
    expect(() => canvasPainter(canvasOf(ctx))(engine)).toThrow("lost");
    expect(picture.free).toHaveBeenCalledTimes(2);
  });

  it("says so when the canvas is taken", () => {
    expect(() => canvasPainter(canvasOf(null))).toThrow(/already used/);
  });
});
