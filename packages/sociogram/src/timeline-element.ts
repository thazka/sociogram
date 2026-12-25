// `sociogram/timeline`: `<sociogram-timeline>`, when the nodes or links came
// about, with a range of time that can be picked, and played like a film.
// Separate from the rest, so it is bundled only when imported, and safe to
// import on a server.
//
//   import { defineSociogramTimeline } from "sociogram/timeline";
//   defineSociogramTimeline();                       // once, in the browser
//   timeline.view = view;
//   timeline.accessor = "joinedAt";                  // a column of setNodeData
//
// Events (all `CustomEvent`): `brush` (while the range changes) and `selection`
// (when done), detail `{ selection, manual }`; `barhover`, detail
// `{ rangeStart, rangeEnd, count }`; `animationplay`, `animationpause` and
// `animationtick`, detail `{ selection, playing }`.

import { makeBins, spellRange } from "./histogram-data.js";
import type { Bins } from "./histogram-data.js";
import { formatValue } from "./legend-data.js";
import { rangeChart } from "./range-chart.js";
import type { RangeKind } from "./range-chart.js";
import { holdsTimes, makeTimeBins, numberTicks, parseTime, spellTimes, timeTicks } from "./time-data.js";
import { TimelinePlayer } from "./timeline-player.js";
import { TIMELINE_DEFAULTS } from "./timeline-settings.js";
import type { SociogramTimelineElement, TimelineSettings } from "./timeline-settings.js";

export type * from "./timeline-settings.js";

declare global {
  interface HTMLElementTagNameMap {
    "sociogram-timeline": SociogramTimelineElement;
  }
}

/** Pixels a label of the axis takes. */
const LABEL_WIDTH = 100;
const PLAY = "M3 1.5v13l11-6.5z";
const PAUSE = "M3 1.5h3.5v13H3zM9.5 1.5H13v13H9.5z";
const players = new WeakMap<HTMLElement, TimelinePlayer>();

const text = (value: number, bins: Bins, settings: Readonly<TimelineSettings>): string => settings.formatter?.(bins.time ? new Date(value) : value) ?? formatValue(value);

const KIND: RangeKind<TimelineSettings> = {
  tag: "sociogram-timeline",
  title: "Timeline",
  defaults: TIMELINE_DEFAULTS,
  source: ["mode"],
  bins: (values, settings, { mode }) => ((mode ?? (holdsTimes(values) ? "time" : "number")) === "time" ? makeTimeBins(values, settings) : makeBins(values, settings)),
  read: parseValue,
  give: (value, bins) => (bins.time ? new Date(value) : value),
  text,
  spell: (range, bins, settings) =>
    bins.time && settings.formatter === undefined ? spellTimes(bins, range) : spellRange(bins, range, (value) => text(value, bins, settings)),
  ticks: (bins, width, settings) => {
    const room = Math.max(1, Math.floor(width / LABEL_WIDTH));
    return bins.time ? timeTicks(bins, room, settings.formatter) : numberTicks(bins, room, (value) => text(value, bins, settings));
  },
  attach: (chart) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "play";
    button.setAttribute("part", "play");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path"));
    button.appendChild(svg);
    chart.row.prepend(button);
    const host = chart.host as SociogramTimelineElement;
    const player = new TimelinePlayer(
      chart,
      (what) => chart.emit(`animation${what}`, { selection: host.getCurrentSelection(), playing: player.playing }),
      () => {
        button.hidden = !chart.settings.showAnimationControls;
        button.setAttribute("aria-label", player.playing ? "Pause" : "Play");
        path.setAttribute("d", player.playing ? PAUSE : PLAY);
      },
    );
    button.addEventListener("click", () => (player.playing ? player.pause() : player.play()));
    players.set(chart.host, player);
    return player;
  },
};

/** Numbers keep their fraction: with plain numbers they are not times. */
function parseValue(value: unknown, end: boolean): number {
  return typeof value === "number" ? value : parseTime(value, end);
}

/** Register the element (once; later calls return the existing class). Browser only. */
export function defineSociogramTimeline(tagName = KIND.tag): CustomElementConstructor {
  if (typeof customElements === "undefined") throw new Error("defineSociogramTimeline must be called in a browser");
  const existing = customElements.get(tagName);
  if (existing !== undefined) return existing;

  class TimelineElement extends rangeChart(KIND) {
    play(): void {
      players.get(this)?.play();
    }
    pause(): void {
      players.get(this)?.pause();
    }
    stop(): void {
      players.get(this)?.stop();
    }
    isPlaying(): boolean {
      return players.get(this)?.playing ?? false;
    }
  }

  customElements.define(tagName, TimelineElement);
  return TimelineElement;
}
