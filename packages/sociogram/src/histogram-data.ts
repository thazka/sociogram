// The bars of a histogram or timeline and the ranges picked on them. Pure
// functions: no view and no DOM.

export interface BinSettings {
  customExtent?: readonly [number, number] | undefined;
  useQuantiles?: boolean;
  barCount?: number;
  dataStep?: number | undefined;
}

export interface Bins {
  /** The ends of the axis. */
  lo: number;
  hi: number;
  /** Width of a bar in values. */
  width: number;
  /**
   * The values and `width` are whole: ranges then include their end, and `hi`
   * is the last value of the last bar.
   */
  integer: boolean;
  /** The values are times (milliseconds since 1970). */
  time?: true;
  /** Values beyond the ends are counted in the end bars. */
  open: boolean;
  /** The first or last bar does hold values beyond its end of the axis. */
  below: boolean;
  above: boolean;
  counts: number[];
  values: Float64Array;
  /** The bar of every item, -1 without one. */
  bar: Int32Array;
}

/** A picked range of values. */
export interface Range {
  start: number;
  end: number;
  /** `end` itself is outside: the next bar starts there. */
  exclusive: boolean;
}

export const MAX_BARS = 1000;

export function quantile(sorted: Float64Array, q: number): number {
  const at = q * (sorted.length - 1);
  const low = Math.floor(at);
  return (sorted[low] as number) + ((sorted[Math.ceil(at)] as number) - (sorted[low] as number)) * (at - low);
}

/** `undefined` when there is no number to show. */
export function makeBins(input: ArrayLike<unknown>, settings: BinSettings = {}): Bins | undefined {
  const values = Float64Array.from({ length: input.length }, (_, i) => {
    const v = input[i];
    return typeof v === "number" && Number.isFinite(v) ? v : Number.NaN;
  });
  const sorted = values.filter((v) => !Number.isNaN(v)).sort();
  if (sorted.length === 0) return undefined;
  const open = settings.useQuantiles === true;
  let lo = open ? quantile(sorted, 0.05) : (sorted[0] as number);
  let hi = open ? quantile(sorted, 0.95) : (sorted[sorted.length - 1] as number);
  const custom = settings.customExtent;
  if (custom !== undefined) {
    const [min, max] = custom;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) throw new RangeError("customExtent must be [min, max]");
    // With quantiles the given extent limits them; on its own it is the axis.
    lo = open ? Math.min(Math.max(lo, min), max) : min;
    hi = open ? Math.max(Math.min(hi, max), min) : max;
  }

  const bars = Math.min(MAX_BARS, Math.max(1, Math.floor(settings.barCount ?? 30) || 30));
  const step = settings.dataStep;
  if (step !== undefined && !(Number.isFinite(step) && step > 0)) throw new RangeError("dataStep must be a positive number");
  // Few whole numbers get a bar each, so that there are no gaps between them.
  const integer = step === undefined && sorted.every((v) => Number.isInteger(v)) && Math.ceil(hi) - Math.floor(lo) < bars;
  let count: number;
  let width: number;
  if (integer) {
    lo = Math.floor(lo);
    hi = Math.ceil(hi);
    count = hi - lo + 1;
    width = 1;
  } else if (hi === lo) {
    count = 1;
    width = 0;
  } else {
    count = step === undefined ? bars : Math.min(MAX_BARS, Math.max(1, Math.ceil((hi - lo) / step - 1e-9)));
    width = step === undefined || count === MAX_BARS ? (hi - lo) / count : step;
  }

  const ends = [sorted[0] as number, sorted[sorted.length - 1] as number] as const;
  return fillBins(values, ends, { lo, hi, width, integer, open }, count);
}

/** Count the values (`NaN`: none) into bars; `ends` are the smallest and largest. */
export function fillBins(values: Float64Array, ends: readonly [number, number], axis: Pick<Bins, "lo" | "hi" | "width" | "integer" | "open">, count: number): Bins {
  const { lo, hi, width, open } = axis;
  const counts = new Array<number>(count).fill(0);
  const bar = new Int32Array(values.length).fill(-1);
  values.forEach((v, i) => {
    if (Number.isNaN(v) || (!open && (v < lo || v > hi))) return;
    const at = width === 0 ? 0 : Math.min(count - 1, Math.max(0, Math.floor((v - lo) / width)));
    bar[i] = at;
    counts[at] = (counts[at] as number) + 1;
  });
  return { ...axis, below: open && ends[0] < lo, above: open && ends[1] > hi, counts, values, bar };
}

/** The range of the bars `a` to `b`, both included. */
export function barRange(bins: Bins, a: number, b: number): Range {
  const [first, last] = a <= b ? [a, b] : [b, a];
  const start = bins.lo + first * bins.width;
  if (bins.integer) return { start, end: bins.lo + (last + 1) * bins.width - 1, exclusive: false };
  const top = last >= bins.counts.length - 1;
  return { start, end: top ? bins.hi : bins.lo + (last + 1) * bins.width, exclusive: !top };
}

/** A range in words; an end that stands for values beyond it says so. */
export function spellRange(bins: Bins, range: Range, text: (value: number) => string): string {
  const low = bins.below && range.start <= bins.lo ? "≤ " : "";
  const high = bins.above && range.end >= bins.hi ? "≥ " : "";
  if (range.start === range.end) return `${low || high}${text(range.start)}`;
  return `${low}${text(range.start)} – ${high}${text(range.end)}`;
}

/** Length of the axis in values. */
export const span = (bins: Bins): number => (bins.integer ? bins.counts.length * bins.width : bins.hi - bins.lo);

/** Where a range is on the axis, both 0 to 1. */
export function rangeSpan(bins: Bins, range: Range): [number, number] {
  const length = span(bins);
  if (length === 0) return [0, 1];
  const clamp = (x: number): number => Math.min(1, Math.max(0, x));
  return [clamp((range.start - bins.lo) / length), clamp((range.end + (bins.integer ? 1 : 0) - bins.lo) / length)];
}

/** The first and last bar of a range. */
export function barsOf(bins: Bins, range: Range): [number, number] {
  const [a, b] = rangeSpan(bins, range);
  const half = 0.5 / bins.counts.length;
  const first = barAt(bins, a + half);
  return [first, Math.max(first, barAt(bins, b - half))];
}

/** The value at `x` (0 to 1) of the axis. */
export function valueAt(bins: Bins, x: number): number {
  const at = bins.lo + Math.min(1, Math.max(0, x)) * span(bins);
  return bins.integer ? Math.min(bins.hi, Math.floor(at)) : at;
}

/** The bar at `x` (0 to 1) of the axis. */
export function barAt(bins: Bins, x: number): number {
  return Math.min(bins.counts.length - 1, Math.max(0, Math.floor(x * bins.counts.length)));
}

/** The items whose value is in the range. */
export function itemsIn(bins: Bins, range: Range): number[] {
  // With outliers in the end bars, a range that reaches an end takes them too.
  const min = bins.open && range.start <= bins.lo ? Number.NEGATIVE_INFINITY : range.start;
  const max = bins.open && range.end >= bins.hi ? Number.POSITIVE_INFINITY : range.end;
  const out: number[] = [];
  bins.values.forEach((v, i) => {
    if (v >= min && (range.exclusive && max === range.end ? v < max : v <= max)) out.push(i);
  });
  return out;
}

/** Items per bar among those listed. */
export function countsOf(bins: Bins, items: ArrayLike<number>): number[] {
  const out = new Array<number>(bins.counts.length).fill(0);
  for (let i = 0; i < items.length; i++) {
    const at = bins.bar[items[i] as number];
    if (at !== undefined && at >= 0) out[at] = (out[at] as number) + 1;
  }
  return out;
}

/** A drag on the axis: a new range, or moving or stretching one. */
export type Drag =
  | { kind: "new"; anchor: number; from: number; moved: boolean }
  | { kind: "start" | "end" | "move"; anchor: number; from: number; range: Range; moved: boolean };

/**
 * The range a drag stands for with the pointer at `x` (0 to 1). `sticky`: it
 * starts and ends at bar edges.
 */
export function draggedRange(bins: Bins, drag: Drag, x: number, sticky: boolean): Range {
  const between = (a: number, b: number): Range => {
    const [first, last] = a <= b ? [a, b] : [b, a];
    if (sticky) return barRange(bins, barAt(bins, first), barAt(bins, last));
    return { start: valueAt(bins, first), end: valueAt(bins, last), exclusive: false };
  };
  if (drag.kind === "new") return between(drag.anchor, x);
  const [a, b] = rangeSpan(bins, drag.range);
  // The middle of the first and last bar of the range stands for the bar.
  const half = sticky ? 0.5 / bins.counts.length : 0;
  if (drag.kind === "start") return between(x, b - half);
  if (drag.kind === "end") return between(a + half, x);
  const shift = Math.min(1 - b, Math.max(-a, x - drag.anchor));
  const step = sticky ? Math.round(shift * bins.counts.length) / bins.counts.length : shift;
  return between(a + step + half, b + step - half);
}
