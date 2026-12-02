import type { LinkFadeMode } from "./types.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** Apply a fade mode. `ratio` is drawing-buffer pixels per CSS pixel. Throws `RangeError` for a bad range. */
export function applyLinkFade(engine: Sociogram, mode: LinkFadeMode, ratio: number): void {
  if (mode === "auto") engine.set_link_fade_auto();
  else if (mode === "off") engine.set_link_fade_off();
  else {
    const { startPx, endPx } = mode;
    if (!Number.isFinite(startPx) || !Number.isFinite(endPx) || startPx < 0 || endPx <= startPx) {
      throw new RangeError("setLinkFade: expected finite 0 <= startPx < endPx");
    }
    engine.set_link_fade(startPx * ratio, endPx * ratio);
  }
}
