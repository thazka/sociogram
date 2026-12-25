// The workbook reader is replaced here (it needs a browser); the browser checks
// read real .xlsx files.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExcelAnswer } from "../src/loaders/excel-messages.js";
import { loadExcelGraph } from "../src/loaders/excel.js";
import { unzippedBytes } from "../src/loaders/zip-size.js";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("read-excel-file/universal-single-thread", () => ({ default: read }));

const raw = (text: string) => ({ raw: text });
const workbook = [
  { sheet: "akun", data: [["id", "nama", "umur", "nik", "gabung", "aktif"], [raw("1"), "Ann", raw("30"), raw("3174012345678901"), new Date("2026-01-02T00:00:00Z"), true], [raw("2"), "Bob", null, raw("5"), null, false]] },
  { sheet: "relasi", data: [["source", "target", "bobot"], [raw("1"), raw("2"), raw("0.30000000000000004")]] },
];
const file = new Blob(["not looked at by the stand-in"]);

beforeEach(() => {
  read.mockReset();
  read.mockImplementation(async (_file: unknown, options: { parseNumber(text: string): unknown }) => {
    expect(options.parseNumber("7")).toEqual(raw("7"));
    return workbook;
  });
});

describe("loadExcelGraph", () => {
  it("reads two sheets of one workbook, once, keeping long numbers exact", async () => {
    const g = await loadExcelGraph({ nodes: { file, sheet: "akun" }, links: { file, sheet: 2 }, columns: { label: "nama" } });
    expect(read).toHaveBeenCalledTimes(1);
    expect(g.ids).toEqual(["1", "2"]);
    expect([...g.data.edges]).toEqual([0, 1]);
    expect(g.data.nodeData).toEqual({
      id: ["1", "2"],
      umur: Float64Array.of(30, Number.NaN),
      nik: ["3174012345678901", "5"],
      gabung: ["2026-01-02", ""],
      aktif: ["true", "false"],
    });
    expect(g.linkData.bobot).toEqual(Float64Array.of(0.30000000000000004));
  });

  it("says which sheets there are, and refuses the same sheet twice", async () => {
    await expect(loadExcelGraph({ links: { file, sheet: "nope" } })).rejects.toThrow(/no sheet "nope"; the file has: akun, relasi/);
    await expect(loadExcelGraph({ links: file, nodes: file })).rejects.toThrow(/same sheet/);
  });

  it("takes sheets of the same name from two workbooks", async () => {
    const sheet = (data: unknown[][]) => [{ sheet: "Sheet1", data }];
    read.mockResolvedValueOnce(sheet([["id"], ["a"], ["b"]])).mockResolvedValueOnce(sheet([["source", "target"], ["b", "a"]]));
    const g = await loadExcelGraph({ nodes: file, links: new Blob(["another"]) });
    expect([...g.data.edges]).toEqual([1, 0]);
  });

  it("turns a reader failure into a RangeError", async () => {
    read.mockRejectedValue(new Error("INVALID_ZIP"));
    await expect(loadExcelGraph({ links: file })).rejects.toThrow(RangeError);
  });

  it("enforces its limits", async () => {
    await expect(loadExcelGraph({ links: file, maxBytes: 3 })).rejects.toThrow(/maxBytes/);
    await expect(loadExcelGraph({ links: { file, sheet: "akun" }, maxRows: 1 })).rejects.toThrow(/maxRows/);
    await expect(loadExcelGraph({ links: file, signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
  });
});

describe("the Excel worker", () => {
  type Scope = { onmessage?: (event: { data: unknown }) => unknown; postMessage(answer: ExcelAnswer, move?: ArrayBuffer[]): void };
  /** Runs the worker's real script here, with copies of all messages, as between threads. */
  class StandIn {
    static started: StandIn[] = [];
    onmessage: ((event: { data: ExcelAnswer }) => void) | null = null;
    onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
    ended = false;
    moved = 0;
    answers: ExcelAnswer[] = [];
    scope: Scope = {
      postMessage: (answer, move = []) => {
        const data = structuredClone(answer, { transfer: move });
        this.answers.push(data);
        setTimeout(() => this.ended || this.onmessage?.({ data }));
      },
    };
    constructor(public script: "real" | "missing" | "silent" | "dies" = "real") {
      StandIn.started.push(this);
      if (script === "missing") setTimeout(() => this.fail(""));
      if (script === "dies") this.scope.postMessage({ kind: "ready" });
      if (script === "real") {
        vi.stubGlobal("self", this.scope);
        vi.resetModules();
        void import("../src/loaders/excel-worker.js");
      }
    }
    fail(message: string) {
      this.onerror?.({ message, preventDefault: () => {} });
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
  const make = (script?: StandIn["script"]) => () => new StandIn(script) as unknown as Worker;
  const both = { nodes: { file, sheet: "akun" }, links: { file, sheet: "relasi" }, columns: { label: "nama" } };
  const warn = vi.spyOn(console, "warn");

  beforeEach(() => {
    StandIn.started = [];
    warn.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("gives the same graph as the page does, and is ended", async () => {
    const many = [["id", "label", "__proto__", "skor", "kota"], ...Array.from({ length: 12_001 }, (_, i) => [`n${i}`, `Node ${i}`, `p${i}`, raw(String(i / 2)), i % 2 ? "Bogor" : null])];
    read.mockResolvedValue([{ sheet: "akun", data: many }, { sheet: "relasi", data: [["source", "target", "jenis", "bobot"], ["n0", "n12000", "ikut", raw("3")], ["n1", "hantu", "ikut", raw("1")]] }]);
    const input = { ...both, columns: {} };
    const page = await loadExcelGraph({ ...input, worker: false });
    expect(StandIn.started).toHaveLength(0);
    read.mockClear();
    const g = await loadExcelGraph({ ...input, worker: make() });
    expect(g).toEqual(page);
    expect(Object.keys(g.data.nodeData)).toEqual(["id", "__proto__", "skor", "kota"]);
    expect(Object.entries(g.data.nodeData).find(([name]) => name === "__proto__")?.[1]).toHaveLength(12_001);
    expect(g.ids[12_000]).toBe("n12000");
    expect(read).toHaveBeenCalledTimes(1);
    const [worker] = StandIn.started;
    expect(worker?.ended).toBe(true);
    expect(worker?.moved).toBe(1);
    // The graph itself comes without its texts; the numbers in it are moved.
    const sent = worker?.answers.find((a) => a.kind === "graph");
    expect(sent?.graph.linkData).toEqual({ jenis: expect.any(Array), bobot: Float64Array.of(3) });
    // Five lists of 12,001 texts (IDs, labels, three columns) in three messages each, and one for the links.
    expect(worker?.answers.filter((a) => a.kind === "texts")).toHaveLength(16);
    expect(Math.max(...(worker?.answers ?? []).map((a) => (a.kind === "texts" ? a.texts.length : 0)))).toBe(5000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("uses the package's own worker where there are workers", async () => {
    let asked: unknown[] = [];
    vi.stubGlobal("Worker", class extends StandIn {
      constructor(...given: unknown[]) {
        super();
        asked = given;
      }
    });
    expect((await loadExcelGraph(both)).ids).toEqual(["1", "2"]);
    expect(String(asked[0])).toMatch(/loaders\/excel-worker\.js$/);
    expect(asked[1]).toEqual({ type: "module" });
  });

  it("reports what is wrong with a file as the page does, without reading it again", async () => {
    for (const [input, problem] of [
      [{ links: { file, sheet: "nope" } }, /no sheet "nope"; the file has: akun, relasi/],
      [{ links: file, nodes: file }, /same sheet/],
      [{ links: { file, sheet: "akun" }, maxRows: 1 }, /maxRows/],
    ] as const) {
      const error = await loadExcelGraph({ ...input, worker: make() }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RangeError);
      expect(String(error)).toMatch(problem);
    }
    read.mockClear();
    read.mockRejectedValue(new Error("INVALID_ZIP"));
    const error = (await loadExcelGraph({ links: file, worker: make() }).catch((e: unknown) => e)) as RangeError;
    expect(error).toBeInstanceOf(RangeError);
    expect(String(error.cause)).toMatch(/INVALID_ZIP/);
    expect(read).toHaveBeenCalledTimes(1);
    expect(StandIn.started.every((w) => w.ended)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads in the page, and warns once, where no worker can start", async () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    for (const worker of [make("missing"), blocked]) expect((await loadExcelGraph({ ...both, worker })).ids).toEqual(["1", "2"]);
    expect(StandIn.started[0]?.ended).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const silent = loadExcelGraph({ ...both, worker: make("silent") });
    await vi.waitFor(() => expect(StandIn.started).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(9_900);
    expect(StandIn.started[1]?.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect((await silent).ids).toEqual(["1", "2"]);
    expect(StandIn.started[1]?.ended).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("gives a worker that has started all the time it needs", async () => {
    let finish = () => {};
    read.mockImplementation(() => new Promise((resolve) => (finish = () => resolve(workbook))));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const load = loadExcelGraph({ ...both, worker: make() });
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalled();
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(StandIn.started[0]?.ended).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(10);
    expect((await load).ids).toEqual(["1", "2"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not call a fault of its own bad input", async () => {
    read.mockResolvedValue(undefined);
    const error = await loadExcelGraph({ ...both, worker: make() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RangeError);
  });

  it("does not try again in the page once the worker has died at work", async () => {
    await expect(loadExcelGraph({ ...both, worker: make("dies") })).rejects.toThrow(/stopped: out of memory/);
    expect(read).not.toHaveBeenCalled();
  });

  it("ends the worker as soon as the load is given up", async () => {
    const stop = new AbortController();
    let reading = () => {};
    const started = new Promise<void>((resolve) => (reading = resolve));
    read.mockImplementation(() => (reading(), new Promise(() => {})));
    const load = loadExcelGraph({ ...both, worker: make(), signal: stop.signal });
    await started;
    stop.abort(new Error("enough"));
    await expect(load).rejects.toThrow("enough");
    expect(StandIn.started[0]?.ended).toBe(true);
  });

  it("takes the reactive objects of a framework, and refuses a wrong worker option", async () => {
    const columns = new Proxy({ label: "nama" }, {});
    expect((await loadExcelGraph({ ...both, columns, worker: make() })).data.labels).toEqual(["Ann", "Bob"]);
    await expect(loadExcelGraph({ ...both, worker: true as never })).rejects.toThrow(/worker must be/);
    await expect(loadExcelGraph({ ...both, worker: (async () => {}) as never })).rejects.toThrow(/must return a Worker/);
    await expect(loadExcelGraph({ links: { file, sheet: {} as never } })).rejects.toThrow(/sheet must be/);
  });
});

describe("unzippedBytes", () => {
  // A zip directory with entries of the given declared sizes, and no file data.
  const directory = (sizes: number[]) => {
    const bytes = new Uint8Array(sizes.length * 46 + 22);
    const view = new DataView(bytes.buffer);
    sizes.forEach((size, i) => {
      view.setUint32(i * 46, 0x02014b50, true);
      view.setUint32(i * 46 + 24, size, true);
    });
    const end = sizes.length * 46;
    view.setUint32(end, 0x06054b50, true);
    view.setUint16(end + 8, sizes.length, true);
    return view;
  };

  it("adds up what the directory declares", () => {
    expect(unzippedBytes(directory([10, 300]))).toBe(310);
    expect(unzippedBytes(directory([0xffffffff]))).toBe(Number.POSITIVE_INFINITY);
    expect(unzippedBytes(new DataView(new ArrayBuffer(100)))).toBeUndefined();
    expect(unzippedBytes(new DataView(new ArrayBuffer(3)))).toBeUndefined();
  });
});
