"use client";

// React wrapper of the histogram:
// `import { SociogramHistogram } from "sociogram/react/histogram"`.

import { defineSociogramHistogram } from "./histogram-element.js";
import { HISTOGRAM_DEFAULTS } from "./histogram-settings.js";
import type { HistogramBarDetail, HistogramSelection, HistogramSelectionDetail, HistogramSettings } from "./histogram-settings.js";
import { wrap } from "./react-element.js";
import type { ElementProps } from "./react-element.js";

export type { HistogramBarDetail, HistogramSelection, HistogramSelectionDetail } from "./histogram-settings.js";

export type SociogramHistogramProps = Partial<HistogramSettings> &
  ElementProps & {
    onBrush?: (detail: HistogramSelectionDetail) => void;
    onSelection?: (detail: HistogramSelectionDetail) => void;
    onBarHover?: (detail: HistogramBarDetail) => void;
  };

/** Imperative handle, available through `ref`. */
export interface SociogramHistogramHandle {
  getCurrentSelection(): HistogramSelection;
  setSelection(selection: readonly [number, number] | undefined): void;
}

export const SociogramHistogram = wrap<SociogramHistogramProps, SociogramHistogramHandle>({
  name: "SociogramHistogram",
  tag: "sociogram-histogram",
  define: defineSociogramHistogram,
  defaults: HISTOGRAM_DEFAULTS,
  events: [
    ["brush", "onBrush"],
    ["selection", "onSelection"],
    ["barhover", "onBarHover"],
  ],
  methods: ["getCurrentSelection", "setSelection"],
});
