import { describe, expect, it } from "vitest";
import { delimiterOf } from "../src/loaders/csv.js";
import { loadGraph } from "../src/loaders/index.js";

const file = (...lines: string[]) => new Blob([lines.join("\n")]);
const edges = (g: Awaited<ReturnType<typeof loadGraph>>) => [...g.data.edges];

describe("loadGraph", () => {
  it("makes the nodes from the links when there is no node file", async () => {
    const g = await loadGraph({ links: file("source,target,weight", "a,b,2", "b,c,3", "") });
    expect(g.ids).toEqual(["a", "b", "c"]);
    expect(edges(g)).toEqual([0, 1, 1, 2]);
    expect(g.data.nodeCount).toBe(3);
    expect(g.data.labels).toEqual(["a", "b", "c"]);
    expect(g.data.nodeData).toEqual({ id: ["a", "b", "c"] });
    expect(g.linkData).toEqual({ weight: Float64Array.of(2, 3) });
    expect(g.report).toMatchObject({ linkRows: 2, nodeRows: 0 });
  });

  it("maps IDs to node indices and reports what it leaves out, with the row in the file", async () => {
    const g = await loadGraph({
      nodes: file("id,name,followers", "x,Ann,10", "y,Bob,", "x,Twice,5", ",Nobody,1", "z,Cid,7,extra"),
      links: file("source,target,w", "y,x,1", "x,ghost,2", ",x,3", "", "x,y,4"),
      columns: { label: "name" },
    });
    expect(g.ids).toEqual(["x", "y"]);
    expect(g.data.labels).toEqual(["Ann", "Bob"]);
    expect(edges(g)).toEqual([1, 0, 0, 1]);
    expect(g.linkData.w).toEqual(Float64Array.of(1, 4)); // only the links kept
    expect(g.data.nodeData).toEqual({ id: ["x", "y"], followers: Float64Array.of(10, Number.NaN) });
    const at = (p: { samples: { row: number }[] }) => p.samples.map((s) => s.row);
    expect(at(g.report.duplicateIds)).toEqual([4]);
    expect(at(g.report.emptyIds)).toEqual([5, 4]);
    expect(at(g.report.badRows)).toEqual([6]);
    expect(at(g.report.unknownIds)).toEqual([3]);
    expect(g.report.unknownIds.samples[0]?.value).toBe("ghost");
    expect(g.report).toMatchObject({ nodeRows: 5, linkRows: 4 });
  });

  it("keeps IDs and long or zero-led numbers as texts", async () => {
    const g = await loadGraph({
      nodes: file("id,phone,nik,n,mixed", "00123,0812,3174012345678901,-1.5,1", "7,0813,3174012345678902,0,x"),
      links: file("source,target", "00123,7"),
    });
    expect(g.ids).toEqual(["00123", "7"]);
    expect(g.data.nodeData.phone).toEqual(["0812", "0813"]);
    expect(g.data.nodeData.nik).toEqual(["3174012345678901", "3174012345678902"]);
    expect(g.data.nodeData.n).toEqual(Float64Array.of(-1.5, 0));
    expect(g.data.nodeData.mixed).toEqual(["1", "x"]);
  });

  it("reads a CSV the way Indonesian Excel writes it", async () => {
    const g = await loadGraph({
      nodes: new Blob(['﻿ID;Label;skor\r\na;"Satu; dua";1,5\r\nb;"baris\nbaru";2\r\n']),
      links: file("Source;Target", "a;b"),
      decimal: ",",
    });
    expect(g.data.labels).toEqual(["Satu; dua", "baris\nbaru"]);
    expect(g.data.nodeData.skor).toEqual(Float64Array.of(1.5, 2));
    expect(edges(g)).toEqual([0, 1]);
  });

  it("finds the delimiter in the header line", () => {
    expect(delimiterOf("a\tb\tc\n1,2,3")).toBe("\t");
    expect(delimiterOf('"a,b,c";d\n')).toBe(";");
    expect(delimiterOf("a|b")).toBe("|");
    expect(delimiterOf("alone")).toBe(",");
  });

  it("renames columns that repeat, have no name or have a reserved one, and is safe with __proto__", async () => {
    const g = await loadGraph({
      nodes: file("id,index,a,a,,__proto__", "1,x,y,z,w,p"),
      links: file("source,target,__proto__", "1,1,q"),
    });
    expect(Object.keys(g.data.nodeData)).toEqual(["id", "index_2", "a", "a_2", "column5", "__proto__"]);
    expect(Object.getOwnPropertyDescriptor(g.data.nodeData, "__proto__")?.value).toEqual(["p"]);
    expect(Object.getOwnPropertyDescriptor(g.linkData, "__proto__")?.value).toEqual(["q"]);
    expect(Object.getPrototypeOf(g.data.nodeData)).toBe(Object.prototype);
    expect(g.report.renamedColumns.map((c) => c.to)).toEqual(["a_2", "column5", "index_2"]);
  });

  it("reads a file larger than one chunk without losing or splitting a row", async () => {
    const lines = ["source,target,note"];
    for (let i = 0; i < 60_000; i++) lines.push(`n${i},n${i + 1},"row ${i}, quoted"`);
    const g = await loadGraph({ links: new Blob([lines.join("\r\n")]) });
    expect(g.data.nodeCount).toBe(60_001);
    expect(g.report.linkRows).toBe(60_000);
    expect(g.linkData.note?.[59_999]).toBe("row 59999, quoted");
  });

  it("refuses bad input with a RangeError that says why", async () => {
    const ok = file("source,target", "a,b");
    const fails = async (input: object, message: RegExp) => {
      const load = loadGraph(input as never);
      await expect(load).rejects.toBeInstanceOf(RangeError);
      await expect(loadGraph(input as never)).rejects.toThrow(message);
    };
    await fails({ links: 5 }, /File or Blob/);
    await fails({ links: "source,target\na,b" }, /new Blob/);
    await fails({ links: ok, colums: {} }, /unknown loadGraph field "colums"/);
    await fails({ links: ok, columns: { from: "a" } }, /unknown columns field/);
    await fails({ links: ok, columns: { source: "dari" } }, /no column "dari"; it has: source, target/);
    await fails({ links: ok, decimal: ";" }, /decimal/);
    await fails({ links: ok, delimiter: ";;" }, /one character/);
    await fails({ links: ok, maxBytes: 4 }, /maxBytes/);
    await fails({ links: ok, maxRows: 0 }, /maxRows/);
    await fails({ links: file("source,target", "a,b", "c,d"), maxRows: 1 }, /more than 1 rows/);
    await fails({ links: file("source,target", '"a,b') }, /near row/);
    await fails({ links: new Blob([Uint8Array.of(0x73, 0xe9, 0x2c)]) }, /not valid utf-8/);
  });

  it("reads another encoding when told", async () => {
    const latin = Uint8Array.from("source,target\ncaf\xe9,b", (c) => c.charCodeAt(0));
    const g = await loadGraph({ links: new Blob([latin]), encoding: "windows-1252" });
    expect(g.ids[0]).toBe("café");
  });

  it("gives up when aborted, before or during the load", async () => {
    const lines = ["source,target"];
    for (let i = 0; i < 200_000; i++) lines.push(`a${i},b${i}`);
    const links = new Blob([lines.join("\n")]);
    await expect(loadGraph({ links, signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
    const stop = new AbortController();
    const load = loadGraph({ links, signal: stop.signal });
    setTimeout(() => stop.abort(new Error("changed my mind")), 5);
    await expect(load).rejects.toThrow("changed my mind");
  });
});
