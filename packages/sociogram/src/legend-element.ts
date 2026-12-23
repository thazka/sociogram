// `sociogram/legend`: the legends `<sociogram-type-color-legend>`,
// `<sociogram-range-color-legend>` and `<sociogram-size-legend>`. Separate from
// the rest, so it is bundled only when imported, and safe to import on a server.
//
//   import { defineSociogramLegends } from "sociogram/legend";
//   defineSociogramLegends();                        // once, in the browser
//
//   legend.view = view;                              // a SociogramView
//   // or, in HTML: <sociogram-size-legend for="id-of-a-sociogram-view">
//
// Events (all `CustomEvent`): `legendclick`, `minclick`, `maxclick` (detail:
// `{ pick }`), `legendhover` (detail: `{ pick }`, `null` on leaving), `select`
// (detail: `{ pick, nodes }`) and, on the type legend, `showmoreclick`
// (detail: `{ expanded }`).
//
// Texts of the data are only ever put into the page as text, never as HTML.

import { defineLegend } from "./legend-base.js";
import { renderRangeLegend, renderSizeLegend, renderTypeLegend } from "./legend-render.js";
import { RANGE_DEFAULTS, SIZE_DEFAULTS, TYPE_DEFAULTS } from "./legend-settings.js";
import type { SociogramRangeColorLegendElement, SociogramSizeLegendElement, SociogramTypeColorLegendElement } from "./legend-settings.js";

export type * from "./legend-settings.js";

declare global {
  interface HTMLElementTagNameMap {
    "sociogram-type-color-legend": SociogramTypeColorLegendElement;
    "sociogram-range-color-legend": SociogramRangeColorLegendElement;
    "sociogram-size-legend": SociogramSizeLegendElement;
  }
}

/** Register `<sociogram-type-color-legend>` (categories). Browser only. */
export function defineSociogramTypeColorLegend(tagName = "sociogram-type-color-legend"): CustomElementConstructor {
  return defineLegend(tagName, { defaults: TYPE_DEFAULTS, nodes: "nodeColor", links: "linkColor", render: renderTypeLegend });
}

/** Register `<sociogram-range-color-legend>` (a colour gradient). Browser only. */
export function defineSociogramRangeColorLegend(tagName = "sociogram-range-color-legend"): CustomElementConstructor {
  return defineLegend(tagName, { defaults: RANGE_DEFAULTS, nodes: "nodeColor", links: "linkColor", render: renderRangeLegend });
}

/** Register `<sociogram-size-legend>` (node sizes or link widths). Browser only. */
export function defineSociogramSizeLegend(tagName = "sociogram-size-legend"): CustomElementConstructor {
  return defineLegend(tagName, { defaults: SIZE_DEFAULTS, nodes: "nodeSize", links: "linkWidth", render: renderSizeLegend });
}

/** Register all three under their default names. */
export function defineSociogramLegends(): void {
  defineSociogramTypeColorLegend();
  defineSociogramRangeColorLegend();
  defineSociogramSizeLegend();
}
