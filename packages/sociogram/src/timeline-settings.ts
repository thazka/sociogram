// The settings and event details of `<sociogram-timeline>`.

import { RANGE_DEFAULTS } from "./range-settings.js";
import type { RangeBarDetail, RangeChartElement, RangeChartSettings, RangeSelectionDetail } from "./range-settings.js";
import type { TimeInput } from "./time-data.js";

export type { TimeInput } from "./time-data.js";

export interface TimelineSettings extends RangeChartSettings<TimeInput, number | Date> {
  /**
   * `"time"`: values are times (numbers: milliseconds since 1970); `"number"`:
   * plain numbers, such as years or steps. Left out, `Date`s and text are times
   * and numbers are numbers.
   */
  mode: "time" | "number" | undefined;
  /** A play/pause button. */
  showAnimationControls: boolean;
  /** Milliseconds from one step of the animation to the next; a step is one bar. */
  animationSpeed: number;
  /** `"window"`: the range moves along; `"cumulative"`: its start stays and it grows. */
  animationMode: "window" | "cumulative";
}

/** Dates for times, numbers for numbers. */
export type TimelineSelection = [Date, Date] | [number, number] | undefined;
export type TimelineSelectionDetail = RangeSelectionDetail<Date> | RangeSelectionDetail<number>;
export type TimelineBarDetail = RangeBarDetail<Date> | RangeBarDetail<number>;

export interface TimelineAnimationDetail {
  selection: TimelineSelection;
  playing: boolean;
}

export interface TimelineMethods {
  getCurrentSelection(): TimelineSelection;
  /** Pick a range, both ends included (`"2026-03-10"` as the end is all of that day); `undefined` clears it. */
  setSelection(selection: readonly [TimeInput, TimeInput] | undefined): void;
  /** Move the range along the axis, from where it is; from the start when there is none or it is at the end. */
  play(): void;
  /** Stop where it is. */
  pause(): void;
  /** Stop, and go back to the range there was before `play`. */
  stop(): void;
  isPlaying(): boolean;
}

export interface SociogramTimelineElement extends Omit<RangeChartElement, keyof TimelineMethods>, TimelineMethods, TimelineSettings {}

export const TIMELINE_DEFAULTS: TimelineSettings = {
  ...RANGE_DEFAULTS,
  barCount: 250,
  mode: undefined,
  showAnimationControls: true,
  animationSpeed: 50,
  animationMode: "window",
};
