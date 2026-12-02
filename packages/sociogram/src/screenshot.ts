import type { Sociogram } from "./wasm/sociogram_web.js";

/**
 * Wait for the capture that was just requested and encode it as a PNG.
 * `engine` returns `undefined` once the view is destroyed.
 */
export async function capturePng(engine: () => Sociogram | undefined, timeoutMs: number): Promise<Blob> {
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
      return new Promise((resolve, reject) =>
        scratch.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"),
      );
    }
    if (performance.now() - start > timeoutMs) throw new Error("screenshot timed out");
    await new Promise((r) => setTimeout(r, 4));
  }
}
