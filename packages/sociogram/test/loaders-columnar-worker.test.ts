import { readFileSync } from "node:fs";
import { compressors } from "hyparquet-compressors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadArrowGraph } from "../src/loaders/arrow.js";
import { loadParquetGraph } from "../src/loaders/parquet.js";
import { StandIn, standIns } from "./worker-stand-in.js";

const fixture = (name: string) => new Blob([new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))]);
const parquetWorker = () => import("../src/loaders/parquet-worker.js");
const arrowWorker = () => import("../src/loaders/arrow-worker.js");

const FORMATS = [
  { format: "Parquet", load: loadParquetGraph, script: parquetWorker, plain: "nodes-pyarrow-snappy.parquet", zstd: "nodes-polars-zstd.parquet", links: "links-pyarrow-plain.parquet" },
  { format: "Arrow", load: loadArrowGraph, script: arrowWorker, plain: "nodes-pyarrow-lz4.feather", zstd: "nodes-pyarrow-zstd.arrow", links: "links-pyarrow.arrows" },
] as const;

const warn = vi.spyOn(console, "warn");

describe.each(FORMATS)("the $format worker", ({ format, load, script, plain, zstd, links: linksName }) => {
  const make = standIns(script);
  /** As a script of the user's own does. */
  const makeOwn = standIns(async () => (await script()).useCompressors(compressors));
  const nodes = fixture(plain);
  const packed = fixture(zstd);
  const links = fixture(linksName);

  beforeEach(() => {
    StandIn.started = [];
    warn.mockReset();
    vi.unstubAllGlobals();
  });

  it("gives the same graph as the page does", async () => {
    const page = await load({ nodes, links, worker: false });
    expect(StandIn.started).toHaveLength(0);
    expect(await load({ nodes, links, worker: make() })).toEqual(page);
    expect(page.ids).toEqual(["1234567890123456789", "1234567890123456788", "7"]);
    expect(StandIn.started.map((w) => [w.ended, w.moved])).toEqual([[true, 2]]);
    // Without nodes, and with a reactive object that cannot be sent as it is.
    const columns = { source: "target", target: "source" };
    const turned = await load({ links, columns, worker: false });
    expect(await load({ links, columns: new Proxy(columns, {}), worker: make() })).toEqual(turned);
    expect(turned.ids).not.toEqual((await load({ links, worker: false })).ids);
    expect(StandIn.started.map((w) => w.moved)).toEqual([2, 1]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is the package's own where there are workers, whatever the size of the file", async () => {
    let asked: unknown[] = [];
    vi.stubGlobal("Worker", class extends StandIn {
      constructor(...given: unknown[]) {
        super("real", script);
        asked = given;
      }
    });
    await load({ links });
    expect(String(asked[0])).toMatch(new RegExp(`loaders/${format.toLowerCase()}-worker\\.js$`));
    expect(asked[1]).toEqual({ type: "module" });
    // It has no compressors, so a load that brings some stays in the page.
    expect((await load({ nodes: packed, links, compressors })).ids).toHaveLength(3);
    expect(StandIn.started).toHaveLength(1);
  });

  it("unpacks with the compressors its script was given", async () => {
    const page = await load({ nodes: packed, links, compressors });
    expect(await load({ nodes: packed, links, worker: makeOwn() })).toEqual(page);
    // With both, the worker does the work ...
    expect(await load({ nodes: packed, links, compressors, worker: makeOwn() })).toEqual(page);
    expect(StandIn.started.map((w) => w.ended)).toEqual([true, true]);
    expect(warn).not.toHaveBeenCalled();
    // ... and the page can, where the worker cannot start.
    expect(await load({ nodes: packed, links, compressors, worker: make("missing") })).toEqual(page);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).toContain(`${format} files could not be started`);
    expect(String(warn.mock.calls[0])).toContain(`load${format}Graph`);
  });

  it("counts as not started when the rest of its script fails", async () => {
    const fails = standIns(async () => {
      await script();
      throw new Error("no WebAssembly here");
    });
    expect((await load({ nodes: packed, links, compressors, worker: fails() })).ids).toHaveLength(3);
    expect(StandIn.started.map((w) => w.ended)).toEqual([true]);
  });

  it("reports what is wrong with a file as the page does", async () => {
    for (const [input, problem] of [
      [{ nodes: packed, links }, /ZSTD; pass `compressors` .* to `useCompressors` in the script of a worker .* or to load(Parquet|Arrow)Graph/],
      [{ links: new Blob(["source,target"]) }, /links cannot be read as an? (Parquet|Arrow) file/],
      [{ nodes, links, maxRows: 2 }, /nodes has more than 2 rows \(maxRows\)/],
      [{ links, columns: { from: "a" } as never }, /unknown columns field "from"/],
      [{ nodes, links, maxUnzippedBytes: 100 }, /^RangeError: nodes unpacks to more than 100 bytes/],
    ] as const) {
      for (const worker of [false, make()] as const) {
        const error = await load({ ...input, worker }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RangeError);
        expect(String(error)).toMatch(problem);
      }
    }
    // The wrong option is found before a worker is started.
    expect(StandIn.started.map((w) => w.ended)).toEqual([true, true, true, true]);
  });

  it("ends when the load is given up, and refuses a wrong worker option", async () => {
    const stop = new AbortController();
    const given = load({ links, signal: stop.signal, worker: make("silent") });
    await vi.waitFor(() => expect(StandIn.started).toHaveLength(1));
    stop.abort(new Error("enough"));
    await expect(given).rejects.toThrow("enough");
    expect(StandIn.started[0]?.ended).toBe(true);
    await expect(load({ links, worker: true as never })).rejects.toThrow(/worker must be/);
  });
});
