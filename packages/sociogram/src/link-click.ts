import type { SelectLinkOnClick } from "./pointer.js";

/** The mode code understood by the wasm engine. Throws `RangeError` for an unknown value. */
export function linkClickCode(mode: SelectLinkOnClick): number {
  if (mode === true) return 0;
  if (mode === "single") return 1;
  if (mode === false) return 2;
  throw new RangeError(`unknown selectLinkOnClick "${String(mode)}"`);
}
