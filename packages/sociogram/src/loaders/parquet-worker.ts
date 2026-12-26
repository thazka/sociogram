// `sociogram/loaders/parquet-worker`: the script of the worker that reads Parquet
// files. `loadParquetGraph` starts it and talks to it.

import { readParquetJob, type ParquetCompressors } from "./parquet-read.js";
import { serve } from "./worker-scope.js";

let compressors: ParquetCompressors | undefined;

/**
 * For a worker script of your own: how to unpack files packed in other ways, as
 * `compressors` of the package `hyparquet-compressors` does. Call it at the top
 * of the script, before anything it waits for.
 */
export function useCompressors(given: ParquetCompressors): void {
  compressors = given;
}

serve((job: Parameters<typeof readParquetJob>[0], pause) => readParquetJob(job, pause, compressors));
