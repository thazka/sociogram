// Vue 3 wrapper of the histogram:
// `import { SociogramHistogram } from "sociogram/vue/histogram"`.

import { defineSociogramHistogram } from "./histogram-element.js";
import { HISTOGRAM_DEFAULTS } from "./histogram-settings.js";
import type { HistogramBarDetail, HistogramSelection, HistogramSelectionDetail, HistogramSettings } from "./histogram-settings.js";
import type { SociogramView } from "./view.js";
import { wrap } from "./vue-element.js";

export type { HistogramBarDetail, HistogramSelection, HistogramSelectionDetail } from "./histogram-settings.js";

export type SociogramHistogramProps = Partial<HistogramSettings> & {
  /** The view to work on, as given by `@ready`. Keep it in a `shallowRef`. */
  view?: SociogramView | undefined;
  hidden?: boolean;
  onBrush?: (detail: HistogramSelectionDetail) => void;
  onSelection?: (detail: HistogramSelectionDetail) => void;
  onBarHover?: (detail: HistogramBarDetail) => void;
};

/** What a template `ref` to the component exposes. */
export interface SociogramHistogramHandle {
  getCurrentSelection(): HistogramSelection;
  setSelection(selection: readonly [number, number] | undefined): void;
}

export const SociogramHistogram = wrap<SociogramHistogramProps>({
  name: "SociogramHistogram",
  tag: "sociogram-histogram",
  define: defineSociogramHistogram,
  defaults: HISTOGRAM_DEFAULTS,
  events: [
    ["brush", "brush"],
    ["selection", "selection"],
    ["barhover", "barHover"],
  ],
  methods: ["getCurrentSelection", "setSelection"],
});
