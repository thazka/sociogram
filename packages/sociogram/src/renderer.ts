// Which engine a view runs on: the GPU through WebGPU, or the CPU with a 2D
// canvas, for browsers and computers without WebGPU.

import { CpuLimitError, WebGpuUnsupportedError } from "./errors.js";

/** What a view runs on. */
export type Renderer = "webgpu" | "cpu";

/** The largest graph a view without WebGPU takes. */
export interface CpuLimit {
  nodes?: number;
  links?: number;
}

export interface GraphSize {
  nodes: number;
  links: number;
}

/** Up to here a graph moves smoothly without a GPU. */
export const DEFAULT_CPU_LIMIT: GraphSize = { nodes: 3_000, links: 9_000 };
/** The engine counts in 32 bits. */
const MAX_COUNT = 0xffff_ffff;
/** The page was told that it runs without WebGPU. */
let told = false;

/** The limit to use, `undefined` for none. Throws `RangeError` for a bad one. */
export function resolveCpuLimit(limit: CpuLimit | false | undefined): GraphSize | undefined {
  if (limit === false) return undefined;
  if (limit === undefined) return DEFAULT_CPU_LIMIT;
  if (typeof limit !== "object" || limit === null) throw new RangeError("cpuLimit must be an object or false");
  for (const key of Object.keys(limit)) {
    if (key !== "nodes" && key !== "links") throw new RangeError(`unknown cpuLimit field "${key}"`);
  }
  const size = { nodes: limit.nodes ?? DEFAULT_CPU_LIMIT.nodes, links: limit.links ?? DEFAULT_CPU_LIMIT.links };
  for (const [name, value] of Object.entries(size)) {
    if (!Number.isInteger(value) || value < 0 || value > MAX_COUNT) {
      throw new RangeError(`cpuLimit.${name} must be a whole number of at least 0`);
    }
  }
  return size;
}

/**
 * Pick the engine. Asked before the canvas is touched: a canvas that was given
 * to WebGPU once cannot be drawn on in any other way.
 */
export async function chooseRenderer(wanted: Renderer | "auto" = "auto"): Promise<Renderer> {
  if (wanted !== "auto" && wanted !== "webgpu" && wanted !== "cpu") {
    throw new RangeError(`unknown renderer "${String(wanted)}"`);
  }
  if (wanted === "cpu") return "cpu";
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (wanted === "webgpu") {
    if (gpu === undefined) throw new WebGpuUnsupportedError("WebGPU is not available in this browser");
    return "webgpu"; // a missing adapter is reported when the engine asks for it
  }
  const adapter = await gpu?.requestAdapter().catch(() => null);
  if (adapter !== null && adapter !== undefined) return "webgpu";
  if (!told) {
    told = true;
    console.info("sociogram: no WebGPU here, so graphs are drawn on the CPU and their size is limited (see `cpuLimit`).");
  }
  return "cpu";
}

/** Run a call that hands data to the engine; tells a graph over the limit from bad data. */
export function withinCpuLimit<T>(limit: GraphSize | undefined, call: () => T): T {
  try {
    return call();
  } catch (e) {
    if (limit === undefined || !(e instanceof Error) || e.name !== "TooLarge") throw e;
    const { nodes, links } = e as Error & GraphSize;
    throw new CpuLimitError({ nodes, links }, limit);
  }
}
