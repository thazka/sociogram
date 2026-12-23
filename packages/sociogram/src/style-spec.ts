// What a host asks for (`setNodeColors({ strategy, values, ... })`) turned into
// the numbers the engine takes. This side handles what only JavaScript can:
// colour strings, categories, callbacks and the choice of a strategy. The
// numeric work (degrees, percentiles, parallel links, scales, palettes) is in
// the engine. Bad input throws `RangeError` before the engine is touched.

import { parseColor } from "./color.js";
import type { NodeImageSpec } from "./node-images.js";
import type { NodeShapeSpec } from "./node-shapes.js";
import type { Color } from "./color.js";

export type NodeColorStrategy = "single" | "categorical" | "continuous" | "map" | "degree" | "preciseDegree" | "linkDirection" | "direct";
export type NodeSizeStrategy = "single" | "auto" | "degree" | "preciseDegree" | "direct";
export type LinkColorStrategy = "single" | "sum" | "average" | "count" | "categorical" | "direct";
export type LinkWidthStrategy = "single" | "sum" | "average" | "count" | "direct";

export interface NodeColorSpec {
  /** Left out: chosen from the other fields (see the README). */
  strategy?: NodeColorStrategy;
  /** One value per node. */
  values?: ArrayLike<unknown>;
  /** Colours for `categorical`, `continuous`, `degree`, `preciseDegree` (3 for `linkDirection`: source, both, target). */
  palette?: readonly Color[];
  /** Colour per value for `map`. */
  map?: Readonly<Record<string, Color>>;
  /** Colour from a value, for `direct`. Return nothing for the `unknown` colour. */
  fn?: (value: unknown, index: number) => Color | null | undefined;
  /** For values that have no colour. */
  unknown?: Color;
  /** For `single`. */
  default?: Color;
  /**
   * Cut outliers: the scale runs from one quantile to the other (0..1), for
   * `continuous`, `degree` and `preciseDegree`. `degree` uses `[0.05, 0.95]`
   * when left out.
   */
  quantileExtent?: readonly [number, number];
}

export interface NodeSizeSpec {
  strategy?: NodeSizeStrategy;
  /** One value per node. */
  values?: ArrayLike<unknown>;
  /** `[min, max]` in pixels for `auto`, `degree` and `preciseDegree`. */
  range?: readonly [number, number];
  /** Size in pixels from a value, for `direct`. Return nothing for the `default` size. */
  fn?: (value: unknown, index: number) => number | null | undefined;
  /** For `single` and for values that have no size. */
  default?: number;
  /** As for node colours, for `auto`, `degree` and `preciseDegree`. */
  quantileExtent?: readonly [number, number];
}

export interface LinkColorSpec {
  strategy?: LinkColorStrategy;
  /** One value per link, in the order of `edges`. */
  values?: ArrayLike<unknown>;
  palette?: readonly Color[];
  fn?: (value: unknown, index: number) => Color | null | undefined;
  unknown?: Color;
  default?: Color;
}

export interface LinkWidthSpec {
  strategy?: LinkWidthStrategy;
  /** One value per link, in the order of `edges`. */
  values?: ArrayLike<unknown>;
  /** `[min, max]` in pixels for `sum`, `average` and `count`. */
  range?: readonly [number, number];
  fn?: (value: unknown, index: number) => number | null | undefined;
  default?: number;
}

/** The stroke of a link; the numbers 0, 1 and 2 mean the same. */
export type LinkStyle = "solid" | "dashed" | "dotted" | 0 | 1 | 2;

export interface LinkStyleSpec {
  /** One entry per link. */
  values?: ArrayLike<unknown>;
  /** Stroke from a value. Return nothing for the default. */
  fn?: (value: unknown, index: number) => LinkStyle | null | undefined;
  /** For links without a valid stroke. Default `"solid"`. */
  default?: LinkStyle;
}

export interface LinkArrowSpec {
  /** One boolean (or 0 / 1) per link. */
  values?: ArrayLike<unknown>;
  fn?: (value: unknown, index: number) => boolean | null | undefined;
  /** For links without a valid value, and for all links when there are no values. Default `false`. */
  default?: boolean;
}

/** The styles a `GraphData` may carry; applied right after the data is set. */
export interface StyleSpecs {
  nodeColors?: NodeColorSpec;
  nodeSizes?: NodeSizeSpec;
  linkColors?: LinkColorSpec;
  linkWidths?: LinkWidthSpec;
  linkStyles?: LinkStyleSpec;
  linkArrows?: LinkArrowSpec;
  nodeShapes?: NodeShapeSpec;
  nodeImages?: NodeImageSpec;
}

/** Strategy codes shared with the engine (`sociogram_core::style`). */
const NODE_COLOR = { single: 0, direct: 1, categories: 2, buckets: 3, continuous: 4, degree: 5, preciseDegree: 6, linkDirection: 7 } as const;
const SIZE = { single: 0, direct: 1, auto: 2, degree: 3, preciseDegree: 4 } as const;
const LINK_COLOR = { single: 0, direct: 1, categories: 2, buckets: 3, sum: 4, average: 5, count: 6 } as const;
const LINK_WIDTH = { single: 0, direct: 1, sum: 2, average: 3, count: 4 } as const;

const EMPTY = new Float32Array(0);

/** The arguments of an engine colour call. Unused arrays are empty. */
export interface ColorCall {
  mode: number;
  values: Float32Array;
  direct: Float32Array;
  palette: Float32Array;
  unknown: Float32Array;
  default: Float32Array;
  /** Outlier bounds of a node gradient; left out or `NaN` for the default. */
  low?: number;
  high?: number;
  /** For the legend: category names, or the sorted strings behind ranks. */
  names?: string[];
}

/** The arguments of an engine size or width call; `NaN` means "not given". */
export interface SizeCall {
  mode: number;
  values: Float32Array;
  min: number;
  max: number;
  default: number;
  low?: number;
  high?: number;
}

/** What the plan needs to know about the graph. */
export interface StyleContext {
  /** Number of nodes (for node specs) or links (for link specs). */
  count: number;
  hasLinks: boolean;
}

function checkKeys(spec: object, allowed: readonly string[]): void {
  if (typeof spec !== "object" || spec === null) throw new RangeError("expected an object with a strategy and its options");
  for (const key of Object.keys(spec)) {
    if (!allowed.includes(key)) throw new RangeError(`unknown option "${key}"`);
  }
}

function oneOf<T extends string>(value: T | undefined, allowed: readonly T[]): T | undefined {
  if (value !== undefined && !allowed.includes(value)) {
    throw new RangeError(`unknown strategy "${String(value)}" (one of ${allowed.join(", ")})`);
  }
  return value;
}

type Kind = "none" | "numbers" | "categories";

/** Whether the values are numbers (missing ones aside), anything else, or nothing at all. */
function kindOf(values: ArrayLike<unknown> | undefined): Kind {
  if (values === undefined) return "none";
  let numbers = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || v === undefined) continue;
    if (typeof v === "number" || typeof v === "bigint") numbers++;
    else return "categories";
  }
  return numbers > 0 ? "numbers" : "none";
}

function needValues(values: ArrayLike<unknown> | undefined, count: number, what: string): ArrayLike<unknown> {
  if (values === undefined) throw new RangeError(`${what} needs values`);
  checkLength(values, count);
  return values;
}

function checkLength(values: ArrayLike<unknown>, count: number): void {
  if (values.length !== count) throw new RangeError(`values must have one entry per item (${count} expected, got ${values.length})`);
}

function toNumbers(values: ArrayLike<unknown>): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < out.length; i++) {
    const v = values[i];
    out[i] = typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : Number.NaN;
  }
  return out;
}

/** `[low, high]` quantiles of a `quantileExtent`; `NaN` when left out. */
function boundsOf(extent: readonly [number, number] | undefined): { low: number; high: number } {
  if (extent === undefined) return { low: Number.NaN, high: Number.NaN };
  const [low, high] = extent;
  if (!Array.isArray(extent) || extent.length !== 2 || !(low >= 0 && low < high && high <= 1)) {
    throw new RangeError("quantileExtent must be [low, high] with 0 <= low < high <= 1");
  }
  return { low, high };
}

/**
 * Index of each distinct value, in order of first appearance (`NaN` for missing
 * ones), and the values as names in that order.
 */
function categoriesOf(values: ArrayLike<unknown>): { values: Float32Array; names: string[] } {
  const seen = new Map<unknown, number>();
  const out = new Float32Array(values.length);
  for (let i = 0; i < out.length; i++) {
    const v = values[i];
    if (v === null || v === undefined) {
      out[i] = Number.NaN;
      continue;
    }
    const key = typeof v === "object" ? String(v) : v;
    let index = seen.get(key);
    if (index === undefined) seen.set(key, (index = seen.size));
    out[i] = index;
  }
  return { values: out, names: Array.from(seen.keys(), String) };
}

/** Position of each distinct value in their sorted order (`NaN` for missing ones). */
function toRanks(values: ArrayLike<unknown>): { values: Float32Array; names: string[] } {
  const distinct = [...new Set(Array.from(values, (v) => (v === null || v === undefined ? undefined : String(v))))].filter((v): v is string => v !== undefined).sort();
  const rank = new Map(distinct.map((v, i) => [v, i]));
  return { values: Float32Array.from(values, (v) => (v === null || v === undefined ? Number.NaN : (rank.get(String(v)) as number))), names: distinct };
}

function oneColor(color: Color | undefined, what: string): Float32Array {
  if (color === undefined) return EMPTY;
  const c = parseColor(color);
  if (c === undefined) throw new RangeError(`${what} is not a colour: ${String(color)}`);
  return Float32Array.from(c);
}

function paletteOf(colors: readonly Color[] | undefined): Float32Array {
  const out = new Float32Array((colors?.length ?? 0) * 4);
  for (const [i, color] of (colors ?? []).entries()) {
    const c = parseColor(color);
    if (c === undefined) throw new RangeError(`palette[${i}] is not a colour: ${String(color)}`);
    out.set(c, i * 4);
  }
  return out;
}

/** One RGBA per item; `NaN` where the host's value is not a colour. */
function colorsOf(count: number, pick: (i: number) => unknown): Float32Array {
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const c = parseColor(pick(i));
    if (c === undefined) out.fill(Number.NaN, i * 4, i * 4 + 4);
    else out.set(c, i * 4);
  }
  return out;
}

function sizesOf(count: number, pick: (i: number) => unknown): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const v = pick(i);
    out[i] = typeof v === "number" ? v : Number.NaN;
  }
  return out;
}

function rangeOf(range: readonly [number, number] | undefined): [number, number] {
  if (range === undefined) return [Number.NaN, Number.NaN];
  const [min, max] = range;
  if (!Array.isArray(range) || range.length !== 2 || !Number.isFinite(min) || !Number.isFinite(max) || min < 0 || min > max) {
    throw new RangeError("range must be [min, max] with 0 <= min <= max");
  }
  return [min, max];
}

function sizeDefault(value: number | undefined): number {
  if (value === undefined) return Number.NaN;
  if (!Number.isFinite(value) || value < 0) throw new RangeError("default must be a number of at least 0");
  return value;
}

function colorCall(mode: number, parts: Partial<ColorCall>): ColorCall {
  return { mode, values: EMPTY, direct: EMPTY, palette: EMPTY, unknown: EMPTY, default: EMPTY, ...parts };
}

const COLOR_KEYS = ["strategy", "values", "palette", "map", "fn", "unknown", "default", "quantileExtent"] as const;
const SIZE_KEYS = ["strategy", "values", "range", "fn", "default"] as const;
const NODE_SIZE_KEYS = [...SIZE_KEYS, "quantileExtent"] as const;
const LINK_COLOR_KEYS = ["strategy", "values", "palette", "fn", "unknown", "default"] as const;

export function planNodeColors(spec: NodeColorSpec, ctx: StyleContext): ColorCall {
  checkKeys(spec, COLOR_KEYS);
  const kind = kindOf(spec.values);
  const strategy =
    oneOf(spec.strategy, ["single", "categorical", "continuous", "map", "degree", "preciseDegree", "linkDirection", "direct"]) ??
    (spec.fn !== undefined ? "direct" : spec.map !== undefined ? "map" : kind === "numbers" ? "continuous" : kind === "categories" ? "categorical" : ctx.hasLinks ? "degree" : "single");
  const common = { palette: paletteOf(spec.palette), unknown: oneColor(spec.unknown, "unknown"), ...boundsOf(spec.quantileExtent) };
  const values = (): ArrayLike<unknown> => needValues(spec.values, ctx.count, strategy);
  switch (strategy) {
    case "single":
      return colorCall(NODE_COLOR.single, { ...common, default: oneColor(spec.default, "default") });
    case "degree":
      return colorCall(NODE_COLOR.degree, common);
    case "preciseDegree":
      return colorCall(NODE_COLOR.preciseDegree, common);
    case "linkDirection":
      return colorCall(NODE_COLOR.linkDirection, common);
    case "categorical":
      return kindOf(values()) === "numbers"
        ? colorCall(NODE_COLOR.buckets, { ...common, values: toNumbers(values()) })
        : colorCall(NODE_COLOR.categories, { ...common, ...categoriesOf(values()) });
    case "continuous":
      return colorCall(NODE_COLOR.continuous, { ...common, ...(kindOf(values()) === "categories" ? toRanks(values()) : { values: toNumbers(values()) }) });
    case "map": {
      const map = spec.map;
      if (map === undefined) throw new RangeError("map needs a map of colours");
      const checked = new Map(Object.entries(map).map(([key, color]) => [key, oneColor(color, `map["${key}"]`)]));
      const v = values();
      const direct = new Float32Array(ctx.count * 4).fill(Number.NaN);
      for (let i = 0; i < ctx.count; i++) {
        const c = checked.get(String(v[i]));
        if (c !== undefined && v[i] !== null && v[i] !== undefined) direct.set(c, i * 4);
      }
      // Names and their colours, for the legend; the engine reads `direct` only.
      const named = categoriesOf(v);
      const palette = new Float32Array(named.names.length * 4);
      for (const [i, name] of named.names.entries()) {
        const c = checked.get(name);
        palette.set(c ?? [Number.NaN, Number.NaN, Number.NaN, Number.NaN], i * 4);
      }
      return colorCall(NODE_COLOR.direct, { ...common, direct, ...named, palette });
    }
    default: {
      const fn = spec.fn;
      const v = fn === undefined ? values() : spec.values;
      if (v !== undefined) checkLength(v, ctx.count);
      return colorCall(NODE_COLOR.direct, { ...common, direct: colorsOf(ctx.count, (i) => (fn === undefined ? v?.[i] : fn(v?.[i], i))) });
    }
  }
}

export function planNodeSizes(spec: NodeSizeSpec, ctx: StyleContext): SizeCall {
  checkKeys(spec, NODE_SIZE_KEYS);
  const kind = kindOf(spec.values);
  const strategy =
    oneOf(spec.strategy, ["single", "auto", "degree", "preciseDegree", "direct"]) ??
    (spec.fn !== undefined ? "direct" : kind === "numbers" ? "auto" : ctx.hasLinks ? "degree" : "single");
  const [min, max] = rangeOf(spec.range);
  const bounds = boundsOf(spec.quantileExtent);
  const call = (mode: number, values: Float32Array = EMPTY): SizeCall => ({ mode, values, min, max, default: sizeDefault(spec.default), ...bounds });
  switch (strategy) {
    case "single":
      return call(SIZE.single);
    case "degree":
      return call(SIZE.degree);
    case "preciseDegree":
      return call(SIZE.preciseDegree);
    case "auto":
      return call(SIZE.auto, toNumbers(needValues(spec.values, ctx.count, "auto")));
    default: {
      const fn = spec.fn;
      const v = fn === undefined ? needValues(spec.values, ctx.count, "direct") : spec.values;
      if (v !== undefined) checkLength(v, ctx.count);
      return call(SIZE.direct, sizesOf(ctx.count, (i) => (fn === undefined ? v?.[i] : fn(v?.[i], i))));
    }
  }
}

export function planLinkColors(spec: LinkColorSpec, ctx: StyleContext): ColorCall {
  checkKeys(spec, LINK_COLOR_KEYS);
  const kind = kindOf(spec.values);
  const strategy =
    oneOf(spec.strategy, ["single", "sum", "average", "count", "categorical", "direct"]) ??
    (spec.fn !== undefined ? "direct" : kind === "numbers" ? "sum" : kind === "categories" ? "categorical" : ctx.hasLinks ? "count" : "single");
  const common = { palette: paletteOf(spec.palette), unknown: oneColor(spec.unknown, "unknown") };
  switch (strategy) {
    case "single":
      return colorCall(LINK_COLOR.single, { ...common, default: oneColor(spec.default, "default") });
    case "count":
      return colorCall(LINK_COLOR.count, common);
    case "sum":
    case "average":
      return colorCall(LINK_COLOR[strategy], { ...common, values: toNumbers(needValues(spec.values, ctx.count, strategy)) });
    case "categorical": {
      const v = needValues(spec.values, ctx.count, strategy);
      return kindOf(v) === "numbers"
        ? colorCall(LINK_COLOR.buckets, { ...common, values: toNumbers(v) })
        : colorCall(LINK_COLOR.categories, { ...common, ...categoriesOf(v) });
    }
    default: {
      const fn = spec.fn;
      const v = fn === undefined ? needValues(spec.values, ctx.count, "direct") : spec.values;
      if (v !== undefined) checkLength(v, ctx.count);
      return colorCall(LINK_COLOR.direct, { ...common, direct: colorsOf(ctx.count, (i) => (fn === undefined ? v?.[i] : fn(v?.[i], i))) });
    }
  }
}

export function planLinkWidths(spec: LinkWidthSpec, ctx: StyleContext): SizeCall {
  checkKeys(spec, SIZE_KEYS);
  const kind = kindOf(spec.values);
  const strategy =
    oneOf(spec.strategy, ["single", "sum", "average", "count", "direct"]) ??
    (spec.fn !== undefined ? "direct" : kind === "numbers" ? "sum" : ctx.hasLinks ? "count" : "single");
  const [min, max] = rangeOf(spec.range);
  const call = (mode: number, values: Float32Array = EMPTY): SizeCall => ({ mode, values, min, max, default: sizeDefault(spec.default) });
  switch (strategy) {
    case "single":
      return call(LINK_WIDTH.single);
    case "count":
      return call(LINK_WIDTH.count);
    case "sum":
    case "average":
      return call(LINK_WIDTH[strategy], toNumbers(needValues(spec.values, ctx.count, strategy)));
    default: {
      const fn = spec.fn;
      const v = fn === undefined ? needValues(spec.values, ctx.count, "direct") : spec.values;
      if (v !== undefined) checkLength(v, ctx.count);
      return call(LINK_WIDTH.direct, sizesOf(ctx.count, (i) => (fn === undefined ? v?.[i] : fn(v?.[i], i))));
    }
  }
}

const STROKES: ReadonlyMap<unknown, number> = new Map<unknown, number>([
  ["solid", 0], [0, 0], ["0", 0],
  ["dashed", 1], [1, 1], ["1", 1],
  ["dotted", 2], [2, 2], ["2", 2],
]);

/** One code per link from values, a function or the default (values that fit nothing use the default). */
function perLink(
  spec: { values?: ArrayLike<unknown>; fn?: (value: unknown, index: number) => unknown; default?: unknown },
  count: number,
  code: (v: unknown) => number | undefined,
  fallback: number,
): Uint8Array {
  checkKeys(spec, ["values", "fn", "default"]);
  const given = spec.default === undefined ? fallback : code(spec.default);
  if (given === undefined) throw new RangeError(`default is not valid: ${String(spec.default)}`);
  if (spec.values !== undefined) checkLength(spec.values, count);
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const value = spec.fn === undefined ? spec.values?.[i] : spec.fn(spec.values?.[i], i);
    out[i] = code(value) ?? given;
  }
  return out;
}

export function planLinkStyles(spec: LinkStyleSpec, ctx: StyleContext): Uint8Array {
  return perLink(spec, ctx.count, (v) => STROKES.get(v), 0);
}

export function planLinkArrows(spec: LinkArrowSpec, ctx: StyleContext): Uint8Array {
  return perLink(spec, ctx.count, (v) => (v === true || v === 1 ? 1 : v === false || v === 0 ? 0 : undefined), 0);
}
