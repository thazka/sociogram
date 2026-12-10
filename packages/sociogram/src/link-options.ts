// The look shared by all links, how they react to the pointer, and the flat
// form for the engine. Bad values throw `RangeError` and change nothing.

import { parseColor } from "./color.js";
import type { Color } from "./color.js";

export interface LinkLookOptions {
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

export type ResolvedLinkLook = Required<LinkLookOptions>;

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

export function linkOptionsFromArray(values: ArrayLike<number>): ResolvedLinkLook {
  const out: Record<string, number | boolean | "auto"> = {};
  for (const [i, key] of ORDER.entries()) {
    const v = values[i] as number;
    if (FLAGS.has(key)) out[key] = v !== 0;
    // Numbers come back from 32 bit floats: drop the noise.
    else out[key] = key === "curveSegments" && v === 0 ? "auto" : Number(v.toPrecision(7));
  }
  return out as unknown as ResolvedLinkLook;
}

export function linkOptionsToArray(options: ResolvedLinkLook): Float32Array {
  return Float32Array.from(ORDER, (key) => {
    const v = options[key];
    return v === "auto" ? 0 : Number(v);
  });
}

/** `patch` laid over `base`. */
export function mergeLinkOptions(base: ResolvedLinkLook, patch: LinkLookOptions): ResolvedLinkLook {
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
  return out as unknown as ResolvedLinkLook;
}

export interface LinkHoverOptions {
  /** Find the link under the pointer: hover highlight, `linkHover` events. Default `true`. */
  hover?: boolean;
  /** Colour of a hovered link; `null` keeps its own. Default `null`. */
  hoverColor?: Color | null;
  /** Pixels added to the width of a hovered link, 0 to 100. Default `5`. */
  hoverWidthIncrease?: number;
  /** Pixels added to the width of the focused link (`setFocusedLink`), 0 to 100. Default `5`. */
  focusWidthIncrease?: number;
  /** CSS cursor over a hovered link. Default `"auto"` (no change). */
  hoverCursor?: string;
}

export type ResolvedLinkHover = Required<LinkHoverOptions>;

/** Everything `setLinkOptions` takes: the look of links and how they react to the pointer. */
export type LinkOptions = LinkLookOptions & LinkHoverOptions;
export type ResolvedLinkOptions = ResolvedLinkLook & ResolvedLinkHover;

export const DEFAULT_LINK_HOVER: ResolvedLinkHover = {
  hover: true,
  hoverColor: null,
  hoverWidthIncrease: 5,
  focusWidthIncrease: 5,
  hoverCursor: "auto",
};

const HOVER_KEYS = Object.keys(DEFAULT_LINK_HOVER);

/** The part of `options` about hovering, and the rest (the look). */
export function splitLinkOptions(options: LinkOptions): { look: LinkLookOptions; hover: LinkHoverOptions } {
  if (typeof options !== "object" || options === null) throw new RangeError("link options must be an object");
  const look: Record<string, unknown> = {};
  const hover: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) (HOVER_KEYS.includes(key) ? hover : look)[key] = value;
  return { look: look as LinkLookOptions, hover: hover as LinkHoverOptions };
}

/** `patch` laid over `base`. */
export function mergeLinkHover(base: ResolvedLinkHover, patch: LinkHoverOptions): ResolvedLinkHover {
  const out: ResolvedLinkHover = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    switch (key) {
      case "hover":
        if (typeof value !== "boolean") throw new RangeError("hover must be true or false");
        out.hover = value;
        break;
      case "hoverColor":
        if (value !== null && parseColor(value) === undefined) throw new RangeError(`hoverColor is not a colour: ${String(value)}`);
        out.hoverColor = value as Color | null;
        break;
      case "hoverWidthIncrease":
      case "focusWidthIncrease":
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
          throw new RangeError(`${key} must be a number from 0 to 100`);
        }
        out[key] = value;
        break;
      case "hoverCursor":
        if (typeof value !== "string" || value.length > 64) throw new RangeError("hoverCursor must be a CSS cursor name");
        out.hoverCursor = value;
        break;
    }
  }
  return out;
}

/** `[r, g, b, a, hover width, focus width]` for the engine; the colour is `NaN` for none. */
export function linkHoverToArray(h: ResolvedLinkHover): Float32Array {
  const c = h.hoverColor === null ? undefined : parseColor(h.hoverColor);
  return Float32Array.from([...(c ?? [Number.NaN, Number.NaN, Number.NaN, Number.NaN]), h.hoverWidthIncrease, h.focusWidthIncrease]);
}
