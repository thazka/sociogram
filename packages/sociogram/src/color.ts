// Turning what a host calls a colour into RGBA numbers (0 to 1). Hex, `rgb()`,
// `hsl()` and arrays are parsed here; colour names go through a 2D canvas, so
// they need a browser (elsewhere a name is not a colour).

/** A colour as the host may give it: a CSS colour string, or `[r, g, b]` / `[r, g, b, a]` from 0 to 1. */
export type Color = string | readonly [number, number, number] | readonly [number, number, number, number];

export type Rgba = [number, number, number, number];

/** How a colour name (anything the parser does not know) becomes a CSS colour the parser does know. */
export type NameResolver = (name: string) => string | undefined;

const unit = (v: number): number | undefined => (Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined);

function hex(text: string): Rgba | undefined {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  const digits = m?.[1];
  if (digits === undefined) return undefined;
  const full = digits.length <= 4 ? [...digits].map((c) => c + c).join("") : digits;
  const n = (i: number): number => parseInt(full.slice(i, i + 2), 16) / 255;
  return [n(0), n(2), n(4), full.length === 8 ? n(6) : 1];
}

/** A number, or a percentage of `whole`. */
function part(text: string, whole: number): number | undefined {
  const percent = text.endsWith("%");
  const v = Number(percent ? text.slice(0, -1) : text);
  if (text === "" || !Number.isFinite(v)) return undefined;
  return percent ? (v / 100) * whole : v;
}

function alphaOf(text: string | undefined): number | undefined {
  return text === undefined ? 1 : unit(part(text, 1) ?? Number.NaN);
}

function functional(text: string): Rgba | undefined {
  const m = /^(rgba?|hsla?)\(\s*([^)]*)\)$/.exec(text);
  const kind = m?.[1];
  const args = m?.[2]?.split(/[\s,/]+/).filter((s) => s !== "");
  if (kind === undefined || args === undefined || args.length < 3 || args.length > 4) return undefined;
  const alpha = alphaOf(args[3]);
  if (alpha === undefined) return undefined;
  if (kind.startsWith("rgb")) {
    const c = args.slice(0, 3).map((a) => part(a, 255));
    if (c.some((v) => v === undefined || v < 0 || v > 255)) return undefined;
    return [(c[0] as number) / 255, (c[1] as number) / 255, (c[2] as number) / 255, alpha];
  }
  const h = Number((args[0] as string).replace(/deg$/, ""));
  const s = part(args[1] as string, 1);
  const l = part(args[2] as string, 1);
  if (!Number.isFinite(h) || s === undefined || l === undefined || s < 0 || s > 1 || l < 0 || l > 1) return undefined;
  const k = (n: number): number => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4), alpha];
}

/** Colour names through a 2D canvas, which knows every CSS name. */
export const canvasNameResolver: NameResolver = (name) => {
  if (typeof document === "undefined") return undefined;
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx === null) return undefined;
  // An assignment the canvas does not understand leaves the old value: try two different ones.
  ctx.fillStyle = "#000000";
  ctx.fillStyle = name;
  const a = ctx.fillStyle;
  ctx.fillStyle = "#ffffff";
  ctx.fillStyle = name;
  return a === ctx.fillStyle ? a : undefined;
};

/** Colours already read, because a callback returns the same few strings for many nodes. */
const known = new Map<string, Rgba | null>();
const KNOWN_MAX = 5000;

function parseText(value: string, resolve: NameResolver): Rgba | undefined {
  const text = value.trim().toLowerCase();
  if (text === "transparent") return [0, 0, 0, 0];
  const direct = hex(text) ?? functional(text);
  if (direct !== undefined || text === "" || text.startsWith("#") || text.includes("(")) return direct;
  const css = resolve(text);
  return css === undefined ? undefined : (hex(css.toLowerCase()) ?? functional(css.toLowerCase()));
}

/** The colour as RGBA from 0 to 1, or `undefined` when it is not a colour. Do not change the result. */
export function parseColor(value: unknown, resolve: NameResolver = canvasNameResolver): Rgba | undefined {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const v = Array.from(value as ArrayLike<number>);
    if (v.length !== 3 && v.length !== 4) return undefined;
    const c = v.map((x) => (typeof x === "number" ? unit(x) : undefined));
    return c.some((x) => x === undefined) ? undefined : [c[0] as number, c[1] as number, c[2] as number, c[3] ?? 1];
  }
  if (typeof value !== "string") return undefined;
  const cached = resolve === canvasNameResolver;
  if (cached) {
    const hit = known.get(value);
    if (hit !== undefined) return hit ?? undefined;
  }
  const parsed = parseText(value, resolve);
  if (cached) {
    if (known.size >= KNOWN_MAX) known.clear();
    known.set(value, parsed ?? null);
  }
  return parsed;
}
