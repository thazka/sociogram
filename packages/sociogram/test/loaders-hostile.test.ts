import { readFileSync } from "node:fs";
import { Column, decimal, dictionary, tableFromArrays, tableToIPC, Type, utf8, type Batch } from "@uwdata/flechette";
import { parquetMetadata, type ColumnMetaData, type SchemaTree } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { describe, expect, it } from "vitest";
import { loadArrowGraph } from "../src/loaders/arrow.js";
import { checkMessages, valueChecker } from "../src/loaders/arrow-check.js";
import { unpackLz4 } from "../src/loaders/lz4.js";
import { loadParquetGraph } from "../src/loaders/parquet.js";
import { chunkChecker } from "../src/loaders/parquet-check.js";
import { footerOf, Thrift } from "../src/loaders/parquet-thrift.js";
import { DELTA_BINARY, DELTA_BYTES, DELTA_LENGTH, PLAIN, Values } from "../src/loaders/parquet-values.js";

// Files made to do harm: every one of these would keep the page busy for
// minutes, or fill its memory, if it were taken at its word.

const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
const zigzag = (n: number): number[] => varint(n < 0 ? -2 * n - 1 : 2 * n);
const soon = async (step: () => unknown, error?: RegExp): Promise<void> => {
  const start = performance.now();
  await expect((async () => step())()).rejects.toThrow(error ?? RangeError);
  expect(performance.now() - start).toBeLessThan(1000);
};

describe("Parquet files made to do harm", () => {
  it.each([
    ["nodes-pyarrow-snappy.parquet", { 2693: 22, 561: 184, 4215: 170 }],
    ["nodes-pyarrow-gzip-v2.parquet", { 3812: 215, 69: 33, 1024: 251 }],
    ["nodes-pyarrow-delta.parquet", { 1099: 222 }], // a header that ends early
  ])("refuses a damaged count in %s", async (name, damage) => {
    const file = bytes(name);
    for (const [at, value] of Object.entries(damage)) file[Number(at)] = value;
    await soon(() => loadParquetGraph({ links: new Blob([file]), compressors }), /cannot be read as a Parquet file/);
  });

  const values = (...data: number[]) => new Values(Uint8Array.from(data));

  it("takes runs that fit, and no others", async () => {
    // Five times 1, then eight packed values of which three are needed.
    expect(values(5 * 2, 1, 3, 0b101).runs(1, 8, 1)).toBe(7);
    // DuckDB fills up its last run to 256 values.
    expect(values(65, ...new Array<number>(32).fill(255)).runs(1, 3, 1)).toBe(3);
    await soon(() => values(...varint(2 ** 31 - 2), 1).runs(1, 8, 1));
    await soon(() => values(...varint(2 ** 31 - 1), 1).runs(1, 8));
    await soon(() => values(...varint(2 ** 31 - 1)).runs(0, 8));
    await soon(() => values(65, 255).runs(1, 3)); // the packed values are not there
    await soon(() => values(255, 255, 255, 255, 255, 255, 1).runs(1, 8));
  });

  const text = { type: "BYTE_ARRAY", length: 0, longest: Infinity };
  const decimal = { ...text, longest: 64 };
  const none = (): void => {};

  it("takes differences that make sense, and no others", async () => {
    const same = (count: number, first: number, step: number) => [...varint(128), 4, ...varint(count), ...zigzag(first), ...zigzag(step), 0, 0, 0, 0];
    values(...same(100, 5, 1)).check(DELTA_BINARY, 100, { ...text, type: "INT64" }, none);
    await soon(() => values(128, 1, 0, 0, 0).check(DELTA_BINARY, 1e7, text, none)); // no parts at all
    await soon(() => values(...varint(2 ** 30), ...varint(2 ** 27), 0, 0, 0).check(DELTA_BINARY, 1e7, text, none));
    await soon(() => values(...same(100, 65, 0)).check(DELTA_LENGTH, 100, decimal, none));
    await soon(() => values(...same(100, -1, 0)).check(DELTA_LENGTH, 100, text, none));

    // Texts that repeat the one before: 0, 1, 2 … bytes of it, and one more.
    let repeated = 0;
    values(...same(100, 0, 1), ...same(100, 1, 0)).check(DELTA_BYTES, 100, text, (n) => (repeated += n));
    expect(repeated).toBe((99 * 102) / 2);
    // More of the one before than it has.
    await soon(() => values(...same(100, 0, 2), ...same(100, 1, 0)).check(DELTA_BYTES, 100, text, none));
  });

  it("holds plain values to the bytes there are", async () => {
    values(1, 0, 0, 0, 7).check(PLAIN, 1, decimal, none);
    await soon(() => values(1, 0, 0, 0).check(PLAIN, 1e9, { ...text, type: "BOOLEAN" }, none));
    await soon(() => values(1, 0, 0, 0).check(PLAIN, 1e9, text, none));
    await soon(() => values(65, 0, 0, 0, ...new Array<number>(65).fill(1)).check(PLAIN, 1, decimal, none));
    await soon(() => values(1, 0, 0, 0).check(10, 1, text, none), /encoding of a page \(10\) is not possible/);
  });

  const thrift = (data: number[], lists = false) => new Thrift(new DataView(Uint8Array.from(data).buffer), 0, lists).numbers;

  it("refuses headers that the reader would see otherwise", async () => {
    expect(thrift([0x15, 6, 0]).get("1")).toBe(3);
    expect(thrift([0x13, 9, 0]).get("1")).toBe(9); // a byte
    expect(thrift([0x17, 0, 0, 0, 0, 0, 0, 0, 0, 0]).get("1")).toBeNaN(); // a fraction
    await soon(() => thrift([0x15, 6, 0x05, 2, 8, 0])); // field 1 twice
    expect(new Thrift(new DataView(Uint8Array.of(0x15, 6, 0).buffer), 0, false).need("1")).toBe(3);
    await soon(() => new Thrift(new DataView(Uint8Array.of(0x15, 6, 0).buffer), 0, false).need("2")); // not there
    await soon(() => thrift([0x19, 0x15, 6, 0])); // a list of one number
    expect(thrift([0x19, 0x05, 0]).get("1")).toBeNaN(); // an empty one
    await soon(() => thrift([0x15, ...varint(2 ** 33), 0])); // more than 32 bits
    await soon(() => thrift([0x05, ...zigzag(65_536 * 65_536 + 1), 6, 0])); // field 2^32 + 1
    await soon(() => thrift([0x16, ...new Array<number>(1e6).fill(255), 1, 0], true)); // an endless number
    await soon(() => thrift([0x19, 0xf5, ...varint(2 ** 40), 0], true));
    await soon(() => thrift(new Array<number>(1e5).fill(0x1c), true));
  });

  it("holds pages to the rows there are, and columns to a number of values", async () => {
    const count = 30_000_000;
    // Levels: one run that says that a value is missing, as often as the page has values.
    const run = [...varint(count * 2), 0];
    const page = [run.length, 0, 0, 0, ...run];
    const header = [0x15, 0, 0x15, ...zigzag(page.length), 0x15, ...zigzag(page.length), 0x2c, 0x15, ...zigzag(count), 0x15, 0, 0x15, 6, 0x15, 6, 0, 0];
    const file = Uint8Array.from([...header, ...page]).buffer;
    const column = { type: "INT64", data_page_offset: 0n, total_compressed_size: BigInt(file.byteLength) } as ColumnMetaData;
    const node = (repetition_type: string) => ({ element: { name: "x", repetition_type }, children: [] }) as unknown as SchemaTree;
    const check = chunkChecker(file, none);
    const as = (type: string) => check(column, [node("REQUIRED"), node(type)], 3, (bytes) => bytes);
    await soon(() => as("OPTIONAL"), /a header is not possible/);
    const list = [node("REQUIRED"), node("OPTIONAL"), node("OPTIONAL")];
    check(column, list, 3, (bytes) => bytes);
    await soon(() => check(column, list, 3, (bytes) => bytes), /the number of values is not possible/);
  });

  it("refuses VARIANT columns, whose values can hold themselves many times", async () => {
    const file = [...bytes("nodes-pyarrow-snappy.parquet")];
    // The type of a text column: field 1 of a union. Field 16 is a variant.
    const at = file.findIndex((_, i) => [0x4c, 0x1c, 0, 0].every((byte, k) => file[i + k] === byte));
    expect(at).toBeGreaterThan(0);
    file.splice(at + 1, 1, 0x0c, 32);
    const size = new DataView(Uint8Array.from(file).buffer).getUint32(file.length - 8, true) + 1;
    file.splice(file.length - 8, 4, ...new Uint8Array(Uint32Array.of(size).buffer));
    await soon(() => loadParquetGraph({ links: new Blob([Uint8Array.from(file)]) }), /links has the VARIANT column ".+", which is not supported; store it as text/);
  });

  it("reads the footer without the statistics", () => {
    const { buffer } = bytes("nodes-pyarrow-snappy.parquet");
    const whole = parquetMetadata(buffer);
    const columns = (m: typeof whole) => m.row_groups.flatMap((g) => g.columns.map((c) => c.meta_data));
    expect(columns(whole)[0]?.statistics?.max_value).toBe(1234567890123456789n);
    const without = columns(parquetMetadata(footerOf(buffer)));
    expect(without[0]?.statistics?.max_value).toBeUndefined();
    const rest = (m: (typeof without)[number]) => ({ ...m, statistics: undefined });
    expect(without.map(rest)).toEqual(columns(whole).map(rest));
  });
});

describe("Arrow files made to do harm", () => {
  const ipc = (table: ReturnType<typeof tableFromArrays>, format?: "file") => tableToIPC(table, { format }) as Uint8Array<ArrayBuffer>;
  /** Where these numbers of 32 bits are, one after another. */
  const find = (data: Uint8Array, ...numbers: number[]): number => {
    const wanted = new Uint8Array(Int32Array.from(numbers).buffer);
    const at = data.findIndex((_, i) => wanted.every((byte, k) => data[i + k] === byte));
    expect(at).toBeGreaterThan(0);
    return at;
  };
  const poke = (data: Uint8Array, at: number, ...numbers: number[]) => data.set(new Uint8Array(Int32Array.from(numbers).buffer), at);

  it("refuses a decimal with a billion digits behind the point", async () => {
    const links = ipc(tableFromArrays({ source: ["a"], target: ["b"], price: [1] }, { types: { price: decimal(18, 77) } }));
    expect((await loadArrowGraph({ links: new Blob([links]) })).data.nodeCount).toBe(2);
    poke(links, find(links, 77), 2 ** 30);
    await soon(() => loadArrowGraph({ links: new Blob([links]) }), /a length in it is not possible/);
  });

  it("looks at a dictionary before the reader writes it out, and leaves the reader as it was", async () => {
    const { cache } = Column.prototype;
    const kind = ["aa", "bb", "cc", "dd"];
    const links = ipc(tableFromArrays({ source: kind, target: kind, kind }, { types: { source: utf8(), target: utf8(), kind: dictionary(utf8()) } }));
    // The dictionary comes first. Its texts now go back and forth.
    poke(links, find(links, 0, 2, 4, 6, 8), 0, 8, 0, 8, 8);
    await soon(() => loadArrowGraph({ links: new Blob([links]) }), /a length in it is not possible/);
    expect(Column.prototype.cache).toBe(cache);
  });

  it("counts what comes out, not what is in the file", () => {
    const outcome = (batch: Partial<Record<keyof Batch<unknown> | "stride", unknown>>, isDictionary = false) => {
      let bytes = 0;
      const column = { length: batch.length, data: [batch] } as unknown as Column<unknown>;
      try {
        valueChecker({ decodes: (n) => (bytes += n) })(column, isDictionary);
      } catch (e) {
        return (e as Error).message;
      }
      return bytes;
    };
    const text = { length: 2, offsets: [0, 3, 6], values: new Uint8Array(6), type: { typeId: Type.Utf8 } };
    expect(outcome(text)).toBe(6);
    // Three lists that each name both texts, although they may only share them.
    const views = { length: 3, offsets: [0, 0, 0], sizes: [2, 2, 2], children: [text], type: { typeId: Type.ListView } };
    expect(outcome(views)).toBe(18);
    expect(outcome({ ...views, length: 1, children: [{ ...text, length: 60_000_000 }] })).toMatch(/not possible/);
    expect(outcome({ ...text, length: 60_000_000 }, true)).toMatch(/not possible/);
    // Two rows that name the same 1000 bytes.
    const values = new Uint8Array(Int32Array.of(1000, 0, 0, 0, 1000, 0, 0, 0).buffer);
    expect(outcome({ length: 2, values, type: { typeId: Type.Utf8View } })).toBe(2000);
    expect(outcome({ length: 2, values: new Uint8Array(32).fill(255), type: { typeId: Type.Utf8View } })).toMatch(/not possible/);
    expect(outcome({ length: 2, children: [text], type: { typeId: Type.FixedSizeList, stride: -1 } })).toMatch(/not possible/);
    for (const type of [{ typeId: Type.RunEndEncoded }, { typeId: Type.Union }]) expect(outcome({ ...text, type })).toMatch(/not supported/);
  });

  it("refuses a file that lists one batch over and over", async () => {
    const names = Array.from({ length: 1000 }, (_, i) => `c${i}`);
    const file = ipc(tableFromArrays(Object.fromEntries(names.map((name) => [name, [1]]))), "file");
    const end = file.length - 10;
    const size = new DataView(file.buffer).getInt32(end, true);
    const footer = file.slice(end - size, end);
    const old = new DataView(footer.buffer);
    const table = old.getUint32(0, true);
    const field = (n: number) => table + old.getUint16(table - old.getInt32(table, true) + 4 + n * 2, true);
    const follow = (at: number) => at + old.getUint32(at, true);
    const block = footer.slice(follow(field(3)) + 4, follow(field(3)) + 28);
    const twin = (times: number) => {
      // A new table in front: 12 bytes that say where its fields are, the table, the list.
      const front = new Uint8Array(36 + times * 24);
      const view = new DataView(front.buffer);
      view.setUint32(0, 16, true);
      [12, 16, 0, 4, 8, 12].forEach((n, i) => view.setUint16(4 + i * 2, n, true));
      view.setInt32(16, 12, true); // back to where its fields are
      view.setUint32(20, front.length + follow(field(1)) - 20, true);
      view.setUint32(28, 32 - 28, true);
      view.setUint32(32, times, true);
      for (let i = 0; i < times; i++) front.set(block, 36 + i * 24);
      const tail = new Uint8Array(Int32Array.of(front.length + footer.length).buffer);
      return new Uint8Array([...file.subarray(0, end - size), ...front, ...footer, ...tail, ...file.subarray(end + 4)]);
    };
    checkMessages(twin(3), 1000);
    await soon(() => checkMessages(twin(5001), 1000), /not possible/);
  });

  it("refuses a dictionary that grows without end", async () => {
    // A message with a table that says what it is (2: a dictionary) and where
    // that is, and there a table that says that it adds to another.
    const message = new Uint8Array(60);
    const view = new DataView(message.buffer);
    view.setInt32(0, -1, true);
    view.setInt32(4, 52, true);
    const at = 8;
    view.setUint32(at, 16, true);
    [10, 12, 0, 4, 8].forEach((n, i) => view.setUint16(at + 4 + i * 2, n, true));
    view.setInt32(at + 16, 12, true);
    message[at + 20] = 2;
    view.setUint32(at + 24, 16, true);
    [10, 8, 0, 0, 4].forEach((n, i) => view.setUint16(at + 28 + i * 2, n, true));
    view.setInt32(at + 40, 12, true);
    message[at + 44] = 1;
    const stream = (times: number) => {
      const all = new Uint8Array(message.length * times);
      for (let i = 0; i < times; i++) all.set(message, i * message.length);
      return all;
    };
    checkMessages(stream(10_000), 1000);
    await soon(() => checkMessages(stream(10_001), 1000), /not possible/);
  });
});

describe("lists that name one text many times", () => {
  it("are held to the limit of what a file unpacks to", async () => {
    const long = "x".repeat(100_000);
    const row = new Array<string>(50).fill(long);
    const table = tableFromArrays({ source: ["a", "b"], target: ["b", "a"], tags: [row, row] });
    const links = new Blob([tableToIPC(table, {}) as Uint8Array<ArrayBuffer>]);
    expect(links.size).toBeLessThan(200_000);
    // Written as text the lists are ten million letters and the signs between them.
    const outcome = (maxUnzippedBytes: number) =>
      loadArrowGraph({ links, maxUnzippedBytes }).then(
        (g) => g.data.nodeCount,
        (e: Error) => e.message,
      );
    expect(await outcome(10_000_000)).toMatch(/links unpacks to more than 10000000 bytes/);
    expect(await outcome(11_000_000)).toBe(2);
  });
});

describe("unpackLz4", () => {
  const frame = (block: number[], packed = true) => {
    const size = [block.length % 256, (block.length >> 8) % 256, block.length >> 16, packed ? 0 : 128];
    return Uint8Array.from([4, 34, 77, 24, 0x40, 0x40, 0].concat(size, block, [0, 0, 0, 0]));
  };

  it("unpacks what is right", () => {
    expect([...unpackLz4(frame([7, 8, 9], false), 3)]).toEqual([7, 8, 9]);
    // One letter, then six times itself, then one more.
    expect([...unpackLz4(frame([0x12, 5, 1, 0, 0x10, 6]), 8)]).toEqual([5, 5, 5, 5, 5, 5, 5, 6]);
  });

  it("refuses what is not", async () => {
    await soon(() => unpackLz4(frame([0x12, 5, 2, 0, 0x10, 6]), 8)); // from before the start
    await soon(() => unpackLz4(frame([0x12, 5, 0, 0, 0x10, 6]), 8)); // from itself
    await soon(() => unpackLz4(frame([0x12, 5, 1, 0, 0x10, 6]), 7)); // more than expected
    await soon(() => unpackLz4(frame([0x12, 5, 1, 0, 0x10, 6]), 9)); // less
    await soon(() => unpackLz4(frame([0x1f, 5, 1, 0, ].concat(new Array<number>(6e6).fill(255), 1)), 100)); // a match of a billion
    await soon(() => unpackLz4(frame([0xf0, 255, 255]), 1000)); // a length that does not end
    await soon(() => unpackLz4(frame([7, 8, 9], false), 2));
    await soon(() => unpackLz4(frame([0x10, 5]).fill(0, 0, 4), 1)); // no LZ4
  });
});
