// `sociogram/loaders/excel-worker`: the script of the worker that reads
// workbooks. Nothing to call: `loadExcelGraph` starts it and talks to it.

import { sendGraph, type ExcelAnswer } from "./excel-messages.js";
import { readExcelJob, type ExcelJob } from "./excel-read.js";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ExcelJob>) => void) | null;
  postMessage(answer: ExcelAnswer, move?: ArrayBuffer[]): void;
};

scope.onmessage = async ({ data: job }) => {
  try {
    // Nobody waits for a turn here: the page stops the load by ending the worker.
    sendGraph(await readExcelJob(job, async () => {}), (answer, move) => scope.postMessage(answer, move));
  } catch (error) {
    const { message, cause } = error instanceof Error ? error : new Error(String(error));
    scope.postMessage({ kind: "error", message, range: error instanceof RangeError, cause: cause === undefined ? undefined : String(cause) });
  }
};
scope.postMessage({ kind: "ready" });
