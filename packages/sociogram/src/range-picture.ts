// What `<sociogram-histogram>` and `<sociogram-timeline>` draw: the title, the
// bars with their selected part, the picked range and the axis.

import { rangeSpan } from "./histogram-data.js";
import type { Bins, Range } from "./histogram-data.js";
import type { RangeKind } from "./range-chart.js";
import type { RangeChartSettings } from "./range-settings.js";
import { rangeStyle } from "./range-style.js";

/** Room (px) the last label of the axis needs to its right. */
const TICK_ROOM = 64;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, part: string, parent: Node): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.setAttribute("part", part);
  made.className = part;
  parent.appendChild(made);
  return made;
}

export class RangePicture<S extends RangeChartSettings<unknown, never>> {
  readonly #kind: RangeKind<S>;
  readonly #title: HTMLElement;
  /** The controls and the chart. */
  readonly row: HTMLElement;
  /** What a range is dragged on. */
  readonly chart: HTMLElement;
  readonly readout: HTMLElement;
  readonly #bars: HTMLElement;
  readonly #brush: HTMLElement;
  readonly #axis: HTMLElement;
  readonly #empty: HTMLElement;
  /** What the labels of the axis were laid out for. */
  #labelled: { width: number; bins: Bins; formatter: unknown } | undefined;

  constructor(root: ShadowRoot, kind: RangeKind<S>) {
    this.#kind = kind;
    const style = document.createElement("style");
    style.textContent = rangeStyle(kind.tag);
    root.append(style);
    // With labels along the axis, what is picked reads above the chart.
    const head = kind.ticks === undefined ? root : make("div", "head", root);
    this.#title = make("div", "title", head);
    this.row = make("div", "row", root);
    const plot = make("div", "plot", this.row);
    this.chart = make("div", "chart", plot);
    this.chart.setAttribute("role", "group");
    this.#bars = make("div", "bars", this.chart);
    this.#brush = make("div", "brush", this.chart);
    this.#axis = make("div", "axis", plot);
    if (kind.ticks === undefined) {
      make("span", "low", this.#axis);
      this.readout = make("span", "readout", this.#axis);
      make("span", "high", this.#axis);
    } else {
      this.#axis.classList.add("ticks");
      this.readout = make("span", "readout", head);
    }
    this.readout.setAttribute("aria-live", "polite");
    this.#empty = make("div", "empty", root);
  }

  /** The axis is wider or narrower than its labels were made for. */
  get resized(): boolean {
    return this.#axis.clientWidth !== this.#labelled?.width;
  }

  /** `lit`: how much of every bar is selected, `undefined` when nothing is. */
  draw(settings: Readonly<S>, bins: Bins | undefined, lit: readonly number[] | undefined, range: Range | undefined): void {
    const { label, noDataMessage, allowSelection } = settings;
    this.#title.textContent = label ?? "";
    this.#title.hidden = label === undefined || label === "";
    this.row.hidden = bins === undefined;
    this.#empty.textContent = noDataMessage;
    this.#empty.hidden = bins !== undefined || noDataMessage === null;
    this.chart.classList.toggle("selectable", allowSelection);
    this.chart.tabIndex = allowSelection ? 0 : -1;
    this.chart.setAttribute("aria-label", `${label ?? this.#kind.title}${allowSelection ? ": arrows pick a range" : ""}`);
    if (bins === undefined) return;
    this.#drawBars(settings, bins.counts, lit);
    this.#brush.hidden = range === undefined;
    if (range !== undefined) {
      const [a, b] = rangeSpan(bins, range);
      this.#brush.style.left = `${a * 100}%`;
      this.#brush.style.width = `${(b - a) * 100}%`;
    }
    this.#drawAxis(settings, bins);
  }

  #drawBars(settings: Readonly<S>, counts: readonly number[], lit: readonly number[] | undefined): void {
    const { barPadding, barRadius, minBarHeight, useSymlogScale } = settings;
    if (this.#bars.childElementCount !== counts.length) {
      this.#bars.replaceChildren(
        ...counts.map(() => {
          const slot = document.createElement("div");
          slot.className = "slot";
          make("div", "bar", slot);
          make("div", "lit", slot);
          return slot;
        }),
      );
    }
    this.#bars.classList.toggle("dimmed", lit !== undefined);
    const scale = useSymlogScale ? Math.log1p : (n: number): number => n;
    const most = scale(Math.max(...counts, 1));
    const width = `${(1 - Math.min(1, Math.max(0, barPadding))) * 100}%`;
    const corner = `${barRadius}px ${barRadius}px 0 0`;
    const look = (n: number): string => `width:${width};border-radius:${corner};height:max(${minBarHeight}px, ${(scale(n) / most) * 100}%)`;
    counts.forEach((count, i) => {
      const slot = this.#bars.children[i] as HTMLElement;
      const over = slot.lastElementChild as HTMLElement;
      (slot.firstElementChild as HTMLElement).style.cssText = look(count);
      const n = lit?.[i] ?? 0;
      over.hidden = n === 0;
      over.style.cssText = look(n);
    });
  }

  #drawAxis(settings: Readonly<S>, bins: Bins): void {
    const { ticks, text } = this.#kind;
    if (ticks === undefined) {
      (this.#axis.firstElementChild as HTMLElement).textContent = `${bins.below ? "≤ " : ""}${text(bins.lo, bins, settings)}`;
      (this.#axis.lastElementChild as HTMLElement).textContent = `${bins.above ? "≥ " : ""}${text(bins.hi, bins, settings)}`;
      return;
    }
    const { formatter } = settings;
    const width = this.#axis.clientWidth;
    const was = this.#labelled;
    if (was?.width === width && was.bins === bins && was.formatter === formatter) return;
    this.#labelled = { width, bins, formatter };
    this.#axis.replaceChildren();
    ticks(bins, width, settings).forEach((tick, i) => {
      if (i > 0 && (1 - tick.at) * width < TICK_ROOM) return;
      const made = make("span", "tick", this.#axis);
      made.style.left = `${tick.at * 100}%`;
      made.textContent = tick.text;
    });
  }
}
