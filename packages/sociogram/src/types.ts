// The public data and event types of `SociogramView`. They live in their own
// file so `view.ts` stays small; `view.ts` re-exports them, so importing them
// from either place works.

import type { CameraChange } from "./camera.js";
import type { ClusterSpec, ClusterValue } from "./cluster-spec.js";
import type { KeyboardOptions } from "./keyboard.js";
import type { LabelOptions } from "./labels.js";
import type { LinkOptions } from "./link-options.js";
import type { NodeData } from "./search.js";
import type { StyleSpecs } from "./style-spec.js";
import type { ClickSelection, SelectLinkOnClick } from "./pointer.js";
import type { CpuLimit, Renderer } from "./renderer.js";
import type { LayoutSettings } from "./simulation.js";
import type { Dimensions, SpaceOptions } from "./space-methods.js";

export interface GraphData extends StyleSpecs {
  nodeCount: number;
  /** Flat `[source, target, source, target, ...]`. */
  edges: ArrayLike<number> | Uint32Array;
  /** Two numbers per node. Random if omitted. */
  positions?: Float32Array;
  /** The third coordinate, one number per node, for a graph in space (see `dimensions`). */
  positionsZ?: Float32Array;
  /** One radius per node, in pixels at zoom 1. */
  sizes?: Float32Array;
  /** RGBA (0..1), four numbers per node. */
  colors?: Float32Array;
  /** One text per node (not copied: do not change it afterwards). Drawn as labels; see `setLabels`. */
  labels?: readonly string[];
  /** One finite number per node that ranks labels. Default: `sizes` if given, otherwise the number of links. */
  labelWeights?: ArrayLike<number>;
  /** Pull nodes into clusters and name them (see `setClusters`). */
  clusters?: ClusterSpec;
  /** Columns about the nodes, one entry per node, for search (see `setNodeData`). */
  nodeData?: NodeData;
}

/** What `updateData` changes. All indices are those from before the call. */
export interface GraphChange {
  addNodes?: {
    count: number;
    /** Two numbers per added node. Left out: next to the neighbours, else in the middle. */
    positions?: Float32Array;
    /** The third coordinate, one number per added node; only together with `positions`. */
    positionsZ?: Float32Array;
    /** One radius per added node. */
    sizes?: Float32Array;
    /** RGBA (0..1), four numbers per added node. */
    colors?: Float32Array;
    labels?: readonly string[];
    labelWeights?: ArrayLike<number>;
    /** The cluster of every added node, by the name of an existing cluster (see `setClusters`); left out: none. */
    clusters?: readonly ClusterValue[];
    /** Values of the node columns for the added nodes; a column left out stays empty for them. */
    data?: NodeData;
  };
  /** Flat `[source, target, ...]`; the k-th added node is `nodeCount + k`. */
  addLinks?: ArrayLike<number>;
  removeNodes?: ArrayLike<number>;
  removeLinks?: ArrayLike<number>;
  /**
   * How hard the layout is warmed so the change settles, 0 to 1. Default `0.3`;
   * `0` leaves the layout as it is (added nodes stay where they were put). A
   * paused, stopped or switched off simulation stays so either way.
   */
  impulse?: number;
}

export interface GraphUpdate {
  /** The new index of every node there was, -1 if it was removed. */
  nodeMap: Int32Array;
  /** The same for links. */
  linkMap: Int32Array;
  nodeCount: number;
  linkCount: number;
  /** Added nodes and links come after the kept ones. */
  firstNewNode: number;
  firstNewLink: number;
}

/**
 * How long links fade out (they dominate the cost of drawing large graphs).
 *
 * - `"auto"` (default): nothing changes for small graphs; graphs with 50,000 or
 *   more links fade links between 1/8 and 3/8 of the viewport size, and shorter
 *   ones too while the picture moves, if that is needed to keep it smooth.
 * - `"off"`: always draw every link at full strength.
 * - `{ startPx, endPx }`: fade between these on-screen lengths, in CSS pixels.
 */
export type LinkFadeMode = "auto" | "off" | { startPx: number; endPx: number };

export interface SociogramOptions {
  /** Where to load `sociogram_web_bg.wasm` from. Defaults to next to the module. */
  wasmUrl?: string | URL;
  /**
   * What computes and draws. `"auto"` (default) takes WebGPU, or the CPU and a
   * 2D canvas where there is none. `"webgpu"` rejects with
   * `WebGpuUnsupportedError` instead; `"cpu"` never uses the GPU.
   */
  renderer?: Renderer | "auto";
  /**
   * The largest graph shown without WebGPU, where a larger one would not move
   * smoothly: `setData` throws `CpuLimitError` for it. Default 3,000 nodes and
   * 9,000 links; `false` takes any size. With WebGPU it has no effect.
   */
  cpuLimit?: CpuLimit | false;
  /** Show the graph in the plane (`2`, default) or in space (`3`, needs WebGPU); see `setDimensions`. */
  dimensions?: Dimensions;
  /** How a graph in space looks; see `setSpaceOptions`. */
  space?: SpaceOptions;
  /** Upper bound for the device pixel ratio used for the drawing buffer. */
  maxPixelRatio?: number;
  /** Dragging a node moves it, dragging empty canvas pans (or turns a graph in space). Default `true`. */
  dragNodes?: boolean;
  /** Layout temperature (0 to 1) kept while a node is dragged, so the graph reacts. Default `0.3`. */
  dragHeat?: number;
  /** What clicking a node selects. Default `"neighbours"`: the node and the nodes linked to it. */
  clickSelection?: ClickSelection;
  /**
   * What clicking a link selects: the link and its two nodes (`true`, default),
   * the link alone (`"single"`) or nothing (`false`). No effect with `clickSelection: "none"`.
   */
  selectLinkOnClick?: SelectLinkOnClick;
  /**
   * Reach the graph with Tab and use it with the keyboard. Default `true`; an
   * object changes what screen readers say.
   */
  keyboard?: boolean | KeyboardOptions;
  /** Dim everything outside the selection. Default `true`. */
  dimUnselected?: boolean;
  /** Run the force simulation. Omit for automatic: on when there are links or the data has no positions. */
  simulationEnabled?: boolean;
  /** Force settings applied when the view is created. */
  layout?: Partial<LayoutSettings>;
  /** Label options applied when the view is created. */
  labels?: LabelOptions;
  /** The look shared by all links, applied when the view is created. */
  links?: LinkOptions;
}

/** A node drag started, moved or ended. `x` and `y` are world coordinates, and so is `z`, in space only. */
export interface NodeDragEvent {
  index: number;
  x: number;
  y: number;
  z?: number;
}

export interface SelectionChange {
  /** Indices of the selected nodes. */
  nodes: Uint32Array;
  /** Number of selected links (self-loops included). */
  linkCount: number;
}

/** A link clicked or right-clicked. `source` and `target` are the nodes it joins. */
export interface LinkEvent {
  index: number;
  source: number;
  target: number;
  /** Where the pointer was, in CSS pixels of the page. */
  clientX: number;
  clientY: number;
}

export interface SociogramEvents {
  /** Fired when the node under the pointer changes (`null` = none). */
  nodeHover: (index: number | null) => void;
  /** The keyboard came to another node (`null`: it left the graph, or the mouse took over). */
  nodeFocus: (index: number | null) => void;
  /** Fired for a click (not a drag) on a node, or Enter with the keyboard. */
  nodeClick: (index: number) => void;
  nodeDragStart: (e: NodeDragEvent) => void;
  nodeDrag: (e: NodeDragEvent) => void;
  nodeDragEnd: (e: NodeDragEvent) => void;
  /** The selection changed through the pointer or the API. */
  selectionChange: (e: SelectionChange) => void;
  simulationStart: () => void;
  simulationPause: () => void;
  simulationResume: () => void;
  /** The simulation stopped: cooled down, stopped, stepped or switched off. */
  simulationEnd: () => void;
  /** Once per frame in which the layout stepped. */
  simulationTick: (e: SimulationTick) => void;
  /**
   * The camera moved (pan, zoom, fit or animation): once per drawn frame, plus
   * once with the starting position. Nothing is computed while nobody listens.
   */
  cameraChange: (e: CameraChange) => void;
  /** The link under the pointer changed (`null` = none). Fires after the pointer rests for a moment. */
  linkHover: (index: number | null) => void;
  /** A click on a link (not on a node). */
  linkClick: (e: LinkEvent) => void;
  /** A right click on a link (not on a node). The browser menu is suppressed while someone listens. */
  linkContextMenu: (e: LinkEvent) => void;
  /** A colour or size style, or the graph under it, changed: read `getLegend` again. */
  styleChange: () => void;
  /** The graph or its node columns changed. */
  dataChange: () => void;
  /**
   * Filters were set (`"filter"`), or dropped because something else selected
   * (`"selection"`) or the graph changed (`"data"`).
   */
  filterChange: (e: { filters: string[]; reason: "filter" | "selection" | "data" }) => void;
  /** A node picture could not be loaded (the node keeps its shape). */
  imageError: (e: { url: string; error: Error }) => void;
  /** Fired once if the render loop stopped because of an error. */
  error: (error: Error) => void;
}

export interface SimulationTick {
  /** Layout energy, 0..1. */
  energy: number;
  /** The node under the pointer, if any, with its world position. */
  hoveredIndex?: number;
  hoveredPosition?: { x: number; y: number; z?: number };
}
