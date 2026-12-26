import { scaledCanvas } from "./canvas-painter.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

export interface ScreenshotOptions {
  /**
   * How much larger than the canvas the picture is, in both directions. The
   * picture shows the same thing, only sharper. Default `1`. The result may not
   * be wider or taller than {@link MAX_SCREENSHOT_SIDE} pixels.
   */
  scale?: number;
  /** Draw the labels and annotations that are on screen into the picture. Default `true`. */
  labels?: boolean;
}

/** Longest side of a screenshot, in pixels. The engine enforces the same limit. */
export const MAX_SCREENSHOT_SIDE = 8192;

/** The scale to use, or a `RangeError` for a scale that cannot give a picture of this canvas. */
export function screenshotScale(options: ScreenshotOptions | undefined, width: number, height: number): number {
  const scale = options?.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("scale must be a positive number");
  const wide = Math.round(width * scale);
  const high = Math.round(height * scale);
  if (wide < 1 || high < 1 || wide > MAX_SCREENSHOT_SIDE || high > MAX_SCREENSHOT_SIDE) {
    throw new RangeError(`a screenshot of ${wide}x${high} pixels is outside 1..${MAX_SCREENSHOT_SIDE}`);
  }
  return scale;
}

function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"),
  );
}

/** A PNG of a view without WebGPU, whose canvas is `width` by `height` pixels. */
export function drawPng(
  engine: Sociogram,
  scale: number,
  width: number,
  height: number,
  decorate?: (ctx: CanvasRenderingContext2D) => void,
): Promise<Blob> {
  const ctx = scaledCanvas(engine, scale, width, height);
  decorate?.(ctx);
  return encode(ctx.canvas);
}

/**
 * Wait for the capture that was just requested and encode it as a PNG.
 * `engine` returns `undefined` once the view is destroyed.
 */
export async function capturePng(
  engine: () => Sociogram | undefined,
  timeoutMs: number,
  decorate?: (ctx: CanvasRenderingContext2D) => void,
): Promise<Blob> {
  const start = performance.now();
  for (;;) {
    const current = engine();
    if (current === undefined) throw new Error("destroyed while capturing");
    const capture = current.poll_capture();
    if (capture !== undefined) {
      const scratch = document.createElement("canvas");
      scratch.width = capture.width;
      scratch.height = capture.height;
      const ctx = scratch.getContext("2d");
      if (ctx === null) throw new Error("2D canvas is unavailable");
      const pixels = new Uint8ClampedArray(capture.rgba);
      capture.free();
      ctx.putImageData(new ImageData(pixels, scratch.width, scratch.height), 0, 0);
      decorate?.(ctx);
      return encode(scratch);
    }
    if (performance.now() - start > timeoutMs) throw new Error("screenshot timed out");
    await new Promise((r) => setTimeout(r, 4));
  }
}
