// `sociogram/loaders/arrow`: a graph from Arrow (Feather) files and streams.
// Needs `@uwdata/flechette`.

import type { ArrowCompressors } from "./arrow-read.js";
import { loadColumnar, type LoadColumnarInput } from "./columnar.js";
import type { WorkerChoice } from "./remote.js";
import type { LoadedGraph } from "./types.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";
export type { Decompress } from "./columnar-read.js";

export interface LoadArrowInput extends LoadColumnarInput {
  /**
   * How to unpack, in the page, files packed with ZSTD: `compressors` of the
   * package `hyparquet-compressors` can. LZ4, usual for Feather files, needs
   * nothing. Functions cannot be sent to a worker, so with this alone the files
   * are read in the page. To read them in a worker, pass `worker` and call
   * `useCompressors` in its script.
   */
  compressors?: ArrowCompressors;
  /**
   * The files are read in a web worker, so the page stays responsive. `false`
   * reads them in the page. A function makes the worker, for ZSTD or for a
   * bundler that does not find the package's own (Angular): it is called for
   * each load, and the worker is ended afterwards. Its script imports
   * `sociogram/loaders/arrow-worker`.
   */
  worker?: WorkerChoice;
}

/**
 * Read a graph from Arrow files (IPC file or stream, Feather version 2). Rows
 * that cannot be used are left out and counted in `report`. Rejects with a
 * `RangeError` for bad input, and with an `Error` when an address cannot be read.
 */
export function loadArrowGraph(input: LoadArrowInput): Promise<LoadedGraph> {
  return loadColumnar(input, {
    loader: "loadArrowGraph",
    files: "Arrow files",
    // Bundlers look for exactly this expression to find the worker's script.
    start: () => new Worker(new URL("./arrow-worker.js", import.meta.url), { type: "module" }),
    // Only fetched where it is needed: the worker has a copy of its own.
    inPage: async (job, pause) => (await import("./arrow-read.js")).readArrowJob(job, pause, input.compressors),
  });
}
