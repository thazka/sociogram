// Connects a canvas to the pointer state machine: creates the machine and the
// selection overlay and listens to the pointer events. Kept out of `view.ts`
// so that file stays small; the view says what changed through two callbacks.

import { DomOverlay } from "./overlay.js";
import { adaptEngine } from "./pointer-engine.js";
import { PointerMachine } from "./pointer.js";
import type { PointerConfig, PointerHooks } from "./pointer.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

type Listen = <T extends EventTarget>(
  target: T,
  type: string,
  fn: (e: never) => void,
  options?: AddEventListenerOptions,
) => void;

export interface PointerWiring {
  canvas: HTMLCanvasElement;
  engine: Sociogram;
  config: () => PointerConfig;
  hooks: PointerHooks;
  /** Canvas (drawing-buffer) pixels of a pointer event. */
  toCanvas(e: { clientX: number; clientY: number }): { x: number; y: number };
  /** Adds a listener that is removed again when the view is destroyed. */
  listen: Listen;
  /** The pointer moved over the canvas; `gesture` is true while a press is being handled. */
  onPointerMove(pointer: { x: number; y: number }, gesture: boolean): void;
  /** The pointer left the canvas. */
  onLeave(): void;
}

export function wirePointer(w: PointerWiring): { machine: PointerMachine; overlay: DomOverlay } {
  const { canvas } = w;
  const toInput = (e: PointerEvent) => ({
    ...w.toCanvas(e),
    clientX: e.clientX,
    clientY: e.clientY,
    shiftKey: e.shiftKey,
    altKey: e.altKey,
  });
  const overlay = new DomOverlay(document);
  const machine = new PointerMachine({
    engine: adaptEngine(w.engine),
    overlay,
    config: w.config,
    scale: () => canvas.width / Math.max(canvas.getBoundingClientRect().width, 1),
    hooks: w.hooks,
  });

  w.listen(canvas, "pointerdown", (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return; // left button or first touch only
    canvas.setPointerCapture(e.pointerId);
    machine.down(toInput(e));
  });
  w.listen(canvas, "pointermove", (e: PointerEvent) => {
    w.onPointerMove(w.toCanvas(e), machine.busy);
    if (machine.busy) machine.move(toInput(e));
  });
  w.listen(canvas, "pointerup", (e: PointerEvent) => {
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    machine.up(toInput(e));
  });
  w.listen(canvas, "pointercancel", () => machine.cancel());
  w.listen(canvas, "lostpointercapture", () => machine.cancel());
  w.listen(window, "blur", () => machine.cancel());
  w.listen(canvas, "pointerleave", () => w.onLeave());
  return { machine, overlay };
}
