// The keyboard on the graph, in its own base class so the view file stays
// small: `keyboard.ts` decides, this does it with the engine.

import { DataMethods } from "./data-methods.js";
import { KeyTurn } from "./key-turn.js";
import { KeyboardLayer } from "./keyboard-layer.js";
import { KeyboardCursor, resolveKeyboard } from "./keyboard.js";
import type { KeyboardOptions } from "./keyboard.js";
import { reducedMotion } from "./motion.js";
import type { ClickSelection, SelectOp } from "./pointer.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** CSS pixels: a node closer to the edge of the canvas than this is brought to the middle. */
const EDGE = 40;
const MOVE_MS = 250;
/** While a ring follows a moving node, positions are read this often (in frames). */
const RING_SNAPSHOT_EVERY = 2;

export abstract class KeyboardMethods extends DataMethods {
  #cursor: KeyboardCursor | undefined;
  #layer: KeyboardLayer | undefined;
  #turn: KeyTurn | undefined;
  /** The node with the ring, or -1 while the keyboard is elsewhere. */
  #ringed = -1;

  /** `cleanup` collects what is to be undone when the view is destroyed. */
  protected attachKeyboard(option: boolean | KeyboardOptions | undefined, cleanup: Array<() => void>, clickMode: () => ClickSelection): void {
    const options = resolveKeyboard(option);
    if (options === undefined) return;
    const canvas = this.labelCanvas();
    const layer = (this.#layer = new KeyboardLayer(canvas, options.label));
    const cursor = (this.#cursor = new KeyboardCursor({
      beside: (index, dx, dy) => this.cameraEngine().node_beside(index, dx, dy),
      first: () => this.cameraEngine().selected_nodes()[0] ?? this.cameraEngine().node_at_middle(),
      neighbors: (index) => this.getNeighbors(index),
      show: (index) => {
        // A listener may have destroyed the view.
        if (this.styleEngine() === undefined) return;
        const selected = this.cameraEngine().selected_nodes().includes(index);
        layer.say(options.describe({ index, label: this.labelTexts()?.[index], neighbors: this.getNeighbors(index).length, selected }));
        this.#bringIntoView(index);
        this.#setRing(index);
      },
      click: (index, op) => this.#click(index, op, clickMode()),
      clearSelection: () => {
        const had = this.cameraEngine().selection_active();
        if (had) this.clearSelection();
        return had;
      },
      look: (dx, dy) => {
        const ratio = this.cameraRatio();
        this.cameraEngine().pan_by(-dx * ratio, -dy * ratio);
      },
      zoom: (factor) => {
        const at = this.#ringed >= 0 ? this.#place(this.#ringed) : undefined;
        // Around the current node, so that it stays in view.
        const [x, y] = at?.inside === true ? [at.x, at.y] : [canvas.clientWidth / 2, canvas.clientHeight / 2];
        const ratio = this.cameraRatio();
        this.cameraEngine().zoom_at(factor, x * ratio, y * ratio);
      },
      fit: () => this.resetView({ duration: this.#duration() }),
    }));

    // Half a turn is as far as the canvas is high, in drawing-buffer pixels.
    const pixels = (degrees: number): number => (degrees / 180) * canvas.height;
    const turn = (this.#turn = new KeyTurn({
      inSpace: () => this.dimensions === 3,
      turn: (right, up) => this.cameraEngine().turn_by(-pixels(right), pixels(up)),
      glide: (right, up) => this.cameraEngine().spin(-pixels(right), pixels(up)),
      calm: reducedMotion,
    }));

    const listen = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void): void => {
      canvas.addEventListener(type, fn);
      cleanup.push(() => canvas.removeEventListener(type, fn));
    };
    listen("keydown", (e) => {
      if (!e.defaultPrevented && (cursor.press(e) || turn.press(e))) e.preventDefault();
    });
    listen("keyup", (e) => turn.release(e.code));
    // Not for a mouse press, which focuses the canvas too.
    listen("focus", () => {
      if (canvas.matches(":focus-visible")) cursor.enter();
    });
    listen("blur", () => {
      turn.stop();
      this.#setRing(-1);
    });
    listen("pointerdown", () => this.#setRing(-1));
    cleanup.push(() => {
      this.#ringed = -1;
      layer.destroy();
    });
  }

  /** The pointer clicked a node: the keyboard goes on from there. */
  protected nodeClicked(index: number): void {
    this.#cursor?.place(index);
    this.notify("nodeClick", index);
  }

  /** Once per frame: the ring stays around its node, and a key that is held down turns the graph. */
  protected updateKeyboard(engine: Sociogram): void {
    this.#turn?.frame(() => performance.now());
    if (this.#ringed < 0) return;
    const at = this.#place(this.#ringed, engine);
    if (at !== undefined) this.#layer?.ring(at.x, at.y, at.radius);
  }

  protected override get snapshotEvery(): number {
    return this.#ringed >= 0 ? RING_SNAPSHOT_EVERY : super.snapshotEvery;
  }

  /** New data: the current node is gone. */
  protected override labelsData(texts: readonly string[] | undefined): void {
    super.labelsData(texts);
    this.#cursor?.place(-1);
  }

  protected override labelsRemap(nodeMap: Int32Array, count: number, added: readonly string[] | undefined): void {
    super.labelsRemap(nodeMap, count, added);
    this.#cursor?.remap(nodeMap);
  }

  /** After the graph changed: the ring goes with its node, or away. */
  protected keyboardGraphChanged(): void {
    if (this.#ringed >= 0) this.#setRing(this.#cursor?.index ?? -1);
  }

  #setRing(index: number): void {
    const before = this.#ringed;
    this.#ringed = index;
    if (index < 0) this.#layer?.hide();
    this.labelsHover(index);
    if (index !== before) this.notify("nodeFocus", index < 0 ? null : index);
  }

  #click(index: number, op: SelectOp, mode: ClickSelection): void {
    this.notify("nodeClick", index);
    // A listener may have destroyed the view or replaced the graph.
    if (this.styleEngine() === undefined || this.#cursor?.index !== index) return;
    if (mode === "none") return;
    this.setSelection(mode === "neighbours" ? [index, ...this.getNeighbors(index)] : [index], op);
  }

  /** Where a node is in the canvas, in CSS pixels. */
  #place(index: number, engine: Sociogram = this.cameraEngine()): { x: number; y: number; radius: number; inside: boolean } | undefined {
    const p = engine.node_screen_position(index);
    if (p.length < 2) return undefined;
    const ratio = this.cameraRatio();
    const [x, y] = [(p[0] as number) / ratio, (p[1] as number) / ratio];
    const { clientWidth, clientHeight } = this.labelCanvas();
    const inside = x >= 0 && y >= 0 && x <= clientWidth && y <= clientHeight;
    return { x, y, radius: engine.node_screen_radius(index) / ratio, inside };
  }

  #bringIntoView(index: number): void {
    const at = this.#place(index);
    const { clientWidth: w, clientHeight: h } = this.labelCanvas();
    const near = (v: number, size: number): boolean => Math.min(v, size - v) < Math.min(EDGE, size / 4);
    // In space a node without a place is behind the camera.
    if (at === undefined ? this.dimensions === 3 : near(at.x, w) || near(at.y, h)) this.cameraEngine().zoom_to_node(index, this.#duration(), -1);
  }

  #duration(): number {
    return reducedMotion() ? 0 : MOVE_MS;
  }
}
