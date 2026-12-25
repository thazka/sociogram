import { turn } from "../turn.js";

export const DEFAULT_MAX_ROWS = 2_000_000;

/** A slice of work between two turns of the page, in milliseconds. */
const SLICE_MS = 8;

export function knownKeys(value: unknown, keys: readonly string[], what: string): void {
  if (typeof value !== "object" || value === null) throw new RangeError(`${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new RangeError(`unknown ${what} field "${key}"`);
  }
}

export function limit(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (value !== Number.POSITIVE_INFINITY && !(Number.isInteger(value) && value > 0)) {
    throw new RangeError(`${name} must be a whole number above 0`);
  }
  return value;
}

export function checkSize(file: unknown, maxBytes: number, what: string): asserts file is Blob {
  if (!(file instanceof Blob)) throw new RangeError(`${what} must be a File or Blob, or an address`);
  if (file.size > maxBytes) throw new RangeError(`${what} is ${file.size} bytes, more than the ${maxBytes} allowed (maxBytes)`);
}

export type Pause = (i?: number) => Promise<void>;

/** Call often in long loops: it gives the page a turn now and then, and throws once aborted. */
export function pacer(signal: AbortSignal | undefined): Pause {
  let start = performance.now();
  return async (i = 0) => {
    signal?.throwIfAborted();
    if (i % 512 !== 0 || performance.now() - start < SLICE_MS) return;
    await turn();
    signal?.throwIfAborted();
    start = performance.now();
  };
}
