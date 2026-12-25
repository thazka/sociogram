// The element behind `<sociogram-histogram>` and `<sociogram-timeline>`: bars
// over an axis, and a range that can be picked by dragging or with the arrow
// keys. A `RangeKind` says what the values are and how they read.
//
// A picked range is a filter of the view (`view.setFilter`): with several
// charts, the selection is the nodes that are in every range.

import { barAt, barRange, barsOf, countsOf, draggedRange, itemsIn, rangeSpan } from "./histogram-data.js";
import type { Bins, BinSettings, Drag, Range } from "./histogram-data.js";
import type { RangeChartElement, RangeChartSettings } from "./range-settings.js";
import { RangePicture } from "./range-picture.js";
import { sameSetting } from "./search-settings.js";
import type { Tick } from "./time-data.js";
import type { SociogramView } from "./view.js";
import { upgradeProperties, ViewLink } from "./view-link.js";

/** A chart as its kind works on it. */
export interface RangeChart<S> {
  readonly host: HTMLElement;
  readonly settings: Readonly<S>;
  /** The bars there are now, `undefined` without data. */
  readonly bins: Bins | undefined;
  readonly range: Range | undefined;
  /** Holds the chart; controls go in front of it. */
  readonly row: HTMLElement;
  /** Show and apply a range; tells `brush`. */
  apply(range: Range | undefined): void;
  /** Tell `selection`: the range will stay as it is now. */
  settled(): void;
  emit(type: string, detail: unknown): void;
}

export interface RangeExtra {
  /** The settings or the data may have changed. */
  draw(): void;
  /** The user took over, or the range or the view is gone. */
  interrupted(): void;
}

export interface RangeKind<S> {
  /** Names the style variables and filters. */
  tag: string;
  title: string;
  defaults: S;
  /** Settings of this kind (besides the shared ones) that choose the values. */
  source: readonly (keyof S)[];
  /** The values when none are given, for example worked out by the view. */
  values?(view: SociogramView, settings: Readonly<S>): ArrayLike<unknown> | undefined;
  bins(values: ArrayLike<unknown>, settings: BinSettings, own: Readonly<S>): Bins | undefined;
  /** A value from the host as a number, `NaN` if it is none; `end`: it ends a range. */
  read(value: unknown, end: boolean): number;
  /** A value as the host gets it. */
  give(value: number, bins: Bins): unknown;
  /** A value on the axis. */
  text(value: number, bins: Bins, settings: Readonly<S>): string;
  spell(range: Range, bins: Bins, settings: Readonly<S>): string;
  /** Labels along the axis, for `width` pixels. Without this it shows its two ends. */
  ticks?(bins: Bins, width: number, settings: Readonly<S>): Tick[];
  attach?(chart: RangeChart<S>): RangeExtra;
}

let charts = 0;
/** How close (px) to an edge of the range a drag resizes it. */
const EDGE = 6;
/** Shared settings that change which values or bars there are. */
const DATA_SETTINGS: readonly string[] = ["accessor", "values", "useLinksData", "customExtent", "useQuantiles", "barCount", "dataStep"];

function sameValues(a: unknown, b: unknown): boolean {
  if (sameSetting(a, b)) return true;
  const [left, right] = [a, b] as ArrayLike<unknown>[];
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null || left.length !== right.length) return false;
  const plain = (v: unknown): unknown => (v instanceof Date ? v.getTime() : v);
  for (let i = 0; i < left.length; i++) if (!Object.is(plain(left[i]), plain(right[i]))) return false;
  return true;
}

/** The class of a chart element, to define or to extend. Browser only. */
export function rangeChart<S extends RangeChartSettings<unknown, never>>(kind: RangeKind<S>): new () => RangeChartElement<unknown> {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") {
    throw new Error(`the ${kind.title.toLowerCase()} element must be defined in a browser`);
  }
  const names = Object.keys(kind.defaults) as (keyof S & string)[];
  const source = ["filterId", "accessor", "useLinksData", ...kind.source] as (keyof S)[];
  const data = [...DATA_SETTINGS, ...kind.source] as (keyof S)[];

  class RangeChartClass extends HTMLElement {
    #settings: S = { ...kind.defaults };
    readonly #madeId = `${kind.tag}-${++charts}`;
    readonly #link = new ViewLink(
      this,
      (view) => [
        view.on("dataChange", () => this.#schedule(true)),
        view.on("selectionChange", () => this.#schedule()),
        view.on("filterChange", ({ reason }) => {
          // Something else selected: this range no longer holds.
          if (reason === "selection") this.#forgetRange();
          this.#schedule();
        }),
      ],
      () => this.#schedule(true),
    );
    #bins: Bins | undefined;
    #range: Range | undefined;
    /** The filter is set on this view, under this name. */
    #set: { view: SociogramView; id: string } | undefined;
    #initialDone = false;
    #drag: Drag | undefined;
    #frame = 0;
    /** Where the pointer was when a frame was asked for. */
    #pendingX = 0;
    #hovered = -1;
    #stale = true;
    #pending = false;
    /** Something changed since it was last drawn. */
    #dirty = false;
    readonly #picture: RangePicture<S>;
    readonly #chart: HTMLElement;
    readonly #extra: RangeExtra | undefined;
    #resized: ResizeObserver | undefined;

    constructor() {
      super();
      this.#picture = new RangePicture(this.attachShadow({ mode: "open" }), kind);
      const chart = (this.#chart = this.#picture.chart);
      chart.addEventListener("pointerdown", (e) => this.#down(e));
      chart.addEventListener("pointermove", (e) => this.#move(e));
      chart.addEventListener("pointerup", () => this.#up());
      chart.addEventListener("pointercancel", () => this.#endDrag());
      chart.addEventListener("pointerleave", () => {
        this.#hovered = -1;
        this.#drawReadout();
      });
      chart.addEventListener("keydown", (e) => this.#key(e));
      const self = this;
      this.#extra = kind.attach?.({
        host: this,
        row: this.#picture.row,
        get settings() {
          return self.#settings;
        },
        get bins() {
          if (self.#stale) self.#compute();
          return self.#link.live === undefined ? undefined : self.#bins;
        },
        get range() {
          return self.#range;
        },
        apply: (range) => this.#apply(range, false),
        settled: () => this.#settled(false),
        emit: (type, detail) => this.#emit(type, detail),
      });
    }

    static get observedAttributes(): string[] {
      return ["for"];
    }

    attributeChangedCallback(): void {
      if (this.isConnected) this.#link.connect();
    }

    connectedCallback(): void {
      upgradeProperties(this, ["view", ...names]);
      this.#link.connect();
      if (kind.ticks !== undefined && this.#resized === undefined) {
        this.#resized = new ResizeObserver(() => {
          if (this.#picture.resized) this.#schedule();
        });
        this.#resized.observe(this.#chart);
      }
    }

    disconnectedCallback(): void {
      // Moving the element disconnects and connects it at once: wait and see.
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.#resized?.disconnect();
        this.#resized = undefined;
        this.#endDrag();
        this.#extra?.interrupted();
        if (!this.#settings.preserveSelectionOnUnmount) this.#unset();
        this.#link.forget();
      });
    }

    get view(): SociogramView | undefined {
      return this.#link.view;
    }
    set view(view: SociogramView | undefined) {
      if (!this.#link.differs(view)) return;
      this.#endDrag();
      this.#extra?.interrupted();
      this.#unset();
      this.#range = undefined;
      this.#link.view = view;
    }

    getCurrentSelection(): [unknown, unknown] | undefined {
      const { start, end } = this.#range ?? {};
      if (start === undefined || end === undefined || this.#bins === undefined) return undefined;
      return [kind.give(start, this.#bins), kind.give(end, this.#bins)];
    }

    setSelection(selection: readonly [unknown, unknown] | undefined): void {
      const range = selection === undefined ? undefined : this.#read(selection, "selection");
      if (this.#stale) this.#compute();
      this.#apply(range, false);
      if (this.#range !== undefined || selection === undefined) this.#settled(false);
    }

    #read(pair: readonly [unknown, unknown], what: string): Range {
      const [start, end] = [kind.read(pair[0], false), kind.read(pair[1], true)];
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) throw new RangeError(`${what} must be [start, end]`);
      return { start, end, exclusive: false };
    }

    #setting<K extends keyof S & string>(name: K, value: S[K]): void {
      // `null` means something only for `noDataMessage`.
      const next = value === undefined || (value === null && name !== "noDataMessage") ? kind.defaults[name] : value;
      // The same values again, as a host that renders often hands them over, change nothing.
      if (sameValues(this.#settings[name], next)) return;
      // The filter carries the old name, or is about other values.
      if (source.includes(name)) {
        this.#extra?.interrupted();
        this.#unset();
        this.#range = undefined;
      }
      this.#settings[name] = next;
      if (this.isConnected) this.#schedule(data.includes(name));
    }

    static {
      for (const name of names) {
        Object.defineProperty(RangeChartClass.prototype, name, {
          get(this: RangeChartClass) {
            return this.#settings[name];
          },
          set(this: RangeChartClass, value) {
            this.#setting(name, value);
          },
          enumerable: true,
          configurable: true,
        });
      }
    }

    #emit(type: string, detail: unknown): void {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    #settled(manual: boolean): void {
      this.#emit("selection", { selection: this.getCurrentSelection(), manual });
    }

    /** Draw soon; with `data`, work out the bars again first. */
    #schedule(data = false): void {
      if (data) this.#stale = true;
      this.#dirty = true;
      if (this.#pending) return;
      this.#pending = true;
      queueMicrotask(() => {
        this.#pending = false;
        if (!this.isConnected) return;
        if (this.#stale) {
          this.#compute();
          // The same range on other values or nodes holds other nodes.
          this.#restore();
        }
        // Applying a range has drawn it already.
        if (this.#dirty) this.#draw();
      });
    }

    /** The values there are now. */
    #values(view: SociogramView): ArrayLike<unknown> | undefined {
      const { values, accessor, useLinksData } = this.#settings;
      if (useLinksData || values !== undefined) return values;
      return kind.values?.(view, this.#settings) ?? (accessor === undefined ? undefined : view.getNodeData()[accessor]);
    }

    #compute(): void {
      this.#stale = false;
      const view = this.#link.live;
      const values = view === undefined ? undefined : this.#values(view);
      const { customExtent, useQuantiles, barCount, dataStep } = this.#settings;
      if (values === undefined) {
        this.#bins = undefined;
        return;
      }
      const extent = customExtent === undefined ? undefined : this.#read(customExtent, "customExtent");
      this.#bins = kind.bins(values, { useQuantiles, barCount, dataStep, customExtent: extent && [extent.start, extent.end] }, this.#settings);
    }

    /** Apply the range again after the data changed, or the initial one. */
    #restore(): void {
      const bins = this.#bins;
      if (bins === undefined) {
        this.#extra?.interrupted();
        return this.#unset(); // the values are gone
      }
      const range = this.#range;
      // New values: a range entirely off the axis would hide everything.
      if (range !== undefined && (range.end < bins.lo || range.start > bins.hi)) return this.#forgetRange(true);
      const initial = this.#settings.initialSelection;
      if (!this.#initialDone && initial !== undefined) {
        this.#initialDone = true;
        this.#apply(this.#read(initial, "initialSelection"), false);
      } else if (this.#range !== undefined) {
        this.#apply(this.#range, false, true);
      }
    }

    #name(): string {
      return this.#settings.filterId ?? (this.id !== "" ? this.id : this.#madeId);
    }

    /** Take this chart's filter off the view. */
    #unset(): void {
      const set = this.#set;
      this.#set = undefined;
      if (set !== undefined && !set.view.destroyed) set.view.setFilter(set.id, undefined);
    }

    /** Show no range; `unset`: the filter is still in force and has to go too. */
    #forgetRange(unset = false): void {
      if (unset) this.#unset();
      else this.#set = undefined;
      this.#endDrag();
      this.#extra?.interrupted();
      if (this.#range === undefined) return;
      this.#range = undefined;
      const detail = { selection: undefined, manual: false };
      this.#emit("brush", detail);
      this.#emit("selection", detail);
    }

    /** `quiet`: the same range as before, so no `brush`. */
    #apply(range: Range | undefined, manual: boolean, quiet = false): void {
      const view = this.#link.live;
      const bins = this.#bins;
      if (view === undefined || bins === undefined) return;
      this.#range = range;
      if (range === undefined) {
        this.#unset();
      } else {
        const items = itemsIn(bins, range);
        // With the wrong number of values the engine refuses: nothing is picked.
        const links = this.#settings.useLinksData ? items : undefined;
        const nodes = links === undefined ? items : view.getNodesOfLinks(links);
        const id = this.#name();
        this.#set = { view, id };
        view.setFilter(id, nodes, links);
      }
      this.#draw();
      if (!quiet) this.#emit("brush", { selection: this.getCurrentSelection(), manual });
    }

    #fraction(e: PointerEvent): number {
      const r = this.#chart.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(r.width, 1)));
    }

    #down(e: PointerEvent): void {
      const bins = this.#bins;
      if (e.button !== 0 || bins === undefined || !this.#settings.allowSelection || this.#link.live === undefined) return;
      e.preventDefault();
      this.#extra?.interrupted();
      this.#chart.focus({ preventScroll: true });
      this.#chart.setPointerCapture(e.pointerId);
      const x = this.#fraction(e);
      const from = e.clientX;
      const range = this.#range;
      if (range === undefined) {
        this.#drag = { kind: "new", anchor: x, from, moved: false };
        return;
      }
      const [a, b] = rangeSpan(bins, range);
      const edge = EDGE / Math.max(this.#chart.clientWidth, 1);
      const kind = Math.abs(x - a) <= edge ? "start" : Math.abs(x - b) <= edge ? "end" : x > a && x < b ? "move" : "new";
      this.#drag = kind === "new" ? { kind, anchor: x, from, moved: false } : { kind, anchor: x, from, range, moved: false };
    }

    #move(e: PointerEvent): void {
      const bins = this.#bins;
      if (bins === undefined) return;
      const x = this.#fraction(e);
      const drag = this.#drag;
      if (drag === undefined) return this.#hover(bins, barAt(bins, x));
      if (!drag.moved && Math.abs(e.clientX - drag.from) < 3) return;
      drag.moved = true;
      // One selection a frame: a large graph takes a while to select in.
      this.#pendingX = x;
      cancelAnimationFrame(this.#frame);
      this.#frame = requestAnimationFrame(() => {
        this.#frame = 0;
        if (this.#drag === drag && this.#bins === bins) this.#apply(draggedRange(bins, drag, x, this.#settings.stickySelection), true);
      });
    }

    #up(): void {
      const drag = this.#drag;
      const bins = this.#bins;
      if (drag === undefined) return;
      const waiting = this.#frame !== 0;
      this.#endDrag();
      if (bins === undefined) return;
      if (drag.moved) {
        if (waiting) this.#apply(draggedRange(bins, drag, this.#pendingX, this.#settings.stickySelection), true);
      } else {
        // A click picks a bar; a click on the range itself lets it go.
        const bar = barAt(bins, drag.anchor);
        this.#apply(drag.kind === "move" ? undefined : barRange(bins, bar, bar), true);
      }
      this.#settled(true);
    }

    #endDrag(): void {
      this.#drag = undefined;
      cancelAnimationFrame(this.#frame);
      this.#frame = 0;
    }

    #hover(bins: Bins, bar: number): void {
      if (bar === this.#hovered) return;
      this.#hovered = bar;
      this.#drawReadout();
      const range = barRange(bins, bar, bar);
      this.#emit("barhover", { rangeStart: kind.give(range.start, bins), rangeEnd: kind.give(range.end, bins), count: bins.counts[bar] as number });
    }

    /** Arrows move the range a bar, with Shift they stretch it; Escape drops it. */
    #key(e: KeyboardEvent): void {
      const bins = this.#bins;
      if (bins === undefined || !this.#settings.allowSelection) return;
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (step !== 0 || e.key === "Escape") this.#extra?.interrupted();
      if (e.key === "Escape" && this.#range !== undefined) {
        this.#apply(undefined, true);
      } else if (step !== 0) {
        const count = bins.counts.length;
        let first = step > 0 ? 0 : count - 1;
        let last = first;
        if (this.#range !== undefined) {
          [first, last] = barsOf(bins, this.#range);
          if (e.shiftKey) last = Math.min(count - 1, Math.max(first, last + step));
          else if (first + step >= 0 && last + step < count) [first, last] = [first + step, last + step];
        }
        this.#apply(barRange(bins, first, last), true);
      } else {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.#settled(true);
    }

    #drawReadout(): void {
      const bins = this.#bins;
      let text = "";
      if (bins !== undefined) {
        if (this.#hovered >= 0 && this.#drag === undefined && this.#hovered < bins.counts.length) {
          text = `${kind.spell(barRange(bins, this.#hovered, this.#hovered), bins, this.#settings)}: ${bins.counts[this.#hovered]}`;
        } else if (this.#range !== undefined) {
          text = kind.spell(this.#range, bins, this.#settings);
        }
      }
      this.#picture.readout.textContent = text;
    }

    /** The items to draw as selected, or `undefined` when nothing is. */
    #selected(bins: Bins): number[] | Uint32Array | undefined {
      const view = this.#link.live;
      if (view === undefined || !this.#settings.highlightSelectedData) return undefined;
      // Links have no selection of their own to ask for: show this range.
      if (this.#settings.useLinksData) return this.#range === undefined ? undefined : itemsIn(bins, this.#range);
      const nodes = view.getSelection();
      return nodes.length > 0 || view.getFilters().length > 0 ? nodes : undefined;
    }

    #draw(): void {
      this.#dirty = false;
      const bins = this.#bins;
      const selected = bins === undefined ? undefined : this.#selected(bins);
      this.#picture.draw(this.#settings, bins, bins === undefined || selected === undefined ? undefined : countsOf(bins, selected), this.#range);
      this.#extra?.draw();
      this.#drawReadout();
    }
  }

  return RangeChartClass;
}
