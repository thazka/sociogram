import type { Sociogram } from "./wasm/sociogram_web.js";

/**
 * Two fingers on a touchpad come as a wheel with Ctrl, 100 for a factor of e.
 * A real wheel with Ctrl looks the same but turns in far larger steps: this is
 * the most one event may count.
 */
const PINCH = { rate: 0.01, most: 25 };

/** The wheel zooms around the pointer. `engine` returns `undefined` once the view is destroyed. */
export function wheelHandler(
  engine: () => Sociogram | undefined,
  toCanvas: (e: { clientX: number; clientY: number }) => { x: number; y: number },
  changed: () => void,
): (e: WheelEvent) => void {
  return (e) => {
    e.preventDefault();
    const current = engine();
    if (current === undefined) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const p = toCanvas(e);
    const by = e.deltaY * unit;
    const pinched = Math.min(PINCH.most, Math.max(-PINCH.most, by)) * PINCH.rate;
    current.zoom_at(Math.exp(-(e.ctrlKey ? pinched : by * 0.0015)), p.x, p.y);
    changed();
  };
}
