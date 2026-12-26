// The worker's side: what the script of every reading worker does.

import { sendGraph, type WorkerAnswer } from "./graph-messages.js";
import type { Pause } from "./options.js";
import type { LoadedGraph } from "./types.js";

interface Scope<Job> {
  onmessage: ((event: MessageEvent<Job>) => void) | null;
  postMessage(answer: WorkerAnswer, move?: ArrayBuffer[]): void;
}

/** Do the job that the page sends, once, and answer with the graph. */
export function serve<Job>(read: (job: Job, pause: Pause) => Promise<LoadedGraph>): void {
  const scope = self as unknown as Scope<Job>;
  scope.onmessage = async ({ data: job }) => {
    try {
      // Nobody waits for a turn here: the page stops the load by ending the worker.
      sendGraph(await read(job, async () => {}), (answer, move) => scope.postMessage(answer, move));
    } catch (error) {
      const { message, cause } = error instanceof Error ? error : new Error(String(error));
      scope.postMessage({ kind: "error", message, range: error instanceof RangeError, cause: cause === undefined ? undefined : String(cause) });
    }
  };
  // After the rest of the script: if that fails, this worker never was ready, and the page takes over.
  setTimeout(() => scope.postMessage({ kind: "ready" }));
}
