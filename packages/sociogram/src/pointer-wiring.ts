// Connects a canvas to the pointer state machine: creates the machine and the
// selection overlay and listens to the pointer events. Kept out of `view.ts`
// so that file stays small; the view says what changed through two callbacks.

import { DomOverlay } from "./overlay.js";
import { adaptEngine } from "./pointer-engine.js";
import { PointerMachine } from "./pointer.js";
import type { PointerConfig, PointerHooks } from "./pointer.js";
import { Pointers } from "./pointers.js";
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
  /** Something to undo when the view is destroyed. */
  undo(fn: () => void): void;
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
    touch: e.pointerType === "touch",
    time: e.timeStamp,
  });
  const overlay = new DomOverlay(document);
  const machine = new PointerMachine({
    engine: adaptEngine(w.engine),
    overlay,
    config: w.config,
    scale: () => canvas.width / Math.max(canvas.getBoundingClientRect().width, 1),
    hooks: w.hooks,
  });

  const pointers = new Pointers(machine);

  // Or the browser takes the fingers to scroll or zoom the page. What the page
  // says about it itself stays.
  if (getComputedStyle(canvas).touchAction === "auto") {
    const before = canvas.style.touchAction;
    canvas.style.touchAction = "none";
    w.undo(() => (canvas.style.touchAction = before));
  }

  w.listen(canvas, "pointerdown", (e: PointerEvent) => {
    if (e.button !== 0) return; // left button, or a finger
    if (pointers.down(e.pointerId, toInput(e))) canvas.setPointerCapture(e.pointerId);
  });
  w.listen(canvas, "pointermove", (e: PointerEvent) => {
    w.onPointerMove(w.toCanvas(e), machine.busy);
    pointers.move(e.pointerId, toInput(e));
  });
  w.listen(canvas, "pointerup", (e: PointerEvent) => {
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    pointers.up(e.pointerId, toInput(e));
  });
  w.listen(canvas, "pointercancel", (e: PointerEvent) => pointers.lost(e.pointerId));
  w.listen(canvas, "lostpointercapture", (e: PointerEvent) => pointers.lost(e.pointerId));
  w.listen(window, "blur", () => pointers.clear());
  w.listen(canvas, "pointerleave", () => w.onLeave());
  return { machine, overlay };
}
