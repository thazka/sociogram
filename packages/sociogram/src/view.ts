import { loadWasm } from "./load-wasm.js";
import type { Sociogram } from "./wasm/sociogram_web.js";
import { worldPoint } from "./camera.js";
import { toIndices } from "./indices.js";
import type { DomOverlay } from "./overlay.js";
import { startFrameLoop } from "./frame-loop.js";
import { OP_CODE } from "./pointer-engine.js";
import { wirePointer } from "./pointer-wiring.js";
import { canvasPoint, observeCanvasSize } from "./resize.js";
import { EventHub } from "./event-hub.js";
import { KeyboardMethods } from "./keyboard-methods.js";
import { checkLabels, checkWeights } from "./labels.js";
import { waitForIdle } from "./idle.js";
import { wheelHandler } from "./wheel.js";
import { chooseRenderer, withinCpuLimit } from "./renderer.js";
import type { Renderer } from "./renderer.js";
import { capturePng, drawPng, screenshotScale } from "./screenshot.js";
import type { ScreenshotOptions } from "./screenshot.js";
import type { LinkEventName } from "./link-methods.js";
import { buildTick, SimulationNotifier } from "./simulation-events.js";
import { createEngine } from "./create-options.js";
import type { Engine } from "./create-options.js";
import { applyLinkFade } from "./link-fade.js";
import { mergeSettings, settingsFromArray, settingsToArray, stateFromCode } from "./simulation.js";
import type { LayoutSettings, SimulationEventName, SimulationState } from "./simulation.js";
import type { ClickSelection, PointerMachine, SelectOp, SelectionTool } from "./pointer.js";

const CAPTURE_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 30_000;

import type {
  GraphData,
  LinkFadeMode,
  NodeDragEvent,
  SelectionChange,
  SimulationTick,
  SociogramEvents,
  SociogramOptions,
} from "./types.js";

export type { GraphData, LinkFadeMode, NodeDragEvent, SelectionChange, SimulationTick, SociogramEvents, SociogramOptions };

export { WasmLoadError, WebGpuUnsupportedError } from "./errors.js";

export class SociogramView extends KeyboardMethods {
  readonly #canvas: HTMLCanvasElement;
  readonly #maxPixelRatio: number;
  readonly #events = new EventHub<SociogramEvents>();
  readonly #simulation = new SimulationNotifier({
    observe: () => {
      const engine = this.#engine;
      if (engine === undefined) return undefined;
      return { state: stateFromCode(engine.simulation_state()), ticked: engine.take_ticks() > 0 };
    },
    deliver: (name) => this.#deliverSimulation(name),
  });
  readonly #cleanup: Array<() => void> = [];
  #engine: Sociogram | undefined;
  #stopLoop: (() => void) | undefined;
  #hovered = -1;
  #pointer: { x: number; y: number } | undefined;
  #hoverDirty = false;
  #dragNodes: boolean;
  #tool: SelectionTool = "none";
  #clickSelection: ClickSelection;
  #machine: PointerMachine | undefined;
  #overlay: DomOverlay | undefined;

  readonly #paint: Engine["paint"];
  readonly #cpuLimit: Engine["cpuLimit"];

  private constructor(canvas: HTMLCanvasElement, { engine, paint, cpuLimit }: Engine, maxPixelRatio: number, options: SociogramOptions) {
    super();
    this.#paint = paint;
    this.#cpuLimit = cpuLimit;
    this.#canvas = canvas;
    this.#engine = engine;
    this.#maxPixelRatio = maxPixelRatio;
    this.#dragNodes = options.dragNodes ?? true;
    this.#clickSelection = options.clickSelection ?? "neighbours";
  }

  /** Create a view on `canvas`, without WebGPU on the CPU (see the `renderer` option). */
  static async create(canvas: HTMLCanvasElement, options: SociogramOptions = {}): Promise<SociogramView> {
    const [renderer] = await Promise.all([chooseRenderer(options.renderer), loadWasm(options.wasmUrl)]);
    const engine = await createEngine(canvas, renderer, options);
    const view = new SociogramView(canvas, engine, options.maxPixelRatio ?? Infinity, options);
    view.#attach();
    view.attachKeyboard(options.keyboard, view.#cleanup, () => view.#clickSelection);
    if (options.labels !== undefined) view.setLabels(options.labels);
    if (options.links !== undefined) view.setLinkOptions(options.links); // checked in `createEngine`
    return view;
  }

  get destroyed(): boolean {
    return this.#engine === undefined;
  }

  /** What the view runs on; without WebGPU the size of graphs is limited (see `cpuLimit`). */
  get renderer(): Renderer {
    return this.#live().on_gpu() ? "webgpu" : "cpu";
  }

  /** Replace the graph. Throws on invalid data and keeps the previous graph. */
  setData(data: GraphData): void {
    const engine = this.#live();
    const edges = data.edges instanceof Uint32Array ? data.edges : Uint32Array.from(data.edges);
    const hadSelection = engine.selection_active();
    // Checked first, so a bad label list leaves the previous graph in place.
    const labels = data.labels === undefined ? undefined : checkLabels(data.labels, data.nodeCount);
    const weights = data.labelWeights === undefined ? undefined : checkWeights(data.labelWeights, data.nodeCount);
    const applyStyles = this.planStyles(data, data.nodeCount, Math.floor(edges.length / 2));
    const applyClusters = this.planClusters(data.clusters, data.nodeCount);
    const applyData = this.planNodeData(data.nodeData, data.nodeCount);
    this.sendData(() => engine.set_data(data.nodeCount, edges, data.positions, data.sizes, data.colors, data.positionsZ));
    applyStyles(engine);
    applyClusters(engine);
    if (weights !== undefined) engine.set_label_weights(weights);
    this.labelsData(labels);
    applyData();
    this.graphChanged(hadSelection); // new data starts without a selection
  }

  protected override sendData<T>(call: () => T): T {
    return withinCpuLimit(this.#cpuLimit, call);
  }

  protected cancelGesture(): void {
    this.#machine?.cancel();
  }

  protected graphChanged(hadSelection: boolean): void {
    this.filtersGraphChanged();
    if (hadSelection) this.#emitSelection();
    this.#setHover(-1); // the hovered index belonged to the old graph
    this.#hoverDirty = true; // a resting pointer may be on a new node, which wins over a link
    this.linkDataReplaced();
    this.keyboardGraphChanged();
    this.#syncSimulation();
  }

  protected notify<K extends keyof SociogramEvents>(event: K, ...args: Parameters<SociogramEvents[K]>): void {
    this.#events.emit(event, ...args);
  }

  on<K extends keyof SociogramEvents>(event: K, listener: SociogramEvents[K]): () => void {
    return this.#events.on(event, listener);
  }

  /** Make the layout move again. */
  reheat(): void {
    this.#control((e) => e.reheat());
  }

  pauseSimulation(): void {
    this.#control((e) => e.sim_pause());
  }

  /** Continue a paused simulation (a stopped one needs `startSimulation`). */
  resumeSimulation(): void {
    this.#control((e) => e.sim_resume());
  }

  /** Run with this energy, 0 to 1 (0 is over at once). */
  startSimulation(energy = 1): void {
    if (!Number.isFinite(energy) || energy < 0 || energy > 1) {
      throw new RangeError("startSimulation: energy must be between 0 and 1");
    }
    this.#control((e) => e.sim_start(energy));
  }

  stopSimulation(): void {
    this.#control((e) => e.sim_stop());
  }

  /** One layout step, then stopped. */
  stepSimulation(): void {
    this.#control((e) => e.sim_step());
  }

  get simulationState(): SimulationState {
    return stateFromCode(this.#live().simulation_state());
  }

  /** 0 at full energy, 1 when over. */
  get simulationProgress(): number {
    return this.#live().simulation_progress();
  }

  get simulationAvailable(): boolean {
    return this.#live().simulation_available();
  }

  /** Switch the simulation on or off; the choice stays for later data. */
  setSimulationEnabled(enabled: boolean): void {
    this.#control((e) => e.set_simulation_enabled(enabled ? 1 : 2));
  }

  /** Change some force settings. Throws `RangeError`, changing nothing, on a bad value or unknown key. */
  setLayoutSettings(patch: Partial<LayoutSettings>): void {
    this.#control((e) => {
      const merged = mergeSettings(settingsFromArray(e.layout_settings()), patch);
      e.set_layout_settings(settingsToArray(merged));
    });
  }

  getLayoutSettings(): LayoutSettings {
    return settingsFromArray(this.#live().layout_settings());
  }

  /** Switch node dragging on or off (off: every drag moves the view). */
  setDragNodes(on: boolean): void {
    this.#live();
    this.#dragNodes = on;
  }

  setClickSelection(mode: ClickSelection): void {
    if (mode !== "node" && mode !== "neighbours" && mode !== "none") {
      throw new RangeError(`unknown clickSelection "${String(mode)}"`);
    }
    this.#live();
    this.#clickSelection = mode;
  }

  /** Choose what a drag on the canvas does: nothing special, a rectangle or a lasso. */
  setSelectionTool(tool: SelectionTool): void {
    if (tool !== "none" && tool !== "rectangle" && tool !== "lasso") {
      throw new RangeError(`unknown selection tool "${String(tool)}"`);
    }
    this.#live();
    this.#tool = tool;
    if (tool === "none") this.#machine?.cancel();
  }

  /** Pin exactly these nodes; an empty list unpins all. Throws `RangeError` for an unknown index. */
  setPinnedNodes(indices: ArrayLike<number>): void {
    const engine = this.#live();
    engine.set_pinned(toIndices(indices, engine.node_count()));
  }

  getPinnedNodes(): Uint32Array {
    return Uint32Array.from(this.#live().pinned());
  }

  /** Select these nodes (and the links among them). Throws `RangeError` for an unknown index. */
  setSelection(indices: ArrayLike<number>, mode: SelectOp = "replace"): void {
    const engine = this.#live();
    engine.select_nodes(toIndices(indices, engine.node_count()), OP_CODE[mode]);
    this.#emitSelection();
  }

  getSelection(): Uint32Array {
    return Uint32Array.from(this.#live().selected_nodes());
  }

  clearSelection(): void {
    this.#live().clear_selection();
    this.#emitSelection();
  }

  /** Dim everything outside the selection (default) or draw it normally. */
  setDimUnselected(on: boolean): void {
    this.#live().set_dim_unselected(on);
  }

  /** Where a node is on screen, in CSS pixels relative to the viewport. */
  nodeScreenPosition(index: number): { x: number; y: number } | undefined {
    const p = this.#live().node_screen_position(index);
    if (p.length < 2) return undefined;
    const r = this.#canvas.getBoundingClientRect();
    const ratio = this.#ratio();
    return { x: r.left + (p[0] as number) / ratio, y: r.top + (p[1] as number) / ratio };
  }

  /**
   * Fade out long links; see {@link LinkFadeMode}. Invalid ranges (not finite,
   * negative, `endPx <= startPx`) throw a `RangeError`.
   */
  setLinkFade(mode: LinkFadeMode): void {
    applyLinkFade(this.#live(), mode, this.#ratio());
  }

  /**
   * Resolve when the GPU has finished everything submitted so far (pipelines
   * compiled, buffers uploaded, first layout steps and frame). Rejects if the
   * view is destroyed meanwhile or the GPU does not answer in time.
   */
  async whenIdle(timeoutMs = IDLE_TIMEOUT_MS): Promise<void> {
    this.#live();
    return waitForIdle(() => this.#engine, timeoutMs);
  }

  /**
   * Render the current view offscreen and return it as a PNG. `scale` above 1
   * gives a sharper, larger picture of the same view; `RangeError` for a scale
   * that is not positive or would exceed 8192 pixels.
   */
  async screenshot(options?: ScreenshotOptions): Promise<Blob> {
    const engine = this.#live();
    const scale = screenshotScale(options, this.#canvas.width, this.#canvas.height);
    const labels = options?.labels !== false && this.labelsActive;
    if (labels) this.refreshLabels(engine);
    const decorate = labels ? (ctx: CanvasRenderingContext2D) => this.drawLabels(ctx, scale) : undefined;
    if (this.#paint !== undefined) return drawPng(engine, scale, this.#canvas.width, this.#canvas.height, decorate);
    engine.request_capture(scale);
    return capturePng(() => this.#engine, CAPTURE_TIMEOUT_MS, decorate);
  }

  /** Stop rendering and release the GPU. Safe to call more than once. */
  destroy(): void {
    const engine = this.#engine;
    if (engine === undefined) return;
    this.#simulation.close();
    this.#engine = undefined;
    this.#stopLoop?.();
    this.#stopLoop = undefined;
    this.#machine?.cancel();
    this.#overlay?.hide();
    this.destroyLabels();
    this.destroyImages();
    for (const undo of this.#cleanup.splice(0)) undo();
    this.#events.clear();
    engine.destroy();
    engine.free();
  }

  #control(action: (engine: Sociogram) => void): void {
    action(this.#live());
    this.#syncSimulation();
  }

  #syncSimulation(): void {
    this.#simulation.sync();
  }

  #deliverSimulation(name: SimulationEventName): void {
    const engine = this.#engine;
    if (engine === undefined) return;
    if (name === "tick") {
      // Building the payload costs wasm calls and allocations, every frame.
      if (this.#events.has("simulationTick")) this.#events.emit("simulationTick", buildTick(engine, this.#hovered));
    } else if (name === "start") this.#events.emit("simulationStart");
    else if (name === "pause") this.#events.emit("simulationPause");
    else if (name === "resume") this.#events.emit("simulationResume");
    else this.#events.emit("simulationEnd");
  }

  protected styleEngine(): Sociogram | undefined {
    return this.#engine;
  }

  protected imageFailed(url: string, error: Error): void {
    this.#events.emit("imageError", { url, error });
  }

  protected emitLink<K extends LinkEventName>(name: K, ...args: Parameters<SociogramEvents[K]>): void {
    this.#events.emit(name, ...args);
  }

  protected labelCanvas(): HTMLCanvasElement {
    this.#live();
    return this.#canvas;
  }

  protected cameraEngine(): Sociogram {
    return this.#live();
  }

  protected cameraRatio(): number {
    return this.#ratio();
  }

  /** Drawing-buffer pixels per CSS pixel. */
  #ratio(): number {
    return this.#canvas.width / Math.max(this.#canvas.getBoundingClientRect().width, 1);
  }

  #live(): Sociogram {
    if (this.#engine === undefined) throw new Error("this SociogramView was destroyed");
    return this.#engine;
  }

  #emitCamera(): void {
    // Reading the camera costs a wasm call and an allocation, every frame.
    if (this.#engine === undefined || this.#events.has("cameraChange") === false) return;
    const change = this.nextCameraChange();
    if (change !== undefined) this.#events.emit("cameraChange", change);
  }

  #emitSelection(): void {
    const engine = this.#engine;
    if (engine === undefined) return;
    this.labelsInvalidate();
    this.selectionReplaced();
    this.#events.emit("selectionChange", {
      nodes: Uint32Array.from(engine.selected_nodes()),
      linkCount: engine.selected_link_count(),
    });
  }

  #listen<T extends EventTarget>(target: T, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions): void {
    target.addEventListener(type, fn as EventListener, opts);
    this.#cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
  }

  #attach(): void {
    const canvas = this.#canvas;
    observeCanvasSize(
      canvas,
      this.#maxPixelRatio,
      () => this.#engine !== undefined,
      (width, height, denser) => {
        this.#engine?.resize(width, height, denser);
        this.labelsInvalidate();
      },
      (undo) => this.#cleanup.push(undo),
    );

    const { machine, overlay } = wirePointer({
      canvas,
      engine: this.#live(),
      config: () => ({ dragNodes: this.#dragNodes, tool: this.#tool, clickSelection: this.#clickSelection, linkClicks: this.#events.has("linkClick") }),
      hooks: {
        dragStart: (index, ...world) => {
          this.#events.emit("nodeDragStart", { index, ...worldPoint(world as readonly number[]) });
          // A drag can restart the simulation. Delivering inside the pointer machine would let a
          // listener destroy the view while the machine is still using the engine.
          queueMicrotask(() => this.#syncSimulation());
        },
        drag: (index, ...world) => this.#events.emit("nodeDrag", { index, ...worldPoint(world as readonly number[]) }),
        dragEnd: (index, ...world) => this.#events.emit("nodeDragEnd", { index, ...worldPoint(world as readonly number[]) }),
        click: (index) => this.nodeClicked(index),
        linkClick: (index, x, y) => this.linkClicked(index, x, y),
        selectionChanged: () => this.#emitSelection(),
      },
      toCanvas: (e) => canvasPoint(this.#canvas, e),
      listen: (target, type, fn, options) => this.#listen(target, type, fn, options),
      undo: (fn) => this.#cleanup.push(fn),
      onPointerMove: (pointer, gesture) => {
        this.#pointer = pointer;
        if (!gesture) this.#hoverDirty = true;
        this.linkPointerMoved(pointer, performance.now());
      },
      onLeave: () => {
        this.#pointer = undefined;
        this.#setHover(-1);
        this.linkPointerLeft();
      },
    });
    this.#machine = machine;
    this.#overlay = overlay;

    const onWheel = wheelHandler(() => this.#engine, (e) => canvasPoint(this.#canvas, e), () => this.#pointerStale());
    this.#listen(canvas, "wheel", onWheel, { passive: false });
    this.#listen(canvas, "contextmenu", (e: MouseEvent) => {
      if (this.#events.has("linkContextMenu") && this.linkContext(e, canvasPoint(this.#canvas, e))) e.preventDefault();
    });

    this.#stopLoop = startFrameLoop({
      engine: () => this.#engine,
      paint: this.#paint,
      afterFrame: () => {
        this.#syncSimulation();
        this.#emitCamera();
        // Code moves the camera too: what a resting pointer is on changes with it.
        if (this.#engine !== undefined && this.#pointer !== undefined && this.cameraMoved()) this.#pointerStale();
      },
      snapshotEvery: () => this.snapshotEvery,
      afterSnapshot: (engine, updated) => {
        this.updateLabels(engine, updated);
        this.updateKeyboard(engine);
        if (this.#hoverDirty && this.#pointer !== undefined && !machine.busy) {
          this.#hoverDirty = false;
          this.#setHover(engine.pick(this.#pointer.x, this.#pointer.y));
        }
        this.updateLinkHover(engine, performance.now(), updated, this.#hovered, machine.busy);
      },
      failed: (error) => this.#events.emit("error", error),
    });
  }

  /** Something moved under the pointer: look again for what it is on. */
  #pointerStale(): void {
    this.#hoverDirty = true;
    this.linkPointerMoved(this.#pointer, performance.now());
  }

  #setHover(index: number): void {
    if (index === this.#hovered) return;
    this.#hovered = index;
    this.labelsHover(index);
    this.#canvas.style.cursor = index >= 0 ? "pointer" : "";
    this.#events.emit("nodeHover", index >= 0 ? index : null);
  }
}
