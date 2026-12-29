// Web Component: `<sociogram-view>`. Works in any framework, including Angular
// (add `CUSTOM_ELEMENTS_SCHEMA`) and Svelte, and in plain HTML.
//
//   import { defineSociogramElement } from "sociogram/element";
//   defineSociogramElement();                       // call once, in the browser
//
//   const el = document.querySelector("sociogram-view");
//   el.data = { nodeCount: 2, edges: [0, 1] };      // properties, not attributes
//   el.addEventListener("nodeclick", (e) => console.log(e.detail));
//
// Events (all `CustomEvent`): `ready` (detail: the view), `nodehover` (detail:
// index or null), `nodefocus` (the same, for the keyboard), `nodeclick` (detail: index), `error` (detail: `{ error, phase }`).
// Also `nodedragstart`, `nodedrag`, `nodedragend` (detail: `{ index, x, y }`, world
// coordinates) and `selectionchange` (detail: `{ nodes, linkCount }`).
// And `simulationstart`, `simulationpause`, `simulationresume`, `simulationend`
// (detail: null) and `simulationtick` (detail: `{ energy, hoveredIndex?, hoveredPosition? }`).
//
// The class is created inside `defineSociogramElement` because `HTMLElement` does
// not exist on the server: importing this module is safe during server rendering.

import { mountSociogram } from "./mount.js";
import type { Mounted, MountErrorPhase } from "./mount.js";
import type { SelectionTool } from "./pointer.js";
import type { FitViewOptions } from "./camera.js";
import type { ScreenshotOptions } from "./screenshot.js";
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

export interface SociogramErrorDetail {
  error: Error;
  phase: MountErrorPhase;
}

/** The events the element dispatches, with the type of each event's `detail`. */
export interface SociogramElementEventMap {
  /** The view is ready. */
  ready: CustomEvent<SociogramView>;
  /** The node under the pointer changed (`null` = none). */
  nodehover: CustomEvent<number | null>;
  /** The keyboard came to another node (`null`: it left). */
  nodefocus: CustomEvent<number | null>;
  /** A node was clicked (not dragged). */
  nodeclick: CustomEvent<number>;
  /** A node drag started, moved or ended (world coordinates). */
  nodedragstart: CustomEvent<NodeDragEvent>;
  nodedrag: CustomEvent<NodeDragEvent>;
  nodedragend: CustomEvent<NodeDragEvent>;
  /** The selection changed through the pointer or the API. */
  selectionchange: CustomEvent<SelectionChange>;
  /** The simulation started, paused, resumed or ended. */
  simulationstart: CustomEvent<null>;
  simulationpause: CustomEvent<null>;
  simulationresume: CustomEvent<null>;
  simulationend: CustomEvent<null>;
  /** Once per frame in which the layout stepped. */
  simulationtick: CustomEvent<SimulationTick>;
  /** Creating the view failed, data was rejected, or rendering stopped. `phase` tells which. */
  error: CustomEvent<SociogramErrorDetail>;
}

type Options = boolean | AddEventListenerOptions;

/** The element's public surface. */
export interface SociogramElement extends HTMLElement {
  /** The graph. Assign a new object to replace it. */
  data: GraphData | undefined;
  linkFade: LinkFadeMode | undefined;
  /** Drag nodes with the pointer. Default `true`. */
  dragNodes: boolean | undefined;
  /** Indices of pinned nodes. */
  pinnedNodes: ArrayLike<number> | undefined;
  /** Rectangle or lasso selection tool; `"none"` (default) leaves the pointer for dragging and panning. */
  selectionTool: SelectionTool | undefined;
  /** Pauses the simulation. A node drag restarts it; set it again to pause. */
  paused: boolean | undefined;
  /** Force settings; assign a new object to apply changes. */
  layoutSettings: Partial<LayoutSettings> | undefined;
  /** Run the force simulation. Leave unset for automatic. */
  simulationEnabled: boolean | undefined;
  /** In the plane (`2`, default) or in space (`3`, needs WebGPU). A change is animated. */
  dimensions: Dimensions | undefined;
  /** How a graph in space looks. A new object is applied over what was set before. */
  space: SpaceOptions | undefined;
  /** Create-time options. Set before the element is connected, or reconnect it. */
  options: SociogramOptions | undefined;
  /** The underlying view once ready, otherwise `undefined`. */
  readonly view: SociogramView | undefined;
  fitView(options?: FitViewOptions): void;
  reheat(): void;
  /** Rejects when the view is not ready. */
  screenshot(options?: ScreenshotOptions): Promise<Blob>;

  // Typed listeners. `error` would otherwise be typed as the DOM's `ErrorEvent`,
  // which this element never dispatches.
  addEventListener<K extends keyof SociogramElementEventMap>(
    type: K,
    listener: (this: SociogramElement, event: SociogramElementEventMap[K]) => unknown,
    options?: Options,
  ): void;
  // The DOM's own overloads must stay, or `click` and friends lose their types.
  addEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: HTMLElement, event: HTMLElementEventMap[K]) => unknown,
    options?: Options,
  ): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: Options): void;
  removeEventListener<K extends keyof SociogramElementEventMap>(
    type: K,
    listener: (this: SociogramElement, event: SociogramElementEventMap[K]) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: HTMLElement, event: HTMLElementEventMap[K]) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

declare global {
  interface HTMLElementTagNameMap {
    /** Registered by `defineSociogramElement()` under its default tag name. */
    "sociogram-view": SociogramElement;
  }
}

const UPGRADE_PROPERTIES = [
  "data",
  "linkFade",
  "dragNodes",
  "pinnedNodes",
  "selectionTool",
  "paused",
  "layoutSettings",
  "simulationEnabled",
  "dimensions",
  "space",
  "options",
] as const;

/**
 * Register the element (once; later calls return the existing class). Call it
 * in the browser only.
 */
export function defineSociogramElement(tagName = "sociogram-view"): CustomElementConstructor {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") {
    throw new Error("defineSociogramElement must be called in a browser");
  }
  const existing = customElements.get(tagName);
  if (existing !== undefined) return existing;

  class SociogramViewElement extends HTMLElement implements SociogramElement {
    #mounted: Mounted | undefined;
    #host: HTMLDivElement | undefined;
    #data: GraphData | undefined;
    #linkFade: LinkFadeMode | undefined;
    #dragNodes: boolean | undefined;
    #pinnedNodes: ArrayLike<number> | undefined;
    #selectionTool: SelectionTool | undefined;
    #paused: boolean | undefined;
    #layoutSettings: Partial<LayoutSettings> | undefined;
    #simulationEnabled: boolean | undefined;
    #dimensions: Dimensions | undefined;
    #space: SpaceOptions | undefined;
    // Ticks come every frame: the view builds them only once someone listens.
    #wantsTicks = false;
    #options: SociogramOptions | undefined;

    get data(): GraphData | undefined {
      return this.#data;
    }
    set data(value: GraphData | undefined) {
      this.#data = value;
      this.#mounted?.update({ data: value });
    }

    get linkFade(): LinkFadeMode | undefined {
      return this.#linkFade;
    }
    set linkFade(value: LinkFadeMode | undefined) {
      this.#linkFade = value;
      this.#mounted?.update({ linkFade: value });
    }

    get dragNodes(): boolean | undefined {
      return this.#dragNodes;
    }
    set dragNodes(value: boolean | undefined) {
      this.#dragNodes = value;
      this.#mounted?.update({ dragNodes: value });
    }

    get pinnedNodes(): ArrayLike<number> | undefined {
      return this.#pinnedNodes;
    }
    set pinnedNodes(value: ArrayLike<number> | undefined) {
      this.#pinnedNodes = value;
      this.#mounted?.update({ pinnedNodes: value });
    }

    get selectionTool(): SelectionTool | undefined {
      return this.#selectionTool;
    }
    set selectionTool(value: SelectionTool | undefined) {
      this.#selectionTool = value;
      this.#mounted?.update({ selectionTool: value });
    }

    get paused(): boolean | undefined {
      return this.#paused;
    }
    set paused(value: boolean | undefined) {
      this.#paused = value;
      this.#mounted?.update({ paused: value });
    }

    get layoutSettings(): Partial<LayoutSettings> | undefined {
      return this.#layoutSettings;
    }
    set layoutSettings(value: Partial<LayoutSettings> | undefined) {
      this.#layoutSettings = value;
      this.#mounted?.update({ layoutSettings: value });
    }

    get simulationEnabled(): boolean | undefined {
      return this.#simulationEnabled;
    }
    set simulationEnabled(value: boolean | undefined) {
      this.#simulationEnabled = value;
      this.#mounted?.update({ simulationEnabled: value });
    }

    get dimensions(): Dimensions | undefined {
      return this.#dimensions;
    }
    set dimensions(value: Dimensions | undefined) {
      this.#dimensions = value;
      this.#mounted?.update({ dimensions: value });
    }

    get space(): SpaceOptions | undefined {
      return this.#space;
    }
    set space(value: SpaceOptions | undefined) {
      this.#space = value;
      this.#mounted?.update({ space: value });
    }

    get options(): SociogramOptions | undefined {
      return this.#options;
    }
    set options(value: SociogramOptions | undefined) {
      this.#options = value;
    }

    get view(): SociogramView | undefined {
      return this.#mounted?.view;
    }

    fitView(options?: FitViewOptions): void {
      this.#mounted?.view?.fitView(options);
    }
    reheat(): void {
      this.#mounted?.view?.reheat();
    }
    screenshot(options?: ScreenshotOptions): Promise<Blob> {
      const view = this.#mounted?.view;
      return view === undefined ? Promise.reject(new Error("Sociogram is not ready yet")) : view.screenshot(options);
    }

    connectedCallback(): void {
      this.#upgradeProperties();
      if (this.#mounted !== undefined) return;
      const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
      if (this.#host === undefined) {
        const style = this.ownerDocument.createElement("style");
        style.textContent = ":host{display:block;position:relative;width:100%;height:100%}div{position:absolute;inset:0}";
        const host = this.ownerDocument.createElement("div");
        root.append(style, host);
        this.#host = host;
      }
      this.#mounted = mountSociogram(this.#host, {
        options: this.#options,
        initial: {
          data: this.#data,
          linkFade: this.#linkFade,
          dragNodes: this.#dragNodes,
          pinnedNodes: this.#pinnedNodes,
          selectionTool: this.#selectionTool,
          paused: this.#paused,
          layoutSettings: this.#layoutSettings,
          simulationEnabled: this.#simulationEnabled,
          dimensions: this.#dimensions,
          space: this.#space,
        },
        callbacks: () => ({
          onReady: (view) => this.#emit("ready", view),
          onNodeHover: (index) => this.#emit("nodehover", index),
          onNodeFocus: (index) => this.#emit("nodefocus", index),
          onNodeClick: (index) => this.#emit("nodeclick", index),
          onNodeDragStart: (e) => this.#emit("nodedragstart", e),
          onNodeDrag: (e) => this.#emit("nodedrag", e),
          onNodeDragEnd: (e) => this.#emit("nodedragend", e),
          onSelectionChange: (e) => this.#emit("selectionchange", e),
          onSimulationStart: () => this.#emit("simulationstart", null),
          onSimulationPause: () => this.#emit("simulationpause", null),
          onSimulationResume: () => this.#emit("simulationresume", null),
          onSimulationEnd: () => this.#emit("simulationend", null),
          onSimulationTick: this.#wantsTicks ? (e) => this.#emit("simulationtick", e) : undefined,
          onError: (error, phase) => this.#emit<SociogramErrorDetail>("error", { error, phase }),
        }),
      });
    }

    disconnectedCallback(): void {
      this.#mounted?.destroy();
      this.#mounted = undefined;
    }

    // `any`: the interface declares typed overloads; this one implementation serves them all.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    override addEventListener(type: string, listener: any, options?: boolean | AddEventListenerOptions): void {
      super.addEventListener(type, listener, options);
      if (type === "simulationtick" && !this.#wantsTicks) {
        this.#wantsTicks = true; // stays on: removals are not tracked
        this.#mounted?.update({});
      }
    }

    #emit<T>(type: string, detail: T): void {
      this.dispatchEvent(new CustomEvent<T>(type, { detail }));
    }

    // A framework may assign a property before the element class is registered;
    // that value then shadows the accessor. Re-apply it through the accessor.
    #upgradeProperties(): void {
      for (const name of UPGRADE_PROPERTIES) {
        if (Object.prototype.hasOwnProperty.call(this, name)) {
          const value = (this as unknown as Record<string, unknown>)[name];
          delete (this as unknown as Record<string, unknown>)[name];
          (this as unknown as Record<string, unknown>)[name] = value;
        }
      }
    }
  }

  customElements.define(tagName, SociogramViewElement);
  return SociogramViewElement;
}
