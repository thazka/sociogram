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
// Events (all `CustomEvent`): `brush` (while dragging) and `selection` (when
// done), detail `{ selection, manual }`, and `barhover`, detail
// `{ rangeStart, rangeEnd, count }`.

import { makeBins, spellRange } from "./histogram-data.js";
import { HISTOGRAM_DEFAULTS } from "./histogram-settings.js";
import type { HistogramSettings, SociogramHistogramElement } from "./histogram-settings.js";
import { formatValue } from "./legend-data.js";
import { rangeChart } from "./range-chart.js";
import type { RangeKind } from "./range-chart.js";

export type * from "./histogram-settings.js";

declare global {
  interface HTMLElementTagNameMap {
    "sociogram-histogram": SociogramHistogramElement;
  }
}

const text = (value: number, settings: Readonly<HistogramSettings>): string => settings.formatter?.(value) ?? formatValue(value);

const KIND: RangeKind<HistogramSettings> = {
  tag: "sociogram-histogram",
  title: "Histogram",
  defaults: HISTOGRAM_DEFAULTS,
  source: ["metric"],
  values: (view, { metric }) => (metric === "degree" ? view.getDegrees() : undefined),
  bins: makeBins,
  read: (value) => (typeof value === "number" ? value : Number.NaN),
  give: (value) => value,
  text: (value, _bins, settings) => text(value, settings),
  spell: (range, bins, settings) => spellRange(bins, range, (value) => text(value, settings)),
};

/** Register the element (once; later calls return the existing class). Browser only. */
export function defineSociogramHistogram(tagName = KIND.tag): CustomElementConstructor {
  if (typeof customElements === "undefined") throw new Error("defineSociogramHistogram must be called in a browser");
  const existing = customElements.get(tagName);
  if (existing !== undefined) return existing;
  const made = rangeChart(KIND);
  customElements.define(tagName, made);
  return made;
}
