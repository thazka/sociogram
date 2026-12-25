// What `<sociogram-histogram>` and `<sociogram-timeline>` have in common: the
// settings, and what the shared element (`range-chart.ts`) offers.

import type { SociogramView } from "./view.js";

/** `V`: a value as the host gives it; `F`: as the formatter gets it. */
export interface RangeChartSettings<V = number, F = number> {
  /** The node column with the values (see `setNodeData`). */
  accessor: string | undefined;
  /** The values themselves instead: one per node, or per link with `useLinksData`. */
  values: ArrayLike<unknown> | undefined;
  /** `values` are about links; a range selects the nodes at their ends and greys the other links. */
  useLinksData: boolean;
  /** Ends of the axis instead of the smallest and largest value. */
  customExtent: readonly [V, V] | undefined;
  /** Axis from the 5th to the 95th percentile; the end bars take the rest. */
  useQuantiles: boolean;
  barCount: number;
  /** Width of a bar in values; wins over `barCount`. */
  dataStep: number | undefined;
  /** A drag (or the arrow keys) picks a range. */
  allowSelection: boolean;
  /** The range starts and ends at bar edges. */
  stickySelection: boolean;
  /** A range to apply once the data is there, in values. */
  initialSelection: readonly [V, V] | undefined;
  preserveSelectionOnUnmount: boolean;
  /** Draw the selected part of every bar. */
  highlightSelectedData: boolean;
  /** Bar heights on a logarithmic scale, so small bars stay visible beside a large one. */
  useSymlogScale: boolean;
  /** Gap between bars, as a share of a bar (0 to 1). */
  barPadding: number;
  /** Pixels. */
  barRadius: number;
  /** Pixels; also for empty bars. */
  minBarHeight: number;
  formatter: ((value: F) => string) | undefined;
  /** A title above the chart. */
  label: string | undefined;
  /** `null` shows nothing. */
  noDataMessage: string | null;
  /** Name of this chart's filter; made up when left out. */
  filterId: string | undefined;
}

export interface RangeBarDetail<V = number> {
  rangeStart: V;
  rangeEnd: V;
  count: number;
}

export interface RangeSelectionDetail<V = number> {
  selection: [V, V] | undefined;
  /** The user picked it (not `setSelection`, an animation or a change from outside). */
  manual: boolean;
}

/** The element without its settings; `V` as in {@link RangeChartSettings}, `R` as it gives values back. */
export interface RangeChartElement<V = number, R = V> extends HTMLElement {
  view: SociogramView | undefined;
  getCurrentSelection(): [R, R] | undefined;
  /** Pick a range of values, both ends included; `undefined` clears it. */
  setSelection(selection: readonly [V, V] | undefined): void;
}

export const RANGE_DEFAULTS = {
  accessor: undefined,
  values: undefined,
  useLinksData: false,
  customExtent: undefined,
  useQuantiles: false,
  barCount: 30,
  dataStep: undefined,
  allowSelection: true,
  stickySelection: true,
  initialSelection: undefined,
  preserveSelectionOnUnmount: false,
  highlightSelectedData: true,
  useSymlogScale: false,
  barPadding: 0.1,
  barRadius: 1,
  minBarHeight: 2,
  formatter: undefined,
  label: undefined,
  noDataMessage: "No data",
  filterId: undefined,
} satisfies RangeChartSettings;
