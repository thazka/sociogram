// Which mouse, pen and fingers are down on the canvas, and which of them the
// pointer state machine hears of: one, or two fingers together.

import type { PointerInput, PointerMachine } from "./pointer.js";

type Machine = Pick<PointerMachine, "down" | "move" | "up" | "cancel" | "pinch" | "panOn">;

export class Pointers {
  readonly #machine: Machine;
  /** In the order in which they came down. */
  readonly #down = new Map<number, PointerInput>();

  constructor(machine: Machine) {
    this.#machine = machine;
  }

  /** Returns whether the pointer takes part from now on. */
  down(id: number, e: PointerInput): boolean {
    // Beside a mouse or pen that is down there is room for nothing else.
    const others = [...this.#down.values()];
    if (others.length > 0 && !(e.touch && others.every((o) => o.touch))) return false;
    this.#down.set(id, e);
    // Of more than two fingers the first two count, until one of them is lifted.
    if (others.length === 0) this.#machine.down(e);
    else this.#pinch();
    return true;
  }

  move(id: number, e: PointerInput): void {
    if (!this.#down.has(id)) return;
    const pinches = this.#down.size > 1;
    this.#down.set(id, e);
    if (pinches) this.#pinch();
    else this.#machine.move(e);
  }

  up(id: number, e: PointerInput): void {
    if (this.#down.size === 1 && this.#down.delete(id)) this.#machine.up(e);
    else this.lost(id);
  }

  /** The pointer is gone without being lifted, for example taken by the browser. */
  lost(id: number): void {
    if (!this.#down.delete(id)) return;
    this.#machine.cancel();
    const [left] = this.#down.values();
    if (this.#down.size > 1) this.#pinch(); // of another two: starts anew
    else if (left !== undefined) this.#machine.panOn(left);
  }

  clear(): void {
    this.#down.clear();
    this.#machine.cancel();
  }

  #pinch(): void {
    const [a, b] = this.#down.values();
    if (a !== undefined && b !== undefined) this.#machine.pinch(a, b);
  }
}
