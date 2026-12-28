import { reducedMotion } from "./motion.js";
import type { PointerEngine, SelectOp, WorldPoint } from "./pointer.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** Operation codes understood by the wasm engine. */
export const OP_CODE: Record<SelectOp, number> = { replace: 0, add: 1, remove: 2 };
const HITS = ["none", "node", "link", "ignored"] as const;

/** Adapts the wasm engine to the small interface the pointer state machine needs. */
export function adaptEngine(engine: Sociogram): PointerEngine {
  return {
    pick: (x, y) => engine.pick(x, y),
    pickLink: (x, y) => engine.pick_link(x, y),
    beginDrag: (x, y) => engine.begin_drag(x, y),
    dragTo: (x, y) => engine.drag_to(x, y),
    endDrag: () => engine.end_drag(),
    panBy: (dx, dy) => engine.pan_by(dx, dy),
    inSpace: () => engine.dimensions() === 3,
    turnBy: (dx, dy) => engine.turn_by(dx, dy),
    spin: (vx, vy) => {
      if (!reducedMotion()) engine.spin(vx, vy);
    },
    zoomAt: (factor, x, y) => engine.zoom_at(factor, x, y),
    selectRect: (x0, y0, x1, y1, op) => engine.select_rect(x0, y0, x1, y1, OP_CODE[op]),
    selectPolygon: (xy, op) => engine.select_polygon(xy, OP_CODE[op]),
    selectAt: (x, y, neighbours, op) => HITS[engine.select_at(x, y, neighbours, OP_CODE[op])] ?? "none",
    clearSelection: () => engine.clear_selection(),
    hasSelection: () => engine.selection_active(),
    toWorld: (x, y) => [...engine.screen_to_world(x, y)] as unknown as WorldPoint,
  };
}
