// The pointer state machine: decides what a press, a move and a release mean.
//
// A press on empty canvas pans the camera. A press on a node drags that node,
// but only once the pointer has moved past the click slop (a press that does
// not move is a click). While a selection tool is active the press draws a
// rectangle or a lasso instead. In space a press on empty canvas turns the
// graph, and pans with Shift. The machine is pure: the engine, the overlay
// and the host callbacks are injected, so it is tested without a browser.

import { Swing } from "./swing.js";

export type SelectionTool = "none" | "rectangle" | "lasso";
export type ClickSelection = "node" | "neighbours" | "none";
/** What clicking a link selects: the link and its nodes, the link alone, or nothing. */
export type SelectLinkOnClick = boolean | "single";
export type SelectOp = "replace" | "add" | "remove";

/** Pointer movement (CSS pixels) below which a press counts as a click. */
export const CLICK_SLOP = 4;
/** The same for a finger, which is never still. */
export const TOUCH_SLOP = 10;
/** Fingers closer than this (CSS pixels) count as this far apart, so that they cannot zoom without end. */
const MIN_SPREAD = 10;
/** CSS pixels between stored lasso points. */
export const MIN_LASSO_STEP = 2;
/** A longer lasso path stops growing (the engine caps polygons too). */
export const MAX_LASSO_POINTS = 1000;

export interface PointerInput {
  /** Canvas (drawing-buffer) pixels. */
  x: number;
  y: number;
  /** CSS pixels. */
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  altKey: boolean;
  /** A finger, not a mouse or a pen. */
  touch: boolean;
  /** When it happened, in milliseconds. */
  time: number;
}

export interface PointerEngine {
  /** Node index under the position, or -1. */
  pick(x: number, y: number): number;
  /** Link index under the position, or -1. */
  pickLink(x: number, y: number): number;
  /** Start dragging the node under the position: its index, or -1. */
  beginDrag(x: number, y: number): number;
  dragTo(x: number, y: number): void;
  endDrag(): void;
  /** Pan by canvas pixels. */
  panBy(dx: number, dy: number): void;
  /** The graph is in space, so that it can be turned. */
  inSpace(): boolean;
  /** Turn it by canvas pixels. */
  turnBy(dx: number, dy: number): void;
  /** Let it turn on, by canvas pixels per millisecond. */
  spin(vx: number, vy: number): void;
  /** Zoom around a canvas position. */
  zoomAt(factor: number, x: number, y: number): void;
  selectRect(x0: number, y0: number, x1: number, y1: number, op: SelectOp): void;
  selectPolygon(xy: Float32Array, op: SelectOp): void;
  selectAt(x: number, y: number, neighbours: boolean, op: SelectOp): "none" | "node" | "link" | "ignored";
  clearSelection(): void;
  hasSelection(): boolean;
  /** With a third number in space. */
  toWorld(x: number, y: number): WorldPoint;
}

export type WorldPoint = readonly [x: number, y: number, z?: number];

export interface PointerOverlay {
  rectangle(x0: number, y0: number, x1: number, y1: number): void;
  polygon(points: ReadonlyArray<readonly [number, number]>): void;
  hide(): void;
}

export interface PointerHooks {
  /** World position of the pointer. */
  dragStart(index: number, ...world: WorldPoint): void;
  drag(index: number, ...world: WorldPoint): void;
  dragEnd(index: number, ...world: WorldPoint): void;
  click(index: number): void;
  /** A click on a link that is not on a node. Coordinates are CSS pixels. */
  linkClick(index: number, clientX: number, clientY: number): void;
  selectionChanged(): void;
}

export interface PointerConfig {
  dragNodes: boolean;
  tool: SelectionTool;
  clickSelection: ClickSelection;
  /** Someone listens to link clicks, so finding the link is worth it. */
  linkClicks: boolean;
}

export interface PointerDeps {
  engine: PointerEngine;
  overlay: PointerOverlay;
  hooks: PointerHooks;
  config: () => PointerConfig;
  /** Canvas pixels per CSS pixel. */
  scale: () => number;
}

type State = "idle" | "pressed" | "panning" | "turning" | "dragging" | "selecting" | "pinching";

const slopOf = (e: PointerInput): number => (e.touch ? TOUCH_SLOP : CLICK_SLOP);

/** The middle of two fingers in canvas pixels, and how far apart they are in CSS pixels. */
const pairOf = (a: PointerInput, b: PointerInput) => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
  spread: Math.max(Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), MIN_SPREAD),
});

const opOf = (e: PointerInput): SelectOp => (e.shiftKey ? "add" : e.altKey ? "remove" : "replace");

export class PointerMachine {
  readonly #d: PointerDeps;
  #state: State = "idle";
  #last: PointerInput | undefined;
  #start: PointerInput | undefined;
  #moved = 0;
  #pair: ReturnType<typeof pairOf> | undefined;
  #node = -1;
  #pending = -1; // node under the press, while it may still turn out to be a click
  #path: Array<[number, number]> = []; // canvas pixels
  #clientPath: Array<[number, number]> = [];
  readonly #swing = new Swing();

  constructor(deps: PointerDeps) {
    this.#d = deps;
  }

  /** A gesture is in progress. */
  get busy(): boolean {
    return this.#state !== "idle";
  }

  down(e: PointerInput): void {
    if (this.#state !== "idle") return;
    const cfg = this.#d.config();
    this.#start = this.#last = e;
    this.#moved = 0;
    if (cfg.tool !== "none") {
      this.#state = "selecting";
      this.#path = [[e.x, e.y]];
      this.#clientPath = [[e.clientX, e.clientY]];
      return;
    }
    // A press on a node may still turn out to be a click, so the drag only
    // starts once the pointer has moved past the click slop (see `move`).
    const pans = e.shiftKey && this.#d.engine.inSpace();
    this.#pending = cfg.dragNodes && !pans ? this.#d.engine.pick(e.x, e.y) : -1;
    this.#state = this.#pending >= 0 ? "pressed" : this.#onEmpty(e);
  }

  move(e: PointerInput): void {
    const last = this.#last;
    if (this.#state === "idle" || last === undefined) return;
    const dx = e.clientX - last.clientX;
    const dy = e.clientY - last.clientY;
    // A finger trembles where it is, so for it only the way from the start counts.
    if (!e.touch) this.#moved += Math.abs(dx) + Math.abs(dy);
    else if (this.#start) this.#moved = Math.max(this.#moved, Math.hypot(e.clientX - this.#start.clientX, e.clientY - this.#start.clientY));
    this.#last = e;
    // A tap must not shift the graph.
    if (e.touch && this.#moved < TOUCH_SLOP) return;
    const { engine, overlay, hooks, config, scale } = this.#d;
    if (this.#state === "pressed") {
      if (this.#moved < slopOf(e)) return;
      const start = this.#start;
      const hit = start === undefined ? -1 : engine.beginDrag(start.x, start.y);
      if (start !== undefined && hit >= 0) {
        this.#state = "dragging";
        this.#node = hit;
        hooks.dragStart(hit, ...engine.toWorld(start.x, start.y));
      } else {
        this.#state = this.#onEmpty(e);
      }
    }
    if (this.#state === "panning") {
      engine.panBy(dx * scale(), dy * scale());
    } else if (this.#state === "turning") {
      engine.turnBy(dx * scale(), dy * scale());
      this.#swing.add(e.time, dx, dy);
    } else if (this.#state === "dragging") {
      engine.dragTo(e.x, e.y);
      hooks.drag(this.#node, ...engine.toWorld(e.x, e.y));
    } else if (this.#start !== undefined) {
      const lastPoint = this.#clientPath[this.#clientPath.length - 1];
      if (
        lastPoint === undefined ||
        (this.#path.length < MAX_LASSO_POINTS &&
          Math.hypot(e.clientX - lastPoint[0], e.clientY - lastPoint[1]) >= MIN_LASSO_STEP)
      ) {
        this.#path.push([e.x, e.y]);
        this.#clientPath.push([e.clientX, e.clientY]);
      }
      if (config().tool === "rectangle") {
        overlay.rectangle(this.#start.clientX, this.#start.clientY, e.clientX, e.clientY);
      } else {
        overlay.polygon(this.#clientPath);
      }
    }
  }

  up(e: PointerInput): void {
    const state = this.#state;
    if (state === "idle") return;
    const start = this.#start;
    const moved = this.#moved;
    const { engine, overlay, hooks, config } = this.#d;
    if (state === "dragging") {
      const world = engine.toWorld(e.x, e.y);
      engine.endDrag();
      hooks.dragEnd(this.#node, ...world);
      this.#reset();
      if (moved < slopOf(e)) this.#click(e);
    } else if (state === "selecting" && start !== undefined) {
      const tool = config().tool;
      // The release position closes the path.
      const path: Array<[number, number]> = [...this.#path, [e.x, e.y]];
      overlay.hide();
      this.#reset();
      if (moved < slopOf(e)) {
        this.#click(e);
      } else if (tool === "rectangle") {
        engine.selectRect(start.x, start.y, e.x, e.y, opOf(e));
        hooks.selectionChanged();
      } else if (path.length >= 3) {
        engine.selectPolygon(Float32Array.from(path.flat()), opOf(e));
        hooks.selectionChanged();
      }
    } else {
      const speed = state === "turning" ? this.#swing.release(e.time) : undefined;
      this.#reset();
      if (moved < slopOf(e)) this.#click(e);
      else if (speed !== undefined) engine.spin(speed[0] * this.#d.scale(), speed[1] * this.#d.scale());
    }
  }

  /** What a drag that is not on a node does. */
  #onEmpty(e: PointerInput): State {
    return this.#d.engine.inSpace() && !e.shiftKey ? "turning" : "panning";
  }

  /**
   * Two fingers are down, or have moved: the graph under them stays under
   * them. The first call ends what one finger was doing.
   */
  pinch(a: PointerInput, b: PointerInput): void {
    const pair = pairOf(a, b);
    const last = this.#pair;
    if (last === undefined) this.cancel();
    else {
      this.#d.engine.panBy(pair.x - last.x, pair.y - last.y);
      this.#d.engine.zoomAt(pair.spread / last.spread, pair.x, pair.y);
    }
    this.#state = "pinching";
    this.#pair = pair;
  }

  /** One finger is left of two: it pans on, and lifting it is not a click. */
  panOn(e: PointerInput): void {
    this.cancel();
    this.#state = "panning";
    this.#start = this.#last = e;
    this.#moved = Number.POSITIVE_INFINITY;
  }

  cancel(): void {
    if (this.#state === "dragging") {
      const last = this.#last;
      // Before the end: in space it says how far away the pointer is.
      const world: WorldPoint = last ? this.#d.engine.toWorld(last.x, last.y) : [0, 0];
      this.#d.engine.endDrag();
      this.#d.hooks.dragEnd(this.#node, ...world);
    }
    this.#d.overlay.hide();
    this.#reset();
  }

  #reset(): void {
    this.#state = "idle";
    this.#last = this.#start = undefined;
    this.#pair = undefined;
    this.#node = -1;
    this.#pending = -1;
    this.#path = [];
    this.#clientPath = [];
  }

  #click(e: PointerInput): void {
    const { engine, hooks, config } = this.#d;
    const hit = engine.pick(e.x, e.y);
    if (hit >= 0) hooks.click(hit);
    else if (config().linkClicks) {
      const link = engine.pickLink(e.x, e.y);
      if (link >= 0) hooks.linkClick(link, e.clientX, e.clientY);
    }
    const mode = config().clickSelection;
    if (mode === "none") return;
    const op = opOf(e);
    const found = engine.selectAt(e.x, e.y, mode === "neighbours", op);
    if (found === "node" || found === "link") {
      hooks.selectionChanged();
    } else if (found === "none" && op === "replace" && engine.hasSelection()) {
      engine.clearSelection();
      hooks.selectionChanged();
    }
  }
}
