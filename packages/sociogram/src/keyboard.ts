// What the keys do on the graph, without a browser: which node is the current
// one and what is asked of the view. The view and the drawing are injected.

import type { SelectOp } from "./pointer.js";

/** What is known about the current node, to tell a screen reader. */
export interface NodeDescription {
  index: number;
  /** Its text from `labels`, if it has one. */
  label: string | undefined;
  /** How many nodes it is linked to. */
  neighbors: number;
  selected: boolean;
}

export interface KeyboardOptions {
  /** What a screen reader calls the graph. An `aria-label` on the canvas goes first. */
  label?: string;
  /** What a screen reader says about the current node, for example in another language. */
  describe?: (node: NodeDescription) => string;
}

export const DEFAULT_KEYBOARD: Required<KeyboardOptions> = {
  label: "Graph. Arrow keys move between nodes, Enter selects.",
  describe: ({ index, label, neighbors, selected }) =>
    `${label || `Node ${index}`}, linked to ${neighbors} ${neighbors === 1 ? "node" : "nodes"}${selected ? ", selected" : ""}`,
};

/** `undefined`: no keyboard. Throws `RangeError` for a bad value or unknown key. */
export function resolveKeyboard(option: boolean | KeyboardOptions | undefined): Required<KeyboardOptions> | undefined {
  if (option === false) return undefined;
  if (option === undefined || option === true) return DEFAULT_KEYBOARD;
  if (typeof option !== "object" || option === null) throw new RangeError("keyboard must be a boolean or an object");
  for (const key of Object.keys(option)) {
    if (key !== "label" && key !== "describe") throw new RangeError(`unknown keyboard option "${key}"`);
  }
  const { label = DEFAULT_KEYBOARD.label, describe = DEFAULT_KEYBOARD.describe } = option;
  if (typeof label !== "string") throw new RangeError("keyboard.label must be a text");
  if (typeof describe !== "function") throw new RangeError("keyboard.describe must be a function");
  return { label, describe };
}

/** CSS pixels that Shift and an arrow move the view. */
export const PAN_STEP = 60;
export const ZOOM_STEP = 1.25;

export interface KeyboardTarget {
  /** The node next to this one in a direction on screen, or -1. */
  beside(index: number, dx: number, dy: number): number;
  /** The node to begin with, or -1 without nodes. */
  first(): number;
  neighbors(index: number): ArrayLike<number>;
  /** The current node is another one now, or is to be shown again. */
  show(index: number): void;
  click(index: number, op: SelectOp): void;
  /** Returns whether there was a selection. */
  clearSelection(): boolean;
  /** Move the view by CSS pixels. */
  look(dx: number, dy: number): void;
  zoom(factor: number): void;
  fit(): void;
}

export type KeyPress = Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "repeat">;

const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export class KeyboardCursor {
  readonly #target: KeyboardTarget;
  #index = -1;
  /** The node whose links N follows: the last one clicked or reached with an arrow. */
  #from = -1;

  constructor(target: KeyboardTarget) {
    this.#target = target;
  }

  /** The current node, or -1. */
  get index(): number {
    return this.#index;
  }

  /** The keyboard came to the graph: show the current node, or choose one. */
  enter(): void {
    if (this.#index < 0) this.#index = this.#from = this.#target.first();
    if (this.#index >= 0) this.#target.show(this.#index);
  }

  /** Go on from this node, for example because it was clicked. */
  place(index: number): void {
    this.#index = this.#from = index;
  }

  /** The graph changed; `nodeMap` has the new index of every node, -1 for removed ones. */
  remap(nodeMap: Int32Array): void {
    this.#index = nodeMap[this.#index] ?? -1;
    const from = nodeMap[this.#from] ?? -1;
    this.#from = from >= 0 ? from : this.#index;
  }

  /** Returns whether the key meant something, so that the page must not use it too. */
  press(e: KeyPress): boolean {
    if (e.ctrlKey || e.metaKey || (e.altKey && e.key !== "Enter")) return false;
    const t = this.#target;
    const arrow = Object.hasOwn(ARROWS, e.key) ? ARROWS[e.key] : undefined;
    if (arrow !== undefined) {
      const [dx, dy] = arrow;
      if (e.shiftKey) t.look(dx * PAN_STEP, dy * PAN_STEP);
      else this.#go(() => t.beside(this.#index, dx, dy), true);
      return true;
    }
    switch (e.key) {
      case "n":
      case "N":
        this.#go(() => this.#linked(e.shiftKey ? -1 : 1), false);
        return true;
      case "Enter":
      case " ":
        // Held down it would click many times a second.
        if (!e.repeat) this.#click(e.shiftKey ? "add" : e.altKey ? "remove" : "replace");
        return true;
      case "Escape":
        // Without a selection the key is for the page, to close a dialog.
        if (!t.clearSelection()) return false;
        if (this.#index >= 0) t.show(this.#index);
        return true;
      case "+":
      case "=":
        t.zoom(ZOOM_STEP);
        return true;
      case "-":
      case "_":
        t.zoom(1 / ZOOM_STEP);
        return true;
      case "0":
        t.fit();
        return true;
      default:
        return false;
    }
  }

  #go(next: () => number, follow: boolean): void {
    if (this.#index < 0) return this.enter();
    const to = next();
    if (to >= 0) {
      this.#index = to;
      if (follow) this.#from = to;
    }
    this.#target.show(this.#index);
  }

  /** The next or previous of the nodes linked to where we came from, round and round. */
  #linked(step: 1 | -1): number {
    const all = Array.from(this.#target.neighbors(this.#from)).filter((n) => n !== this.#from);
    const at = all.indexOf(this.#index);
    const to = at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length;
    return all[to] ?? -1;
  }

  #click(op: SelectOp): void {
    if (this.#index < 0) return this.enter();
    const index = this.#index;
    this.#from = index;
    this.#target.click(index, op);
    if (this.#index >= 0) this.#target.show(this.#index);
  }
}
