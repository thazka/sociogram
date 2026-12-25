// Vue 3 wrapper of the timeline:
// `import { SociogramTimeline } from "sociogram/vue/timeline"`.

import { defineSociogramTimeline } from "./timeline-element.js";
import { TIMELINE_DEFAULTS } from "./timeline-settings.js";
import type { TimelineAnimationDetail, TimelineBarDetail, TimelineMethods, TimelineSelectionDetail, TimelineSettings } from "./timeline-settings.js";
import type { SociogramView } from "./view.js";
import { wrap } from "./vue-element.js";

export type { TimeInput, TimelineAnimationDetail, TimelineBarDetail, TimelineSelection, TimelineSelectionDetail } from "./timeline-settings.js";

export type SociogramTimelineProps = Partial<TimelineSettings> & {
  /** The view to work on, as given by `@ready`. Keep it in a `shallowRef`. */
  view?: SociogramView | undefined;
  hidden?: boolean;
  onBrush?: (detail: TimelineSelectionDetail) => void;
  onSelection?: (detail: TimelineSelectionDetail) => void;
  onBarHover?: (detail: TimelineBarDetail) => void;
  onAnimationPlay?: (detail: TimelineAnimationDetail) => void;
  onAnimationPause?: (detail: TimelineAnimationDetail) => void;
  onAnimationTick?: (detail: TimelineAnimationDetail) => void;
};

/** What a template `ref` to the component exposes. */
export interface SociogramTimelineHandle extends TimelineMethods {}

export const SociogramTimeline = wrap<SociogramTimelineProps>({
  name: "SociogramTimeline",
  tag: "sociogram-timeline",
  define: defineSociogramTimeline,
  defaults: TIMELINE_DEFAULTS,
  events: [
    ["brush", "brush"],
    ["selection", "selection"],
    ["barhover", "barHover"],
    ["animationplay", "animationPlay"],
    ["animationpause", "animationPause"],
    ["animationtick", "animationTick"],
  ],
  methods: ["getCurrentSelection", "setSelection", "play", "pause", "stop", "isPlaying"],
});
