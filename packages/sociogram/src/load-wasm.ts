// Loading the engine, once for all views of a page.

import { WasmLoadError } from "./errors.js";
import init from "./wasm/sociogram_web.js";

let wasmReady: Promise<unknown> | undefined;

export function loadWasm(url: string | URL | undefined): Promise<unknown> {
  // One shared initialisation; a failed load can be retried.
  wasmReady ??= init(url === undefined ? undefined : { module_or_path: url }).catch(
    (e: unknown) => {
      wasmReady = undefined;
      throw new WasmLoadError(e);
    },
  );
  return wasmReady;
}
