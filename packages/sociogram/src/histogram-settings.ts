// The settings and event details of `<sociogram-histogram>`.

import { RANGE_DEFAULTS } from "./range-settings.js";
import type { RangeBarDetail, RangeChartElement, RangeChartSettings, RangeSelectionDetail } from "./range-settings.js";

export interface HistogramSettings extends RangeChartSettings {
  /** `"degree"`: the number of links of every node, without any column. */
  metric: "degree" | undefined;
}

export type HistogramSelection = [number, number] | undefined;
export type HistogramSelectionDetail = RangeSelectionDetail;
export type HistogramBarDetail = RangeBarDetail;

export interface SociogramHistogramElement extends RangeChartElement, HistogramSettings {}

export const HISTOGRAM_DEFAULTS: HistogramSettings = { ...RANGE_DEFAULTS, metric: undefined };
