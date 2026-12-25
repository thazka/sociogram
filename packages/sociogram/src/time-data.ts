// Times for the timeline: reading them, bars of a round length, and the labels
// of the axis. Everything is in UTC, so a day is the same day for every reader.

import { fillBins, MAX_BARS, quantile, span } from "./histogram-data.js";
import type { Bins, BinSettings, Range } from "./histogram-data.js";

/** A `Date`, milliseconds since 1970, or ISO 8601 text (`2026-03-05`, `2026-03-05T14:30Z`). */
export type TimeInput = Date | number | string;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ISO = /^(\d{4})(?:-(\d\d)(?:-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:[.,](\d+))?)?\s?(Z|[+-]\d\d(?::?\d\d)?)?)?)?)?$/i;

function parseIso(text: string, end: boolean): number {
  const m = ISO.exec(text.trim());
  if (m === null) return Number.NaN;
  const part = (i: number, missing: number): number => (m[i] === undefined ? missing : Number(m[i]));
  const [year, month, day, hour, minute, second] = [part(1, 0), part(2, 1), part(3, 1), part(4, 0), part(5, 0), part(6, 0)];
  if (hour > 23 || minute > 59 || second > 59) return Number.NaN;
  const at = (y: number, mo: number, d: number): number => new Date(0).setUTCFullYear(y, mo - 1, d);
  const start = at(year, month, day);
  // February 30 would roll over into March.
  if (month > 12 || new Date(start).getUTCMonth() !== month - 1 || new Date(start).getUTCDate() !== day) return Number.NaN;
  // A day, month or year named as an end includes all of it.
  if (end && m[4] === undefined) {
    if (m[2] === undefined) return at(year + 1, 1, 1) - 1;
    return m[3] === undefined ? at(year, month + 1, 1) - 1 : start + DAY - 1;
  }
  const ms = m[7] === undefined ? 0 : Math.floor(Number(`0.${m[7]}`) * 1000);
  const zone = m[8];
  let offset = 0;
  if (zone !== undefined && zone.toUpperCase() !== "Z") {
    const digits = zone.slice(1).replace(":", "");
    offset = (zone.startsWith("-") ? -1 : 1) * (Number(digits.slice(0, 2)) * HOUR + Number(digits.slice(2) || 0) * MINUTE);
  }
  return start + hour * HOUR + minute * MINUTE + second * SECOND + ms - offset;
}

/**
 * Milliseconds since 1970, or `NaN` for anything that is not a time. Text has
 * to be ISO 8601: whether `01/02/2026` is in January or February is not
 * guessed. Text without a zone is UTC. `end`: a day (or month, or year) without
 * a time of day stands for its last millisecond.
 */
export function parseTime(value: unknown, end = false): number {
  if (typeof value === "string") return parseIso(value, end);
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Number.NaN;
  // Beyond this a `Date` cannot be made.
  return Math.abs(ms) <= 8.64e15 ? Math.floor(ms) : Number.NaN;
}

/** Whether a column holds times: its first entry decides. */
export function holdsTimes(values: ArrayLike<unknown>): boolean {
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== undefined && v !== null && v !== "") return typeof v === "string" || v instanceof Date;
  }
  return false;
}

/** Lengths a bar may have, so that it starts and ends at round times. */
const STEPS = [
  ...[1, 5, 10, 50, 100, 500],
  ...[1, 5, 15, 30].map((n) => n * SECOND),
  ...[1, 5, 15, 30].map((n) => n * MINUTE),
  ...[1, 3, 6, 12].map((n) => n * HOUR),
  ...[1, 2, 7, 14, 30, 90, 365].map((n) => n * DAY),
];

/** `undefined` when there is no time to show. `customExtent` is in milliseconds. */
export function makeTimeBins(input: ArrayLike<unknown>, settings: BinSettings = {}): Bins | undefined {
  const values = Float64Array.from({ length: input.length }, (_, i) => parseTime(input[i]));
  const sorted = values.filter((v) => !Number.isNaN(v)).sort();
  if (sorted.length === 0) return undefined;
  const ends = [sorted[0] as number, sorted[sorted.length - 1] as number] as const;
  const open = settings.useQuantiles === true;
  let [from, to]: readonly number[] = open ? [quantile(sorted, 0.05), quantile(sorted, 0.95)] : ends;
  const custom = settings.customExtent;
  if (custom !== undefined) {
    const [min, max] = custom;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) throw new RangeError("customExtent must be [start, end]");
    from = open ? Math.min(Math.max(from as number, min), max) : min;
    to = open ? Math.max(Math.min(to as number, max), min) : max;
  }

  const layout = (width: number): { lo: number; count: number } => {
    // Bars of days start at midnight, shorter ones at a multiple of their length.
    const unit = Math.min(width, DAY);
    const lo = Math.floor((from as number) / unit) * unit;
    return { lo, count: Math.floor(((to as number) - lo) / width) + 1 };
  };
  const given = settings.dataStep;
  let width: number;
  if (given !== undefined) {
    if (!(Number.isFinite(given) && given > 0)) throw new RangeError("dataStep must be a positive number of milliseconds");
    width = Math.max(1, Math.round(given));
    if (layout(width).count > MAX_BARS) width = Math.ceil(((to as number) - (from as number) + DAY) / MAX_BARS);
  } else {
    const bars = Math.min(MAX_BARS, Math.max(1, Math.floor(settings.barCount ?? 250) || 250));
    // Days in bars of a few hours would leave gaps between the days.
    const finest = [DAY, HOUR, MINUTE, SECOND].find((unit) => sorted.every((v) => v % unit === 0)) ?? 1;
    const year = 365 * DAY;
    width = STEPS.find((step) => step >= finest && layout(step).count <= bars) ?? Math.ceil(((to as number) - (from as number) + DAY) / bars / year) * year;
  }
  const { lo, count } = layout(width);
  return { ...fillBins(values, ends, { lo, hi: lo + count * width - 1, width, integer: true, open }, count), time: true };
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** A formatter in the reader's language; making one is slow, so they are kept. */
function format(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options);
  let made = formats.get(key);
  if (made === undefined) formats.set(key, (made = new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" })));
  return made;
}

/** A range in words, as exact as its ends are. */
export function spellTimes(bins: Bins, range: Range): string {
  const { start, end } = range;
  const days = bins.width % DAY === 0 || (start % DAY === 0 && (end + 1) % DAY === 0);
  const fine: Intl.DateTimeFormatOptions = bins.width >= MINUTE ? {} : bins.width >= SECOND ? { second: "2-digit" } : { second: "2-digit", fractionalSecondDigits: 3 };
  const how = format({ year: "numeric", month: "short", day: "numeric", ...(days ? {} : { hour: "2-digit", minute: "2-digit", ...fine }) });
  const low = bins.below && start <= bins.lo;
  const high = bins.above && end >= bins.hi;
  if (!low && !high) return how.formatRange(start, end);
  return `${low ? "≤ " : ""}${how.format(start)} – ${high ? "≥ " : ""}${how.format(end)}`;
}

export interface Tick {
  /** 0 to 1 along the axis. */
  at: number;
  text: string;
}

type Unit = "year" | "month" | "day" | "hour" | "minute" | "second" | "ms";
const LENGTH: Record<Unit, number> = { ms: 1, second: SECOND, minute: MINUTE, hour: HOUR, day: DAY, month: 30.44 * DAY, year: 365.25 * DAY };
const COUNTS: readonly (readonly [Unit, readonly number[]])[] = [
  ["ms", [1, 10, 100]],
  ["second", [1, 5, 15, 30]],
  ["minute", [1, 5, 15, 30]],
  ["hour", [1, 3, 6, 12]],
  ["day", [1, 2, 7, 14]],
  ["month", [1, 3, 6]],
  ["year", [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]],
];

/** The round times from `lo` to `hi`, `n` units apart. */
function roundTimes(lo: number, hi: number, unit: Unit, n: number): number[] {
  const out: number[] = [];
  if (unit === "month" || unit === "year") {
    const months = unit === "year" ? n * 12 : n;
    const date = new Date(lo);
    for (let m = Math.floor((date.getUTCFullYear() * 12 + date.getUTCMonth()) / months) * months; ; m += months) {
      const t = new Date(0).setUTCFullYear(Math.floor(m / 12), m - Math.floor(m / 12) * 12, 1);
      if (!(t <= hi)) return out;
      if (t >= lo) out.push(t);
    }
  }
  const step = n * LENGTH[unit];
  const monday = unit === "day" && n >= 7 ? 4 * DAY : 0; // 1970 began on a Thursday
  for (let t = Math.ceil((lo - monday) / step) * step + monday; t <= hi; t += step) out.push(t);
  return out;
}

/**
 * Labels for an axis with room for `room` of them. The first one, and every one
 * where the year (or day) changes, says which year (or day) it is.
 */
export function timeTicks(bins: Bins, room: number, formatter?: (value: Date) => string): Tick[] {
  const { lo, hi } = bins;
  const last = ["year", 1000] as const;
  const [unit, n] = COUNTS.flatMap(([u, counts]) => counts.map((c) => [u, c] as const)).find(([u, c]) => (hi - lo) / (LENGTH[u] * c) <= room) ?? last;
  let times = roundTimes(lo, hi, unit, n);
  if (times.length === 0) times = [lo];
  const year = (t: number): number => new Date(t).getUTCFullYear();
  const day = (t: number): number => Math.floor(t / DAY);
  return times.map((t, i) => {
    const before = times[i - 1];
    const newYear = before === undefined || year(before) !== year(t);
    const text = (): string => {
      if (unit === "year") return format({ year: "numeric" }).format(t);
      if (unit === "month") return format({ month: "short", ...(newYear ? { year: "numeric" } : {}) }).format(t);
      const date: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", ...(newYear ? { year: "numeric" } : {}) };
      if (unit === "day") return format(date).format(t);
      const newDay = before === undefined || day(before) !== day(t);
      if (newDay && t % DAY === 0) return format(date).format(t);
      const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", ...(unit === "second" || unit === "ms" ? { second: "2-digit" } : {}), ...(unit === "ms" ? { fractionalSecondDigits: 3 } : {}) };
      return format(newDay ? { day: "numeric", month: "short", ...time } : time).format(t);
    };
    return { at: (t - lo) / span(bins), text: formatter?.(new Date(t)) ?? text() };
  });
}

/** Labels for an axis of plain numbers (years, steps). */
export function numberTicks(bins: Bins, room: number, text: (value: number) => string): Tick[] {
  const length = span(bins);
  if (length === 0) return [{ at: 0, text: text(bins.lo) }];
  const least = length / Math.max(room, 1);
  const power = 10 ** Math.floor(Math.log10(least));
  let step = ([1, 2, 5, 10].find((n) => n * power >= least) ?? 10) * power;
  if (bins.integer) step = Math.max(1, Math.round(step));
  const out: Tick[] = [];
  // Counted, not added up: 0.1 + 0.2 is not 0.3.
  for (let i = Math.ceil(bins.lo / step); i * step <= bins.hi; i++) out.push({ at: (i * step - bins.lo) / length, text: text(Number((i * step).toPrecision(12))) });
  return out.length > 0 ? out : [{ at: 0, text: text(bins.lo) }];
}
