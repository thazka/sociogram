// `sociogram/loaders/arrow-worker`: the script of the worker that reads Arrow
// files. `loadArrowGraph` starts it and talks to it.

import { readArrowJob, type ArrowCompressors } from "./arrow-read.js";
import { serve } from "./worker-scope.js";

let compressors: ArrowCompressors | undefined;

/**
 * For a worker script of your own: how to unpack files packed in other ways, as
 * `compressors` of the package `hyparquet-compressors` does. Call it at the top
 * of the script, before anything it waits for.
 */
export function useCompressors(given: ArrowCompressors): void {
  compressors = given;
}

serve((job: Parameters<typeof readArrowJob>[0], pause) => readArrowJob(job, pause, compressors));
