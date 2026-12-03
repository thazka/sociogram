// What shape every node has, from names, numbers or any text.

/** In the order of their numbers. 0 to 8 are the documented shapes; the rest are ours. */
export const SHAPE_NAMES = [
  "circle",
  "square",
  "triangle",
  "diamond",
  "pentagon",
  "hexagon",
  "star",
  "cross",
  "none",
  "person",
  "organization",
  "media",
] as const;

export type NodeShapeName = (typeof SHAPE_NAMES)[number] | "account";
export type NodeShape = NodeShapeName | number;

export interface NodeShapeSpec {
  /** One entry per node: a shape name or number, or any text (see the README). */
  values?: ArrayLike<unknown>;
  /** Shape from a value. Return nothing for the default. */
  fn?: (value: unknown, index: number) => NodeShape | null | undefined;
  /** For nodes without a valid shape. Default `"circle"`. */
  default?: NodeShape;
}

const BY_NAME = new Map<string, number>([...SHAPE_NAMES.map((name, i) => [name, i] as [string, number]), ["account", 0]]);

/** Shapes that other texts are handed in turn: the documented ones that draw something. */
const ORDINAL = 8;

function known(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 && value < SHAPE_NAMES.length ? value : undefined;
  return typeof value === "string" ? BY_NAME.get(value.trim().toLowerCase()) : undefined;
}

/** One shape code per node. Throws `RangeError` for bad options. */
export function planNodeShapes(spec: NodeShapeSpec, count: number): Uint8Array {
  if (typeof spec !== "object" || spec === null) throw new RangeError("expected an object with values, fn or default");
  for (const key of Object.keys(spec)) {
    if (!["values", "fn", "default"].includes(key)) throw new RangeError(`unknown option "${key}"`);
  }
  const fallback = spec.default === undefined ? 0 : known(spec.default);
  if (fallback === undefined) throw new RangeError(`default is not a shape: ${String(spec.default)}`);
  if (spec.values !== undefined && spec.values.length !== count) {
    throw new RangeError(`values must have one entry per node (${count} expected, got ${spec.values.length})`);
  }
  const others = new Map<string, number>();
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const value = spec.fn === undefined ? spec.values?.[i] : spec.fn(spec.values?.[i], i);
    let code = known(value);
    if (code === undefined && typeof value === "string" && value.trim() !== "") {
      code = others.get(value);
      if (code === undefined) others.set(value, (code = others.size % ORDINAL));
    }
    out[i] = code ?? fallback;
  }
  return out;
}
