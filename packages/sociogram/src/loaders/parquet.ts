// `sociogram/loaders/parquet`: a graph from Parquet files. Needs `hyparquet`.

import { loadColumnar, type LoadColumnarInput } from "./columnar.js";
import type { ParquetCompressors } from "./parquet-read.js";
import type { WorkerChoice } from "./remote.js";
import type { LoadedGraph } from "./types.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";
export type { Decompress } from "./columnar-read.js";

export interface LoadParquetInput extends LoadColumnarInput {
  /**
   * How to unpack, in the page, files that are not packed with Snappy, by the
   * name of the codec: `compressors` of the package `hyparquet-compressors` has
   * them all. Functions cannot be sent to a worker, so with this alone the files
   * are read in the page. To read them in a worker, pass `worker` and call
   * `useCompressors` in its script.
   */
  compressors?: ParquetCompressors;
  /**
   * The files are read in a web worker, so the page stays responsive. `false`
   * reads them in the page. A function makes the worker, for other codecs or
   * for a bundler that does not find the package's own (Angular): it is called
   * for each load, and the worker is ended afterwards. Its script imports
   * `sociogram/loaders/parquet-worker`.
   */
  worker?: WorkerChoice;
}

/**
 * Read a graph from Parquet files. Rows that cannot be used are left out and
 * counted in `report`. Rejects with a `RangeError` for bad input,
 * and with an `Error` when an address cannot be read.
 */
export function loadParquetGraph(input: LoadParquetInput): Promise<LoadedGraph> {
  return loadColumnar(input, {
    loader: "loadParquetGraph",
    files: "Parquet files",
    // Bundlers look for exactly this expression to find the worker's script.
    start: () => new Worker(new URL("./parquet-worker.js", import.meta.url), { type: "module" }),
    // Only fetched where it is needed: the worker has a copy of its own.
    inPage: async (job, pause) => (await import("./parquet-read.js")).readParquetJob(job, pause, input.compressors),
  });
}
