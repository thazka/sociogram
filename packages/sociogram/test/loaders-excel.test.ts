// The workbook reader is replaced here (it needs a browser); the browser checks
// read real .xlsx files.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadExcelGraph } from "../src/loaders/excel.js";
import { unzippedBytes } from "../src/loaders/zip-size.js";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("read-excel-file/browser", () => ({ default: read }));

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
