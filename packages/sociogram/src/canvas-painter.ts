// Drawing without WebGPU: repeats on a 2D canvas what the engine worked out.
// Everything about how the graph looks is decided there (see `canvas.rs`).

import type { CanvasPicture, Sociogram } from "./wasm/sociogram_web.js";

/** The lists of a picture; see `CanvasPicture` in the engine. */
export type Picture = Pick<CanvasPicture, "background" | "links" | "link_runs" | "nodes" | "node_runs">;

/**
 * Links drawn with one stroke. Where links of one stroke cross, their colour
 * does not add up as it does on the GPU, so few; but one each is much slower.
 */
const LINKS_PER_STROKE = 4;
const FULL_TURN = 2 * Math.PI;

/** The colour that starts at `at` in a list of red, green, blue and alpha from 0 to 1. */
function css(list: Float32Array, at: number): string {
  const byte = (i: number): number => Math.round(Math.min(Math.max(list[at + i] as number, 0), 1) * 255);
  return `rgba(${byte(0)},${byte(1)},${byte(2)},${Math.min(list[at + 3] as number, 1)})`;
}

export function paintPicture(ctx: CanvasRenderingContext2D, picture: Picture): void {
  ctx.fillStyle = css(picture.background, 0);
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  const { links, link_runs: linkRuns } = picture;
  let at = 0;
  for (let run = 0; run < linkRuns.length; run += 6) {
    const end = at + (linkRuns[run] as number) * 4;
    ctx.lineWidth = linkRuns[run + 1] as number;
    ctx.strokeStyle = css(linkRuns, run + 2);
    while (at < end) {
      const strokeEnd = Math.min(at + LINKS_PER_STROKE * 4, end);
      ctx.beginPath();
      for (; at < strokeEnd; at += 4) {
        ctx.moveTo(links[at] as number, links[at + 1] as number);
        ctx.lineTo(links[at + 2] as number, links[at + 3] as number);
      }
      ctx.stroke();
    }
  }

  const { nodes, node_runs: nodeRuns } = picture;
  at = 0;
  for (let run = 0; run < nodeRuns.length; run += 5) {
    const end = at + (nodeRuns[run] as number) * 3;
    ctx.fillStyle = css(nodeRuns, run + 1);
    for (; at < end; at += 3) {
      ctx.beginPath();
      ctx.arc(nodes[at] as number, nodes[at + 1] as number, nodes[at + 2] as number, 0, FULL_TURN);
      ctx.fill();
    }
  }
}

function paintAndFree(ctx: CanvasRenderingContext2D, picture: CanvasPicture): void {
  try {
    paintPicture(ctx, picture);
  } finally {
    picture.free();
  }
}

/** Draws the engine's current picture on `canvas`. */
export function canvasPainter(canvas: HTMLCanvasElement): (engine: Sociogram) => void {
  // Opaque, like the picture of the GPU, which also makes it cheaper to show.
  const ctx = canvas.getContext("2d", { alpha: false });
  if (ctx === null) throw new Error("the canvas is already used in another way, so nothing can be drawn on it");
  return (engine) => paintAndFree(ctx, engine.picture());
}

/** The current view as a canvas of its own, `scale` times larger. */
export function scaledCanvas(engine: Sociogram, scale: number, width: number, height: number): CanvasRenderingContext2D {
  const picture = engine.scaled_picture(scale);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    picture.free();
    throw new Error("2D canvas is unavailable");
  }
  paintAndFree(ctx, picture);
  return ctx;
}
