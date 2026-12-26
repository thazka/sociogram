// A worker for tests: runs the real script of a reading worker in this thread,
// with copies of all messages, as between threads.

import { vi } from "vitest";
import type { WorkerAnswer } from "../src/loaders/graph-messages.js";

type Scope = { onmessage?: (event: { data: unknown }) => unknown; postMessage(answer: WorkerAnswer, move?: ArrayBuffer[]): void };
type Script = "real" | "missing" | "silent" | "dies";

export class StandIn {
  static started: StandIn[] = [];
  onmessage: ((event: { data: WorkerAnswer }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  ended = false;
  moved = 0;
  answers: WorkerAnswer[] = [];
  scope: Scope = {
    postMessage: (answer, move = []) => {
      const data = structuredClone(answer, { transfer: move });
      this.answers.push(data);
      setTimeout(() => this.ended || this.onmessage?.({ data }));
    },
  };
  constructor(public script: Script, load: () => Promise<unknown>) {
    StandIn.started.push(this);
    if (script === "missing") setTimeout(() => this.fail(""));
    if (script === "dies") this.scope.postMessage({ kind: "ready" });
    if (script === "real") {
      vi.stubGlobal("self", this.scope);
      vi.resetModules();
      // As in a browser: after the messages the script had sent by then.
      load().catch((error: Error) => setTimeout(() => this.fail(error.message)));
    }
  }
  fail(message: string) {
    if (!this.ended) this.onerror?.({ message, preventDefault: () => {} });
  }
  postMessage(job: unknown, move: ArrayBuffer[]) {
    this.moved = move.length;
    const data = structuredClone(job, { transfer: move });
    setTimeout(() => (this.script === "dies" ? this.fail("out of memory") : this.scope.onmessage?.({ data })));
  }
  terminate() {
    this.ended = true;
  }
}

/** Makes the functions to pass as `worker`; `load` imports the worker's script. */
export const standIns =
  (load: () => Promise<unknown>) =>
  (script: Script = "real") =>
  () =>
    new StandIn(script, load) as unknown as Worker;
