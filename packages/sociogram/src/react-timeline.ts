"use client";

// React wrapper of the timeline:
// `import { SociogramTimeline } from "sociogram/react/timeline"`.

import { defineSociogramTimeline } from "./timeline-element.js";
import { TIMELINE_DEFAULTS } from "./timeline-settings.js";
import type { TimelineAnimationDetail, TimelineBarDetail, TimelineMethods, TimelineSelectionDetail, TimelineSettings } from "./timeline-settings.js";
import { wrap } from "./react-element.js";
import type { ElementProps } from "./react-element.js";

export type { TimeInput, TimelineAnimationDetail, TimelineBarDetail, TimelineSelection, TimelineSelectionDetail } from "./timeline-settings.js";

export type SociogramTimelineProps = Partial<TimelineSettings> &
  ElementProps & {
    onBrush?: (detail: TimelineSelectionDetail) => void;
    onSelection?: (detail: TimelineSelectionDetail) => void;
    onBarHover?: (detail: TimelineBarDetail) => void;
    onAnimationPlay?: (detail: TimelineAnimationDetail) => void;
    onAnimationPause?: (detail: TimelineAnimationDetail) => void;
    onAnimationTick?: (detail: TimelineAnimationDetail) => void;
  };

/** Imperative handle, available through `ref`. */
export interface SociogramTimelineHandle extends TimelineMethods {}

export const SociogramTimeline = wrap<SociogramTimelineProps, SociogramTimelineHandle>({
  name: "SociogramTimeline",
  tag: "sociogram-timeline",
  define: defineSociogramTimeline,
  defaults: TIMELINE_DEFAULTS,
  events: [
    ["brush", "onBrush"],
    ["selection", "onSelection"],
    ["barhover", "onBarHover"],
    ["animationplay", "onAnimationPlay"],
    ["animationpause", "onAnimationPause"],
    ["animationtick", "onAnimationTick"],
  ],
  methods: ["getCurrentSelection", "setSelection", "play", "pause", "stop", "isPlaying"],
});
