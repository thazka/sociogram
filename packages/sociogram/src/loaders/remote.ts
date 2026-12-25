// The page's side of the workers that read files.

import { graphReceiver, type WorkerAnswer } from "./graph-messages.js";
import { pacer, type Pause } from "./options.js";
import type { LoadedGraph } from "./types.js";

/** Longer than a script takes to arrive; after that the page does the work itself. */
export const READY_MS = 10_000;

/** `false`: read in the page. A function: makes the worker. */
export type WorkerChoice = false | (() => Worker) | undefined;

export interface RemoteWork<Job> {
  /** Plain data only. */
  job: Job;
  /** The bytes in it, which move to the worker. */
  bytes: readonly Uint8Array<ArrayBuffer>[];
  /** Starts the package's own worker. */
  start: () => Worker;
  choice: WorkerChoice;
  signal: AbortSignal | undefined;
  /** The same work, done here. */
  inPage: (job: Job, pause: Pause) => Promise<LoadedGraph>;
  /** For the warning: what is read, and by which function. */
  names: { files: string; loader: string };
}

/** The worker could not be started, so nothing has been read yet. */
class WorkerUnavailable extends Error {}

/**
 * Have the worker do the job. Rejects with `WorkerUnavailable`, and `job` still
 * whole, if there is no worker to be had; otherwise as the job itself would.
 */
function readInWorker<Job>(job: Job, bytes: RemoteWork<Job>["bytes"], make: () => Worker, signal: AbortSignal | undefined): Promise<LoadedGraph> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = make();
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
      fail(ready ? new Error(`the worker reading the file stopped: ${why}`) : new WorkerUnavailable(why));
    };
    worker.onmessageerror = () => fail(new Error("the worker's answer could not be read"));
    worker.onmessage = ({ data: answer }: MessageEvent<WorkerAnswer>) => {
      if (answer.kind === "ready") {
        if (ready) return;
        ready = true;
        clearTimeout(timer);
        worker.postMessage(job, bytes.map((each) => each.buffer));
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

export function checkWorker(choice: unknown): void {
  if (choice !== undefined && choice !== false && typeof choice !== "function") throw new RangeError("worker must be false or a function that returns a Worker");
}

const warned = new Set<string>();

/** Say once that these files hold the page here, and what to do about it. */
function warn({ files, loader }: RemoteWork<unknown>["names"], reason: string): void {
  if (warned.has(loader)) return;
  warned.add(loader);
  console.warn(`sociogram: the worker that reads ${files} could not be started (${reason}), so they are read in the page, which stands still meanwhile. Pass \`worker\` to ${loader}: a function that starts it, or false to accept this.`);
}

/** Do the job in a worker where that is wanted and possible, else in the page. */
export async function readAway<Job>({ job, bytes, start, choice, signal, inPage, names }: RemoteWork<Job>): Promise<LoadedGraph> {
  signal?.throwIfAborted();
  if (choice !== false && (choice !== undefined || typeof Worker !== "undefined")) {
    try {
      return await readInWorker(job, bytes, choice ?? start, signal);
    } catch (error) {
      if (!(error instanceof WorkerUnavailable)) throw error;
      warn(names, error.message);
    }
  }
  return inPage(job, pacer(signal));
}
