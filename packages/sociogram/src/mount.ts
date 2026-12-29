// Lifecycle helper shared by the React, Vue and Web Component wrappers.
//
// Frameworks mount and unmount components synchronously, while creating a view
// is asynchronous (it loads WebAssembly and asks the GPU for a device). The
// classic bugs live in that gap: a component that unmounts before `create()`
// resolves leaks a GPU context, and React StrictMode mounts, unmounts and
// mounts again on purpose. This helper owns that state machine once, so the
// wrappers stay thin and the behaviour is tested in one place.
//
// It creates its own canvas inside the container for every mount. A canvas that
// has had a WebGPU context must not be shared between a destroyed view and its
// replacement, and the framework never touches the canvas it did not render.

import { CpuLimitError } from "./errors.js";
import type { SelectionTool } from "./pointer.js";
import type { LayoutSettings } from "./simulation.js";
import type { Dimensions, SpaceOptions } from "./space-methods.js";
import type {
  GraphData,
  LinkFadeMode,
  NodeDragEvent,
  SelectionChange,
  SimulationTick,
  SociogramOptions,
  SociogramView,
} from "./view.js";

/**
 * Where an error came from. Only `"create"` leaves nothing on screen; see also
 * {@link MountCallbacks.onUnavailable}.
 *
 * - `"create"`: the view could not be created (for example `WasmLoadError`).
 * - `"data"`: a prop such as `data` or `linkFade` was rejected; the previous state stays.
 * - `"render"`: the render loop stopped.
 * - `"callback"`: the host's own `onReady` callback threw.
 */
export type MountErrorPhase = "create" | "data" | "render" | "callback";

export interface MountCallbacks {
  /** The view is ready; use it for imperative calls (`fitView`, `screenshot`). */
  onReady?: (view: SociogramView) => void;
  onError?: (error: Error, phase: MountErrorPhase) => void;
  /**
   * There is no graph to show: the view could not be created, or `data` is too
   * large without WebGPU. Show something else until this is called with
   * `undefined`: other data was accepted.
   */
  onUnavailable?: (error: Error | undefined) => void;
  onNodeHover?: (index: number | null) => void;
  /** The keyboard came to another node (`null`: it left). */
  onNodeFocus?: (index: number | null) => void;
  onNodeClick?: (index: number) => void;
  onNodeDragStart?: (e: NodeDragEvent) => void;
  onNodeDrag?: (e: NodeDragEvent) => void;
  onNodeDragEnd?: (e: NodeDragEvent) => void;
  onSelectionChange?: (e: SelectionChange) => void;
  onSimulationStart?: () => void;
  onSimulationPause?: () => void;
  onSimulationResume?: () => void;
  onSimulationEnd?: () => void;
  /**
   * Ticks arrive every frame, so the helper subscribes to them only while this
   * is defined at the time of an update.
   */
  onSimulationTick?: ((e: SimulationTick) => void) | undefined;
}

/** What the wrapper wants on screen. Every field is optional. */
export interface MountProps {
  /** Applied when the reference changes. Pass a new object to replace the graph. */
  data?: GraphData | undefined;
  linkFade?: LinkFadeMode | undefined;
  /** Drag nodes with the pointer. Default `true`. */
  dragNodes?: boolean | undefined;
  /** Indices of pinned nodes. The same array reference is applied once. */
  pinnedNodes?: ArrayLike<number> | undefined;
  selectionTool?: SelectionTool | undefined;
  /** Pause the simulation. A change back to `false` resumes it. */
  paused?: boolean | undefined;
  /** Force settings. The same object is applied once. */
  layoutSettings?: Partial<LayoutSettings> | undefined;
  /** Run the force simulation. Leave out for automatic. */
  simulationEnabled?: boolean | undefined;
  /** In the plane or in space. The graph begins there; a change later is animated. */
  dimensions?: Dimensions | undefined;
  /** How a graph in space looks. The same object is applied once. */
  space?: SpaceOptions | undefined;
}

/** The parts of the DOM and of `SociogramView` this helper needs, so tests can fake them. */
export interface MountDeps {
  create: (canvas: HTMLCanvasElement, options: SociogramOptions) => Promise<SociogramView>;
  createCanvas: (container: HTMLElement) => HTMLCanvasElement;
}

export interface MountConfig {
  options?: SociogramOptions | undefined;
  /**
   * Read at the moment an event happens, so the latest callbacks are used
   * without remounting when a parent re-renders with new closures.
   */
  callbacks?: () => MountCallbacks;
  initial?: MountProps | undefined;
}

export interface Mounted {
  /** Apply new props. Safe to call before the view is ready: the latest values win. */
  update(props: MountProps): void;
  /** Stop everything and release the GPU. Idempotent. Nothing is called back afterwards. */
  destroy(): void;
  /** The view once it is ready, `undefined` before that and after `destroy()`. */
  readonly view: SociogramView | undefined;
  /**
   * Resolves with the view once it exists and the GPU has finished the data
   * applied so far (pipelines compiled, graph uploaded, first frame drawn).
   * Resolves `undefined`, never rejects, if creation failed or the mount was
   * destroyed first; the failure itself goes to `onError`. Data passed to
   * `update` afterwards is not awaited.
   */
  readonly ready: Promise<SociogramView | undefined>;
}

const defaultDeps: MountDeps = {
  // Loaded on demand: the engine (and its WebAssembly glue) is only touched in
  // the browser, never while a server renders the page, and bundlers can put it
  // in its own chunk.
  create: async (canvas, options) => (await import("./view.js")).SociogramView.create(canvas, options),
  createCanvas: (container) => {
    const canvas = container.ownerDocument.createElement("canvas");
    // Fill the container; the host decides the size.
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.touchAction = "none";
    container.appendChild(canvas);
    return canvas;
  },
};

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

export function mountSociogram(
  container: HTMLElement,
  config: MountConfig = {},
  deps: MountDeps = defaultDeps,
): Mounted {
  const canvas = deps.createCanvas(container);
  const callbacks = (): MountCallbacks => config.callbacks?.() ?? {};

  let destroyed = false;
  let view: SociogramView | undefined;
  const unsubscribe: Array<() => void> = [];

  // Latest wanted props, and what is already applied to the view.
  let wanted: MountProps = { ...config.initial };
  let appliedData: GraphData | undefined;
  let appliedFade: LinkFadeMode | undefined;
  let fadeApplied = false;
  let appliedDrag: boolean | undefined;
  let appliedPins: ArrayLike<number> | undefined;
  let appliedTool: SelectionTool | undefined;
  let appliedEnabled: boolean | undefined;
  let appliedSettings: Partial<LayoutSettings> | undefined;
  let appliedDimensions: Dimensions | undefined;
  let appliedSpace: SpaceOptions | undefined;
  // The props the view begins with are in place.
  let begun = false;
  // The pause is in effect, as far as this helper knows.
  let paused = false;
  let offTick: (() => void) | undefined;
  // `onUnavailable` was told about an error that still stands.
  let unavailable = false;

  const report = (e: unknown, phase: MountErrorPhase): void => {
    if (destroyed) return;
    const error = toError(e);
    if (phase === "create" || error instanceof CpuLimitError) {
      unavailable = true;
      callbacks().onUnavailable?.(error);
    }
    callbacks().onError?.(error, phase);
  };

  const apply = (): void => {
    if (view === undefined || destroyed) return;
    // A view call can run host code (events), and that code may destroy the mount:
    // check `destroyed` after every block that calls the view.
    // Ticks come every frame, so they are subscribed only while the host listens.
    const wantsTicks = callbacks().onSimulationTick !== undefined;
    if (wantsTicks && offTick === undefined) {
      offTick = view.on("simulationTick", (e) => callbacks().onSimulationTick?.(e));
    } else if (!wantsTicks && offTick !== undefined) {
      offTick();
      offTick = undefined;
    }
    const { data, linkFade } = wanted;
    // Settings must be known before data: the layout space is sized from them on load.
    if (wanted.simulationEnabled !== undefined && wanted.simulationEnabled !== appliedEnabled) {
      appliedEnabled = wanted.simulationEnabled;
      paused = false; // switching on restarts a running simulation
      view.setSimulationEnabled(wanted.simulationEnabled);
      if (destroyed) return;
    }
    if (wanted.layoutSettings !== undefined && wanted.layoutSettings !== appliedSettings) {
      appliedSettings = wanted.layoutSettings;
      paused = false; // pausing a stopped simulation does nothing, new settings may start it
      try {
        view.setLayoutSettings(wanted.layoutSettings);
      } catch (e) {
        report(e, "data");
      }
      if (destroyed) return;
    }
    if (wanted.space !== undefined && wanted.space !== appliedSpace) {
      appliedSpace = wanted.space;
      try {
        view.setSpaceOptions(wanted.space);
      } catch (e) {
        report(e, "data");
      }
      if (destroyed) return;
    }
    // Before data, so that a new graph is laid out where it is shown.
    if (wanted.dimensions !== undefined && wanted.dimensions !== appliedDimensions) {
      appliedDimensions = wanted.dimensions;
      try {
        view.setDimensions(wanted.dimensions, begun ? undefined : { duration: 0 });
      } catch (e) {
        report(e, "data");
      }
      if (destroyed) return;
    }
    begun = true;
    if (data !== undefined && data !== appliedData) {
      appliedData = data; // remember even on failure: do not retry the same bad object forever
      paused = false; // new data starts running
      try {
        view.setData(data);
        appliedPins = undefined; // new data starts unpinned: apply the pins again below
        if (unavailable && !destroyed) {
          unavailable = false;
          callbacks().onUnavailable?.(undefined);
        }
      } catch (e) {
        report(e, "data");
      }
      if (destroyed) return;
    }
    if (linkFade !== undefined && (!fadeApplied || !sameFade(linkFade, appliedFade))) {
      fadeApplied = true;
      appliedFade = linkFade;
      try {
        view.setLinkFade(linkFade);
      } catch (e) {
        report(e, "data");
      }
    }
    if (wanted.dragNodes !== undefined && wanted.dragNodes !== appliedDrag) {
      appliedDrag = wanted.dragNodes;
      view.setDragNodes(wanted.dragNodes);
    }
    if (wanted.selectionTool !== undefined && wanted.selectionTool !== appliedTool) {
      appliedTool = wanted.selectionTool;
      try {
        view.setSelectionTool(wanted.selectionTool);
      } catch (e) {
        report(e, "data");
      }
    }
    if (wanted.pinnedNodes !== undefined && wanted.pinnedNodes !== appliedPins) {
      appliedPins = wanted.pinnedNodes; // remember even on failure, like data
      try {
        view.setPinnedNodes(wanted.pinnedNodes);
      } catch (e) {
        report(e, "data");
      }
      if (destroyed) return;
    }
    // Last, so it also applies to what the blocks above just changed.
    if (wanted.paused !== undefined && wanted.paused !== paused) {
      paused = wanted.paused;
      if (wanted.paused) view.pauseSimulation();
      else view.resumeSimulation();
    }
  };

  // `ready` never rejects: failures are reported through `onError`, and a
  // promise nobody awaits must not raise an unhandled rejection.
  const ready = deps
    .create(canvas, { ...config.options })
    .then(async (created): Promise<SociogramView | undefined> => {
      if (destroyed) {
        // Unmounted while the GPU was still starting: give everything back.
        created.destroy();
        return undefined;
      }
      view = created;
      unsubscribe.push(
        created.on("nodeHover", (i) => callbacks().onNodeHover?.(i)),
        created.on("nodeFocus", (i) => callbacks().onNodeFocus?.(i)),
        created.on("nodeClick", (i) => callbacks().onNodeClick?.(i)),
        created.on("nodeDragStart", (e) => callbacks().onNodeDragStart?.(e)),
        created.on("nodeDrag", (e) => callbacks().onNodeDrag?.(e)),
        created.on("nodeDragEnd", (e) => callbacks().onNodeDragEnd?.(e)),
        created.on("selectionChange", (e) => callbacks().onSelectionChange?.(e)),
        created.on("simulationStart", () => callbacks().onSimulationStart?.()),
        created.on("simulationPause", () => callbacks().onSimulationPause?.()),
        created.on("simulationResume", () => callbacks().onSimulationResume?.()),
        created.on("simulationEnd", () => callbacks().onSimulationEnd?.()),
        created.on("error", (e) => report(e, "render")),
      );
      apply();
      try {
        callbacks().onReady?.(created);
      } catch (e) {
        report(e, "callback"); // the host's bug must not unmount a working view
      }
      try {
        await created.whenIdle();
      } catch (e) {
        // Destroyed meanwhile (not an error) or the GPU never answered.
        if (!destroyed) report(e, "render");
        return undefined;
      }
      return destroyed ? undefined : created;
    })
    .catch((e: unknown) => {
      report(e, "create");
      return undefined;
    });

  return {
    ready,
    update(props) {
      if (destroyed) return;
      wanted = { ...wanted, ...definedOnly(props) };
      apply();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const off of unsubscribe.splice(0)) off();
      offTick?.();
      offTick = undefined;
      view?.destroy();
      view = undefined;
      canvas.remove();
    },
    get view() {
      return view;
    },
  };
}

function definedOnly(props: MountProps): MountProps {
  const out: MountProps = {};
  if (props.data !== undefined) out.data = props.data;
  if (props.linkFade !== undefined) out.linkFade = props.linkFade;
  if (props.dragNodes !== undefined) out.dragNodes = props.dragNodes;
  if (props.pinnedNodes !== undefined) out.pinnedNodes = props.pinnedNodes;
  if (props.selectionTool !== undefined) out.selectionTool = props.selectionTool;
  if (props.paused !== undefined) out.paused = props.paused;
  if (props.layoutSettings !== undefined) out.layoutSettings = props.layoutSettings;
  if (props.simulationEnabled !== undefined) out.simulationEnabled = props.simulationEnabled;
  if (props.dimensions !== undefined) out.dimensions = props.dimensions;
  if (props.space !== undefined) out.space = props.space;
  return out;
}

function sameFade(a: LinkFadeMode, b: LinkFadeMode | undefined): boolean {
  if (b === undefined) return false;
  if (typeof a === "string" || typeof b === "string") return a === b;
  return a.startPx === b.startPx && a.endPx === b.endPx;
}
