// The settings and event details of the legend elements.

import type { LegendPick } from "./legend-data.js";
import type { SociogramView } from "./view.js";

/** One row of a type legend. */
export interface LegendItem {
  label: string;
  color: string;
  /** What a click picks; the label when left out. */
  key?: string;
  count?: number;
}

export interface LegendCommonSettings {
  /** Describe the links (colours or widths) instead of the nodes. */
  useLinksData: boolean;
  /** A click selects the nodes a part stands for; a second click clears. */
  selectOnClick: boolean;
  /** Keep a selection made by the legend when the legend is removed. */
  preserveSelectionOnUnmount: boolean;
  /** Clicks and hovering do something at all. */
  enableEvents: boolean;
  /** `null` shows nothing. */
  noDataMessage: string | null;
  /** A title above the legend. */
  label: string | undefined;
  /** A title worked out from the channel; wins over `label`. */
  labelResolver: ((channel: string) => string) | undefined;
  /** The text of a value or category. */
  labelFormatter: ((value: number | string) => string) | undefined;
}

export interface TypeLegendSettings extends LegendCommonSettings {
  /** Categories shown before "show more". */
  maxDisplayedItems: number;
  expanded: boolean;
  resetSelectionOnCollapse: boolean;
  /** Default: the order of the data. */
  sortBy: "count" | "label" | undefined;
  /** Default: most first by count, A to Z by label. */
  sortOrder: "asc" | "desc" | undefined;
  /** Leave out the items without a category. */
  hideUnknown: boolean;
  /** Show these rows instead of the data's. */
  overrideItems: readonly LegendItem[] | undefined;
  alignRight: boolean;
}

export interface ScaleLegendSettings extends LegendCommonSettings {
  /** Texts instead of the two values at the ends. */
  extentLabels: readonly [string, string] | undefined;
  showSublabels: boolean;
  minSubLabel: string;
  maxSubLabel: string;
}

export interface RangeColorLegendSettings extends ScaleLegendSettings {
  /** Blocks shown with `useDiscreteColors`. */
  steps: number;
  useDiscreteColors: boolean;
  /** Show these colours instead of the scale's. */
  overrideColors: readonly string[] | undefined;
}

export interface SizeLegendSettings extends ScaleLegendSettings {
  /** Numbers shown instead of the smallest and largest value. */
  overrideExtent: readonly [number, number] | undefined;
  /** Hide the legend when the largest shape would be wider than this (px). */
  hideWhenSizeMoreThan: number | undefined;
}

export interface LegendHoverDetail {
  /** `null` when the pointer left. */
  pick: LegendPick | null;
}

export interface LegendClickDetail {
  pick: LegendPick;
}

export interface LegendSelectDetail {
  /** `null` when the legend cleared its selection. */
  pick: LegendPick | null;
  nodes: Uint32Array;
}

export interface LegendElement extends HTMLElement {
  view: SociogramView | undefined;
  /** Read the view's legend again. */
  refresh(): void;
}

export type SociogramTypeColorLegendElement = LegendElement & TypeLegendSettings;
export type SociogramRangeColorLegendElement = LegendElement & RangeColorLegendSettings;
export type SociogramSizeLegendElement = LegendElement & SizeLegendSettings;

const COMMON: LegendCommonSettings = {
  useLinksData: false,
  selectOnClick: true,
  preserveSelectionOnUnmount: false,
  enableEvents: true,
  noDataMessage: "No data",
  label: undefined,
  labelResolver: undefined,
  labelFormatter: undefined,
};

const SCALE: ScaleLegendSettings = { ...COMMON, extentLabels: undefined, showSublabels: false, minSubLabel: "min", maxSubLabel: "max" };

export const TYPE_DEFAULTS: TypeLegendSettings = {
  ...COMMON,
  maxDisplayedItems: 15,
  expanded: false,
  resetSelectionOnCollapse: true,
  sortBy: undefined,
  sortOrder: undefined,
  hideUnknown: true,
  overrideItems: undefined,
  alignRight: false,
};

export const RANGE_DEFAULTS: RangeColorLegendSettings = { ...SCALE, steps: 10, useDiscreteColors: false, overrideColors: undefined };

export const SIZE_DEFAULTS: SizeLegendSettings = { ...SCALE, overrideExtent: undefined, hideWhenSizeMoreThan: undefined };
