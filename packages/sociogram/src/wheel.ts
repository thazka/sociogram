import type { Sociogram } from "./wasm/sociogram_web.js";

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
    current.zoom_at(Math.exp(-e.deltaY * unit * 0.0015), p.x, p.y);
    changed();
  };
}
