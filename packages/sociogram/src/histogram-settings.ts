// The settings and event details of `<sociogram-histogram>`.

import type { SociogramView } from "./view.js";

export interface HistogramSettings {
  /** The node column with the numbers (see `setNodeData`). */
  accessor: string | undefined;
  /** The numbers themselves instead: one per node, or per link with `useLinksData`. */
  values: ArrayLike<unknown> | undefined;
  /** `"degree"`: the number of links of every node, without any column. */
  metric: "degree" | undefined;
  /** `values` are about links; a range selects the nodes at their ends. */
  useLinksData: boolean;
  /** Ends of the axis instead of the smallest and largest value. */
  customExtent: readonly [number, number] | undefined;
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
  initialSelection: readonly [number, number] | undefined;
  preserveSelectionOnUnmount: boolean;
  /** Draw the selected part of every bar. */
  highlightSelectedData: boolean;
  /** Gap between bars, as a share of a bar (0 to 1). */
  barPadding: number;
  /** Pixels. */
  barRadius: number;
  /** Pixels; also for empty bars. */
  minBarHeight: number;
  formatter: ((value: number) => string) | undefined;
  /** A title above the chart. */
  label: string | undefined;
  /** `null` shows nothing. */
  noDataMessage: string | null;
  /** Name of this histogram's filter; made up when left out. */
  filterId: string | undefined;
}

export type HistogramSelection = [number, number] | undefined;

export interface HistogramSelectionDetail {
  selection: HistogramSelection;
  /** The user picked it (not `setSelection` or a change from outside). */
  manual: boolean;
}

export interface HistogramBarDetail {
  rangeStart: number;
  rangeEnd: number;
  count: number;
}

export interface SociogramHistogramElement extends HTMLElement, HistogramSettings {
  view: SociogramView | undefined;
  getCurrentSelection(): HistogramSelection;
  /** Pick a range of values; `undefined` clears it. */
  setSelection(selection: readonly [number, number] | undefined): void;
}

export const HISTOGRAM_DEFAULTS: HistogramSettings = {
  accessor: undefined,
  values: undefined,
  metric: undefined,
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
  barPadding: 0.1,
  barRadius: 1,
  minBarHeight: 2,
  formatter: undefined,
  label: undefined,
  noDataMessage: "No data",
  filterId: undefined,
};

/** Settings that change which numbers or bars there are. */
export const DATA_SETTINGS: readonly (keyof HistogramSettings)[] = ["accessor", "values", "metric", "useLinksData", "customExtent", "useQuantiles", "barCount", "dataStep"];
