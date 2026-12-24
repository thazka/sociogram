// `sociogram/histogram`: `<sociogram-histogram>`, the spread of a number over
// the nodes or links, with a range that can be picked by dragging. Separate
// from the rest, so it is bundled only when imported, and safe to import on a
// server.
//
//   import { defineSociogramHistogram } from "sociogram/histogram";
//   defineSociogramHistogram();                      // once, in the browser
//   histogram.view = view;
//   histogram.accessor = "followers";                // a column of setNodeData
//
// A picked range is a filter of the view (`view.setFilter`): with several
// histograms, the selection is the nodes that are in every range.
//
// Events (all `CustomEvent`): `brush` (while dragging) and `selection` (when
// done), detail `{ selection, manual }`, and `barhover`, detail
// `{ rangeStart, rangeEnd, count }`.

import { barAt, barRange, countsOf, draggedRange, itemsIn, makeBins, rangeSpan, spellRange } from "./histogram-data.js";
import type { Bins, Drag, Range } from "./histogram-data.js";
import { DATA_SETTINGS, HISTOGRAM_DEFAULTS } from "./histogram-settings.js";
import type { HistogramSelection, HistogramSettings, SociogramHistogramElement } from "./histogram-settings.js";
import { HISTOGRAM_STYLE } from "./histogram-style.js";
import { formatValue } from "./legend-data.js";
import { sameSetting } from "./search-settings.js";
import type { SociogramView } from "./view.js";
import { upgradeProperties, ViewLink } from "./view-link.js";

export type * from "./histogram-settings.js";

declare global {
  interface HTMLElementTagNameMap {
    "sociogram-histogram": SociogramHistogramElement;
  }
}

let histograms = 0;
/** How close (px) to an edge of the range a drag resizes it. */
const EDGE = 6;

function sameNumbers(a: ArrayLike<unknown> | undefined, b: ArrayLike<unknown> | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/** Register the element (once; later calls return the existing class). Browser only. */
export function defineSociogramHistogram(tagName = "sociogram-histogram"): CustomElementConstructor {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") {
    throw new Error("defineSociogramHistogram must be called in a browser");
  }
  const existing = customElements.get(tagName);
  if (existing !== undefined) return existing;
  const names = Object.keys(HISTOGRAM_DEFAULTS) as (keyof HistogramSettings)[];

  class HistogramElement extends HTMLElement {
    #settings: HistogramSettings = { ...HISTOGRAM_DEFAULTS };
    readonly #madeId = `sociogram-histogram-${++histograms}`;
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
    #title!: HTMLDivElement;
    #chart!: HTMLDivElement;
    #bars!: HTMLDivElement;
    #brush!: HTMLDivElement;
    #axis!: HTMLDivElement;
    #low!: HTMLSpanElement;
    #readout!: HTMLSpanElement;
    #high!: HTMLSpanElement;
    #empty!: HTMLDivElement;

    constructor() {
      super();
      this.#build();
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
    }

    disconnectedCallback(): void {
      // Moving the element disconnects and connects it at once: wait and see.
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.#endDrag();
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
      this.#unset();
      this.#range = undefined;
      this.#link.view = view;
    }

    getCurrentSelection(): HistogramSelection {
      return this.#range === undefined ? undefined : [this.#range.start, this.#range.end];
    }

    setSelection(selection: readonly [number, number] | undefined): void {
      if (selection !== undefined) {
        const [a, b] = selection;
        if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) throw new RangeError("selection must be [start, end]");
      }
      if (this.#stale) this.#compute();
      this.#apply(selection === undefined ? undefined : { start: selection[0], end: selection[1], exclusive: false }, false);
      if (this.#range !== undefined || selection === undefined) this.#emit("selection", { selection: this.getCurrentSelection(), manual: false });
    }

    #setting<K extends keyof HistogramSettings>(name: K, value: HistogramSettings[K]): void {
      // `null` means something only for `noDataMessage`.
      const next = value === undefined || (value === null && name !== "noDataMessage") ? HISTOGRAM_DEFAULTS[name] : value;
      // The same numbers again, as a host that renders often hands them over, change nothing.
      if (name === "values" ? sameNumbers(this.#settings.values, next as HistogramSettings["values"]) : sameSetting(this.#settings[name], next)) return;
      // The filter carries the old name, or is about other numbers.
      if (name === "filterId" || name === "accessor" || name === "metric" || name === "useLinksData") {
        this.#unset();
        this.#range = undefined;
      }
      this.#settings[name] = next;
      if (this.isConnected) this.#schedule(DATA_SETTINGS.includes(name));
    }

    static {
      for (const name of Object.keys(HISTOGRAM_DEFAULTS) as (keyof HistogramSettings)[]) {
        Object.defineProperty(HistogramElement.prototype, name, {
          get(this: HistogramElement) {
            return this.#settings[name];
          },
          set(this: HistogramElement, value) {
            this.#setting(name, value);
          },
          enumerable: true,
          configurable: true,
        });
      }
    }

    #build(): void {
      const root = this.attachShadow({ mode: "open" });
      const make = <K extends keyof HTMLElementTagNameMap>(tag: K, part: string, parent: Node): HTMLElementTagNameMap[K] => {
        const made = document.createElement(tag);
        made.setAttribute("part", part);
        made.className = part;
        parent.appendChild(made);
        return made;
      };
      const style = document.createElement("style");
      style.textContent = HISTOGRAM_STYLE;
      root.append(style);
      this.#title = make("div", "title", root);
      this.#chart = make("div", "chart", root);
      this.#chart.setAttribute("role", "group");
      this.#bars = make("div", "bars", this.#chart);
      this.#brush = make("div", "brush", this.#chart);
      this.#axis = make("div", "axis", root);
      this.#low = make("span", "low", this.#axis);
      this.#readout = make("span", "readout", this.#axis);
      this.#readout.setAttribute("aria-live", "polite");
      this.#high = make("span", "high", this.#axis);
      this.#empty = make("div", "empty", root);
      this.#chart.addEventListener("pointerdown", (e) => this.#down(e));
      this.#chart.addEventListener("pointermove", (e) => this.#move(e));
      this.#chart.addEventListener("pointerup", () => this.#up());
      this.#chart.addEventListener("pointercancel", () => this.#endDrag());
      this.#chart.addEventListener("pointerleave", () => {
        this.#hovered = -1;
        this.#drawReadout();
      });
      this.#chart.addEventListener("keydown", (e) => this.#key(e));
    }

    #emit(type: string, detail: unknown): void {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    /** Draw soon; with `data`, work out the bars again first. */
    #schedule(data = false): void {
      if (data) this.#stale = true;
      if (this.#pending) return;
      this.#pending = true;
      queueMicrotask(() => {
        this.#pending = false;
        if (!this.isConnected) return;
        if (this.#stale) {
          this.#compute();
          // The same range on other numbers or nodes holds other nodes.
          this.#restore();
        }
        this.#draw();
      });
    }

    /** The numbers there are now. */
    #numbers(view: SociogramView): ArrayLike<unknown> | undefined {
      const { values, metric, accessor, useLinksData } = this.#settings;
      if (useLinksData) return values;
      if (values !== undefined) return values;
      if (metric === "degree") return view.getDegrees();
      return accessor === undefined ? undefined : view.getNodeData()[accessor];
    }

    #compute(): void {
      this.#stale = false;
      const view = this.#link.live;
      const numbers = view === undefined ? undefined : this.#numbers(view);
      this.#bins = numbers === undefined ? undefined : makeBins(numbers, this.#settings);
    }

    /** Apply the range again after the data changed, or the initial one. */
    #restore(): void {
      const bins = this.#bins;
      if (bins === undefined) return this.#unset(); // the numbers are gone
      const range = this.#range;
      // New numbers: a range entirely off the axis would hide everything.
      if (range !== undefined && (range.end < bins.lo || range.start > bins.hi)) return this.#forgetRange(true);
      const initial = this.#settings.initialSelection;
      if (!this.#initialDone && initial !== undefined) {
        this.#initialDone = true;
        this.#apply({ start: initial[0], end: initial[1], exclusive: false }, false);
      } else if (this.#range !== undefined) {
        this.#apply(this.#range, false, true);
      }
    }

    #name(): string {
      return this.#settings.filterId ?? (this.id !== "" ? this.id : this.#madeId);
    }

    /** Take this histogram's filter off the view. */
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
        const nodes = this.#settings.useLinksData ? view.getNodesOfLinks(items) : items;
        const id = this.#name();
        this.#set = { view, id };
        view.setFilter(id, nodes);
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
      this.#emit("selection", { selection: this.getCurrentSelection(), manual: true });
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
      this.#emit("barhover", { rangeStart: range.start, rangeEnd: range.end, count: bins.counts[bar] as number });
    }

    /** Arrows move the range a bar, with Shift they stretch it; Escape drops it. */
    #key(e: KeyboardEvent): void {
      const bins = this.#bins;
      if (bins === undefined || !this.#settings.allowSelection) return;
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (e.key === "Escape" && this.#range !== undefined) {
        this.#apply(undefined, true);
      } else if (step !== 0) {
        const count = bins.counts.length;
        let first = step > 0 ? 0 : count - 1;
        let last = first;
        if (this.#range !== undefined) {
          const [a, b] = rangeSpan(bins, this.#range);
          first = barAt(bins, a + 0.5 / count);
          last = barAt(bins, b - 0.5 / count);
          if (e.shiftKey) last = Math.min(count - 1, Math.max(first, last + step));
          else if (first + step >= 0 && last + step < count) [first, last] = [first + step, last + step];
        }
        this.#apply(barRange(bins, first, last), true);
      } else {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.#emit("selection", { selection: this.getCurrentSelection(), manual: true });
    }

    #text(value: number): string {
      return this.#settings.formatter?.(value) ?? formatValue(value);
    }

    #drawReadout(): void {
      const bins = this.#bins;
      let text = "";
      if (bins !== undefined) {
        const range = this.#range;
        const spell = (r: Range): string => spellRange(bins, r, (value) => this.#text(value));
        if (this.#hovered >= 0 && this.#drag === undefined && this.#hovered < bins.counts.length) {
          text = `${spell(barRange(bins, this.#hovered, this.#hovered))}: ${bins.counts[this.#hovered]}`;
        } else if (range !== undefined) {
          text = spell(range);
        }
      }
      this.#readout.textContent = text;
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
      const { label, noDataMessage, allowSelection, barPadding, barRadius, minBarHeight } = this.#settings;
      const bins = this.#bins;
      this.#title.textContent = label ?? "";
      this.#title.hidden = label === undefined || label === "";
      this.#chart.hidden = this.#axis.hidden = bins === undefined;
      this.#empty.textContent = noDataMessage;
      this.#empty.hidden = bins !== undefined || noDataMessage === null;
      this.#chart.classList.toggle("selectable", allowSelection);
      this.#chart.tabIndex = allowSelection ? 0 : -1;
      this.#chart.setAttribute("aria-label", `${label ?? "Histogram"}${allowSelection ? ": arrows pick a range" : ""}`);
      if (bins === undefined) return;
      const count = bins.counts.length;
      if (this.#bars.childElementCount !== count) {
        this.#bars.replaceChildren(
          ...Array.from({ length: count }, () => {
            const slot = document.createElement("div");
            slot.className = "slot";
            for (const part of ["bar", "lit"]) {
              const made = slot.appendChild(document.createElement("div"));
              made.className = part;
              made.setAttribute("part", part);
            }
            return slot;
          }),
        );
      }
      const selected = this.#selected(bins);
      const lit = selected === undefined ? undefined : countsOf(bins, selected);
      this.#bars.classList.toggle("dimmed", lit !== undefined);
      const most = Math.max(...bins.counts, 1);
      const width = `${(1 - Math.min(1, Math.max(0, barPadding))) * 100}%`;
      const corner = `${barRadius}px ${barRadius}px 0 0`;
      const height = (n: number): string => `max(${minBarHeight}px, ${(n / most) * 100}%)`;
      for (let i = 0; i < count; i++) {
        const slot = this.#bars.children[i] as HTMLElement;
        const bar = slot.firstElementChild as HTMLElement;
        const over = slot.lastElementChild as HTMLElement;
        bar.style.cssText = `width:${width};border-radius:${corner};height:${height(bins.counts[i] as number)}`;
        const n = lit?.[i] ?? 0;
        over.hidden = n === 0;
        over.style.cssText = `width:${width};border-radius:${corner};height:${height(n)}`;
      }
      this.#brush.hidden = this.#range === undefined;
      if (this.#range !== undefined) {
        const [a, b] = rangeSpan(bins, this.#range);
        this.#brush.style.left = `${a * 100}%`;
        this.#brush.style.width = `${(b - a) * 100}%`;
      }
      this.#low.textContent = `${bins.below ? "≤ " : ""}${this.#text(bins.lo)}`;
      this.#high.textContent = `${bins.above ? "≥ " : ""}${this.#text(bins.hi)}`;
      this.#drawReadout();
    }
  }

  customElements.define(tagName, HistogramElement);
  return HistogramElement;
}
