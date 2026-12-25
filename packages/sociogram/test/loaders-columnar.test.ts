import { readFileSync } from "node:fs";
import { CompressionType, getCompressionCodec, tableFromArrays, tableToIPC, utf8 } from "@uwdata/flechette";
import { compressors } from "hyparquet-compressors";
import { describe, expect, it } from "vitest";
import { loadArrowGraph } from "../src/loaders/arrow.js";
import { loadParquetGraph } from "../src/loaders/parquet.js";
import type { LoadedGraph } from "../src/loaders/types.js";

// Made by pyarrow, DuckDB and Polars: see fixtures/make.py.
const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const fixture = (name: string) => new Blob([bytes(name)]);
const load = (nodes: Blob, name: string): Promise<LoadedGraph> =>
  name.endsWith(".parquet")
    ? loadParquetGraph({ nodes, links: fixture("links-pyarrow-plain.parquet"), compressors })
    : loadArrowGraph({ nodes, links: fixture("links-pyarrow.arrows"), compressors });
const NaN_ = Number.NaN;

const FILES = [
  "nodes-pyarrow-snappy.parquet",
  "nodes-pyarrow-gzip-v2.parquet",
  "nodes-polars-zstd.parquet",
  "nodes-duckdb.parquet",
  "nodes-pyarrow-delta.parquet",
  "nodes-pyarrow.arrow",
  "nodes-pyarrow-zstd.arrow",
  "nodes-pyarrow-lz4.feather",
  "nodes-polars.arrow",
];

describe("loadParquetGraph and loadArrowGraph", () => {
  it.each(FILES)("reads %s as every other tool's file", async (name) => {
    const g = await load(fixture(name), name);
    expect(g.ids).toEqual(["1234567890123456789", "1234567890123456788", "7"]);
    expect(g.data.labels).toEqual(["Siti ✓", "Joko", ""]);
    expect([...g.data.edges]).toEqual([0, 1, 1, 2, 2, 0]);
    expect(g.data.nodeData).toEqual({
      id: g.ids,
      followers: Float64Array.of(10, NaN_, 30),
      score: Float64Array.of(0.5, 1.25, NaN_),
      verified: ["true", "false", ""],
      joined: ["2026-01-02", "", "2026-03-04"],
      seen: ["2026-01-02T03:04:05.000Z", "", ""],
      code: ["00123", "7", ""],
      price: Float64Array.of(12.5, NaN_, -0.75),
      group: ["x", "y", "x"],
      "profile.city": ["Bogor", "", ""],
      "profile.geo.lat": Float64Array.of(-6.6, NaN_, 1),
      tags: ['["a","b"]', "[]", ""],
      friends: ['["1234567890123456789"]', "", '["1","2"]'],
    });
    expect(g.linkData).toEqual({ weight: Float64Array.of(1, 2, 3) });
    expect(g.report.unknownIds).toEqual({ count: 1, samples: [{ file: "links", row: 4, value: "99" }] });
  });

  it("names the codec that is missing, and what to pass", async () => {
    await expect(loadParquetGraph({ links: fixture("nodes-polars-zstd.parquet") })).rejects.toThrow(/ZSTD; pass `compressors` from the package hyparquet-compressors/);
    await expect(loadArrowGraph({ links: fixture("nodes-pyarrow-zstd.arrow") })).rejects.toThrow(/ZSTD; pass `compressors` from the package hyparquet-compressors/);
    // The registry of the reader belongs to the page: it is left as it was.
    expect(getCompressionCodec(CompressionType.LZ4_FRAME)).toBeNull();
    expect(getCompressionCodec(CompressionType.ZSTD)).toBeNull();
  });

  it("holds files to the limits", async () => {
    for (const name of ["nodes-pyarrow-snappy.parquet", "nodes-pyarrow-zstd.arrow"]) {
      const load = name.endsWith("parquet") ? loadParquetGraph : loadArrowGraph;
      const input = { links: fixture(name), columns: { source: "id", target: "id" }, compressors };
      await expect(load({ ...input, maxRows: 2 }), name).rejects.toThrow(/more than 2 rows \(maxRows\)/);
      await expect(load({ ...input, maxBytes: 100 }), name).rejects.toThrow(/maxBytes/);
      await expect(load({ ...input, maxUnzippedBytes: 100 }), name).rejects.toThrow(/unpacks to more than 100 bytes/);
      expect((await load({ ...input, maxRows: 3 })).data.nodeCount, name).toBe(3);
      await expect(load({ ...input, signal: AbortSignal.abort(new Error("enough")) }), name).rejects.toThrow("enough");
      await expect(load({ ...input, decimal: "," } as never), name).rejects.toThrow(/decimal/);
    }
  });

  it("refuses files of another kind", async () => {
    const text = new Blob(["source,target\na,b\n"]);
    for (const links of [text, new Blob([]), fixture("links-pyarrow.arrows")]) await expect(loadParquetGraph({ links })).rejects.toThrow(/links cannot be read as a Parquet file/);
    for (const links of [text, new Blob([]), fixture("links-pyarrow-plain.parquet")]) await expect(loadArrowGraph({ links })).rejects.toThrow(/links cannot be read as an Arrow file/);
  });

  it("refuses IDs that were stored as rounded numbers", async () => {
    const links = new Blob([tableToIPC(tableFromArrays({ source: [2 ** 60, 1], target: [1, 2] }), {}) as Uint8Array<ArrayBuffer>]);
    await expect(loadArrowGraph({ links })).rejects.toThrow(/links row 1: the ID 1152921504606847000 is a rounded number/);
  });

  it("reads a table without rows, and keeps texts that look like numbers", async () => {
    const table = (source: string[], target: string[]) =>
      new Blob([tableToIPC(tableFromArrays({ source, target, code: source }, { types: { source: utf8(), target: utf8(), code: utf8() } }), {}) as Uint8Array<ArrayBuffer>]);
    expect((await loadArrowGraph({ links: table([], []) })).data.nodeCount).toBe(0);
    expect((await loadArrowGraph({ links: table(["1", "2"], ["2", "1"]) })).linkData).toEqual({ code: ["1", "2"] });
  });

  // Whatever is broken, a load ends soon: with a graph, or with a RangeError.
  it.each(FILES)("survives a broken %s", async (name) => {
    const whole = bytes(name);
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1664525 + 1013904223) >>> 0) % n;
    let refused = 0;
    for (let round = 0; round < 150; round++) {
      const broken = round % 5 === 0 ? whole.slice(0, random(whole.length)) : whole.slice();
      if (round % 5 !== 0) for (let k = 0; k <= round % 3; k++) broken[random(broken.length)] = random(256);
      const start = performance.now();
      const error = await load(new Blob([broken]), name).then(
        () => undefined,
        (e: unknown) => e,
      );
      if (error !== undefined) {
        refused++;
        expect(error, `round ${round}`).toBeInstanceOf(RangeError);
      }
      expect(performance.now() - start, `round ${round}`).toBeLessThan(2000);
    }
    expect(refused).toBeGreaterThan(30);
  });
});
