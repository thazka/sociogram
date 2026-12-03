// The look shared by all links, and its flat form for the engine. Bad values
// throw `RangeError` and change nothing.

export interface LinkOptions {
  /** Draw links as curves; a link back the other way bends to the other side. Default `false`. */
  curved?: boolean;
  /** Segments per curve, 2 to 64. `"auto"` (default) uses 19 on small graphs and fewer on large ones. */
  curveSegments?: number | "auto";
  /** Weight of the control point of the curve, 0 to 100. Default `0.8`. */
  curveWeight?: number;
  /** Distance of the control point from the middle of a link, in link lengths, -10 to 10. Default `0.5`. */
  curveDistance?: number;
  /** Size of arrows, 0 to 100. Default `1`. */
  arrowScale?: number;
  /** Opacity of all links, multiplied with each link's own, 0 to 1. Default `1`. */
  opacity?: number;
  /** Factor on all link widths, 0 to 100. Default `1`. */
  widthScale?: number;
  /** Widths follow the square root of the zoom, like node sizes, and dashes are measured in world units. Default `false`. */
  scaleWithZoom?: boolean;
  /** Length of a dash in pixels, 0.1 to 10000. Default `8`. */
  dashLength?: number;
  /** Gap between dashes or dots in pixels, 0 to 10000. Default `4`. */
  dashGap?: number;
  /** Colour each link from its source node's colour to its target's. Default `false`. */
  gradient?: boolean;
}

export type ResolvedLinkOptions = Required<LinkOptions>;

const LIMITS = {
  curveWeight: [0, 100],
  curveDistance: [-10, 10],
  arrowScale: [0, 100],
  opacity: [0, 1],
  widthScale: [0, 100],
  dashLength: [0.1, 10_000],
  dashGap: [0, 10_000],
} as const;

/** The order the engine uses. */
const ORDER = [
  "curved",
  "curveSegments",
  "curveWeight",
  "curveDistance",
  "arrowScale",
  "opacity",
  "widthScale",
  "scaleWithZoom",
  "dashLength",
  "dashGap",
  "gradient",
] as const;

const FLAGS = new Set<string>(["curved", "scaleWithZoom", "gradient"]);

export function linkOptionsFromArray(values: ArrayLike<number>): ResolvedLinkOptions {
  const out: Record<string, number | boolean | "auto"> = {};
  for (const [i, key] of ORDER.entries()) {
    const v = values[i] as number;
    if (FLAGS.has(key)) out[key] = v !== 0;
    // Numbers come back from 32 bit floats: drop the noise.
    else out[key] = key === "curveSegments" && v === 0 ? "auto" : Number(v.toPrecision(7));
  }
  return out as unknown as ResolvedLinkOptions;
}

export function linkOptionsToArray(options: ResolvedLinkOptions): Float32Array {
  return Float32Array.from(ORDER, (key) => {
    const v = options[key];
    return v === "auto" ? 0 : Number(v);
  });
}

/** `patch` laid over `base`. */
export function mergeLinkOptions(base: ResolvedLinkOptions, patch: LinkOptions): ResolvedLinkOptions {
  if (typeof patch !== "object" || patch === null) throw new RangeError("link options must be an object");
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (!(ORDER as readonly string[]).includes(key)) throw new RangeError(`unknown link option "${key}"`);
    if (FLAGS.has(key)) {
      if (typeof value !== "boolean") throw new RangeError(`${key} must be true or false`);
    } else if (key === "curveSegments") {
      if (value !== "auto" && (!Number.isInteger(value) || (value as number) < 2 || (value as number) > 64)) {
        throw new RangeError('curveSegments must be "auto" or a whole number from 2 to 64');
      }
    } else {
      const [min, max] = LIMITS[key as keyof typeof LIMITS];
      if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
        throw new RangeError(`${key} must be a number from ${min} to ${max}`);
      }
    }
    out[key] = value;
  }
  return out as unknown as ResolvedLinkOptions;
}
