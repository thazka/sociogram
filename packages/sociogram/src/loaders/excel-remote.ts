// The page's side of the Excel worker.

import { graphReceiver, type ExcelAnswer } from "./excel-messages.js";
import type { ExcelJob } from "./excel-read.js";
import type { LoadedGraph } from "./types.js";

/** Longer than a script takes to arrive; after that the page does the work itself. */
export const READY_MS = 10_000;

// Bundlers look for exactly this expression to find the worker's script.
const ownWorker = (): Worker => new Worker(new URL("./excel-worker.js", import.meta.url), { type: "module" });

/** The worker could not be started, so nothing has been read yet. */
export class WorkerUnavailable extends Error {}

/**
 * Have a worker do the job. Rejects with `WorkerUnavailable`, and `job` still
 * whole, if there is no worker to be had; otherwise as the job itself would.
 */
export function readInWorker(job: ExcelJob, make: (() => Worker) | undefined, signal: AbortSignal | undefined): Promise<LoadedGraph> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = (make ?? ownWorker)();
    } catch (cause) {
      reject(new WorkerUnavailable(String(cause)));
      return;
    }
    if (typeof worker?.postMessage !== "function") {
      reject(new RangeError("the function given as worker must return a Worker"));
      return;
    }
    const receive = graphReceiver();
    let ready = false;
    const end = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      worker.terminate();
    };
    const fail = (error: unknown): void => {
      end();
      reject(error);
    };
    const stop = (): void => fail(signal?.reason);
    const timer = setTimeout(() => fail(new WorkerUnavailable("it did not answer")), READY_MS);
    signal?.addEventListener("abort", stop);
    worker.onerror = (event) => {
      event.preventDefault();
      const why = event.message || "its script did not load";
      // Once at work it is not tried again on the page: what ends a worker, such as too little memory, would end the page.
      fail(ready ? new Error(`the worker reading the workbook stopped: ${why}`) : new WorkerUnavailable(why));
    };
    worker.onmessageerror = () => fail(new Error("the worker's answer could not be read"));
    worker.onmessage = ({ data: answer }: MessageEvent<ExcelAnswer>) => {
      if (answer.kind === "ready") {
        if (ready) return;
        ready = true;
        clearTimeout(timer);
        worker.postMessage(job, job.books.map((book) => book.buffer));
      } else if (answer.kind === "error") {
        const options = answer.cause === undefined ? undefined : { cause: new Error(answer.cause) };
        fail(answer.range ? new RangeError(answer.message, options) : new Error(answer.message, options));
      } else {
        const graph = receive(answer);
        if (graph === undefined) return;
        end();
        resolve(graph);
      }
    };
  });
}
