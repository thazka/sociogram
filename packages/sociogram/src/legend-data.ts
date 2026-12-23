// What a legend shows, built from the scale the engine reports. Pure functions:
// no engine and no DOM.

/** Which style a legend describes. */
export type LegendChannel = "nodeColor" | "nodeSize" | "linkColor" | "linkWidth";

export interface LegendCategory {
  /** The value as a string; for numeric buckets the bucket number. */
  key: string;
  label: string;
  color: string;
  /** Nodes (or links) of this category. */
  count: number;
}

export type LegendData =
  /** Nothing to show: no style, a single colour or size, or colours given directly. */
  | { type: "none" }
  | { type: "categories"; categories: LegendCategory[]; unknown: { color: string; count: number } }
  /** A gradient over `colors` from `min` to `max`. The labels are set when the values are strings. */
  | { type: "range"; min: number; max: number; colors: string[]; minLabel?: string; maxLabel?: string }
  /** Sizes from `sizes[0]` px at `min` to `sizes[1]` px at `max`; `mid` is drawn half way. */
  | { type: "size"; min: number; mid: number; max: number; sizes: [number, number] };

/** What picks the items of a legend: one category, or one end of its scale. */
export type LegendPick = { category: string } | { end: "min" | "max" };

export type ScaleKind = "categories" | "map" | "buckets" | "direction" | "range" | "size";

/** The scale of one style as the engine reports it. */
export interface Scale {
  kind: ScaleKind;
  /** Start, middle and end. */
  domain: [number, number, number];
  /** RGBA per colour, or the size range in pixels. */
  outputs: Float32Array;
  /** One value or category index per item, `NaN` without one. */
  items: Float32Array;
  /** Category names, or the sorted strings behind ranks. */
  names?: readonly string[] | undefined;
  /** RGBA of items without a category. */
  unknown: Float32Array;
}

const UNKNOWN = [0.5, 0.53, 0.58, 1];
const DIRECTIONS = ["source", "both", "target"];

export function cssColor(rgba: ArrayLike<number>, at = 0): string {
  const byte = (k: number): number => Math.round((rgba[at + k] as number) * 255);
  return `rgba(${byte(0)}, ${byte(1)}, ${byte(2)}, ${Number((rgba[at + 3] as number).toFixed(3))})`;
}

/** Three significant digits; large numbers keep all their whole digits. */
export function formatValue(value: number): string {
  return String(Math.abs(value) >= 100 ? Math.round(value) : Number(value.toPrecision(3)));
}

/** Read the engine's flat array; `undefined` when it has nothing. */
export function parseScale(flat: Float32Array): Pick<Scale, "domain" | "outputs" | "items"> | undefined {
  if (flat.length === 0) return undefined;
  const outputs = flat[3] as number;
  return {
    domain: [flat[0] as number, flat[1] as number, flat[2] as number],
    outputs: flat.slice(4, 4 + outputs),
    items: flat.slice(4 + outputs),
  };
}

function categoriesOf(scale: Scale): LegendData {
  const colours = scale.outputs.length / 4;
  const [lo, , hi] = scale.domain;
  const names = scale.kind === "direction" ? DIRECTIONS : scale.names;
  const total = scale.kind === "buckets" ? colours : (names?.length ?? 0);
  const counts = new Array<number>(total).fill(0);
  let missing = 0;
  for (const item of scale.items) {
    if (item >= 0 && item < total) counts[item] = (counts[item] as number) + 1;
    else missing++;
  }
  const categories: LegendCategory[] = [];
  for (let i = 0; i < total; i++) {
    // A name of a `map` may have no colour there; its items are unknown ones.
    const at = (i % colours) * 4;
    const count = counts[i] as number;
    if (Number.isNaN(scale.outputs[at] as number)) {
      missing += count;
      continue;
    }
    // An empty bucket is part of the scale; a category nothing has is not.
    if (count === 0 && scale.kind !== "buckets") continue;
    const width = (hi - lo) / total;
    const label = scale.kind === "buckets" ? `${formatValue(lo + i * width)} – ${formatValue(lo + (i + 1) * width)}` : (names?.[i] as string);
    categories.push({ key: scale.kind === "buckets" ? String(i) : label, label, color: cssColor(scale.outputs, at), count });
  }
  return { type: "categories", categories, unknown: { color: cssColor(scale.unknown.length === 4 ? scale.unknown : UNKNOWN), count: missing } };
}

export function legendData(scale: Scale | undefined): LegendData {
  if (scale === undefined) return { type: "none" };
  const [min, mid, max] = scale.domain;
  if (scale.kind === "size") {
    return { type: "size", min, mid, max, sizes: [scale.outputs[0] as number, scale.outputs[1] as number] };
  }
  if (scale.kind !== "range") return categoriesOf(scale);
  const colors = Array.from({ length: scale.outputs.length / 4 }, (_, i) => cssColor(scale.outputs, i * 4));
  const data: LegendData = { type: "range", min, max, colors };
  const names = scale.names;
  if (names !== undefined) {
    data.minLabel = names[Math.round(min)] as string;
    data.maxLabel = names[Math.round(max)] as string;
  }
  return data;
}

/** The items (node or link indices) a pick stands for. */
export function pickedItems(scale: Scale | undefined, pick: LegendPick): number[] {
  if (scale === undefined) return [];
  let matches: (value: number) => boolean;
  if ("end" in pick) {
    if (pick.end !== "min" && pick.end !== "max") throw new RangeError(`unknown end "${String(pick.end)}"`);
    if (scale.kind !== "range" && scale.kind !== "size") return [];
    // With outliers cut off, everything beyond an end is drawn as the end.
    const [min, , max] = scale.domain;
    matches = pick.end === "min" ? (v) => v <= min : (v) => v >= max;
  } else {
    if (scale.kind === "range" || scale.kind === "size") return [];
    const names = scale.kind === "direction" ? DIRECTIONS : scale.names;
    const index = scale.kind === "buckets" ? Number(pick.category) : (names?.indexOf(pick.category) ?? -1);
    matches = (v) => v === index;
  }
  const out: number[] = [];
  for (let i = 0; i < scale.items.length; i++) {
    if (matches(scale.items[i] as number)) out.push(i);
  }
  return out;
}
