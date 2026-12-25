// The animation of the timeline: a range that moves (or grows) a bar at a time.

import { barRange, barsOf } from "./histogram-data.js";
import type { Range } from "./histogram-data.js";
import type { RangeChart, RangeExtra } from "./range-chart.js";
import type { TimelineSettings } from "./timeline-settings.js";

/** Without a range to start from, the moving one is this share of the axis. */
const SHARE = 0.1;
/** The page gets at least this long (ms) to itself between two steps. */
const BREATH = 4;

type Chart = Pick<RangeChart<TimelineSettings>, "settings" | "bins" | "range" | "apply" | "settled">;

export class TimelinePlayer implements RangeExtra {
  readonly #chart: Chart;
  readonly #tell: (what: "play" | "pause" | "tick") => void;
  readonly #redraw: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The range there was before `play`, for `stop`. */
  #origin: { range: Range | undefined } | undefined;

  constructor(chart: Chart, tell: (what: "play" | "pause" | "tick") => void, redraw: () => void) {
    this.#chart = chart;
    this.#tell = tell;
    this.#redraw = redraw;
  }

  get playing(): boolean {
    return this.#timer !== undefined;
  }

  play(): void {
    const { bins, range, settings } = this.#chart;
    if (this.playing || bins === undefined) return;
    this.#origin ??= { range };
    const last = bins.counts.length - 1;
    const grows = settings.animationMode === "cumulative";
    let [a, b] = range === undefined ? [0, last] : barsOf(bins, range);
    if (b >= last) {
      // Nowhere to go: from the start again, as wide as it was.
      const all = a === 0;
      const width = all ? Math.max(1, Math.round((last + 1) * SHARE)) : b - a + 1;
      if (grows) b = a;
      else [a, b] = [0, width - 1];
    }
    this.#wait(settings.animationSpeed);
    this.#chart.apply(barRange(bins, a, b));
    // A listener may have stopped it, or destroyed the view.
    if (!this.playing) return;
    this.#tell("play");
    this.#redraw();
  }

  pause(): void {
    if (!this.playing) return;
    this.#halt();
    this.#tell("pause");
    this.#chart.settled();
  }

  stop(): void {
    const playing = this.playing;
    const origin = this.#origin;
    this.#halt();
    this.#origin = undefined;
    if (origin !== undefined) this.#chart.apply(origin.range);
    if (playing) this.#tell("pause");
    if (origin !== undefined) this.#chart.settled();
  }

  draw(): void {
    this.#redraw();
  }

  interrupted(): void {
    this.#origin = undefined;
    if (!this.playing) return;
    this.#halt();
    this.#tell("pause");
  }

  #halt(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#redraw();
  }

  #wait(ms: number): void {
    this.#timer = setTimeout(() => this.#step(), ms);
  }

  #step(): void {
    const { bins, range, settings } = this.#chart;
    if (bins === undefined || range === undefined) return this.interrupted();
    const [a, b] = barsOf(bins, range);
    const last = bins.counts.length - 1;
    if (b >= last) return this.pause();
    const began = performance.now();
    this.#chart.apply(barRange(bins, settings.animationMode === "cumulative" ? a : a + 1, b + 1));
    if (!this.playing) return;
    this.#tell("tick");
    if (!this.playing) return;
    if (b + 1 >= last) return this.pause();
    // A large graph takes a while to select in; that is part of the step.
    this.#wait(Math.max(BREATH, settings.animationSpeed - (performance.now() - began)));
  }
}
