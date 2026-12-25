// `sociogram/loaders/arrow`: a graph from Arrow (Feather) files and streams.
// Needs `@uwdata/flechette`.

import { Column, CompressionType, getCompressionCodec, setCompressionCodec, tableFromIPC, type Codec, type Table } from "@uwdata/flechette";
import { checkMessages, valueChecker } from "./arrow-check.js";
import { dictionariesFirst } from "./arrow-order.js";
import { loadColumnar, reading, type Decompress, type LoadColumnarInput, type RawColumn, type ReadColumns } from "./columnar.js";
import { unpackLz4 } from "./lz4.js";
import type { LoadedGraph } from "./types.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";
export type { Decompress } from "./columnar.js";

export interface LoadArrowInput extends LoadColumnarInput {
  /**
   * How to unpack files packed with ZSTD: `compressors` of the package
   * `hyparquet-compressors` can. LZ4, usual for Feather files, needs nothing.
   */
  compressors?: { readonly ZSTD?: Decompress | undefined };
}

const FORMAT = "an Arrow";
const CODECS = ["LZ4_FRAME", "ZSTD"] as const;

type CheckColumn = ReturnType<typeof valueChecker>;

/**
 * Open a file with these compressors. The reader has one registry for the whole
 * page, so it gets them for this (synchronous) call only. The same goes for a
 * look at each dictionary: the reader writes it out in full while it opens the
 * file, before anyone can see it.
 */
function open(bytes: Uint8Array, given: LoadArrowInput["compressors"], what: string, unpacks: (bytes: number) => void, check: CheckColumn): Table {
  const before = CODECS.map((name) => getCompressionCodec(CompressionType[name]));
  const register = (name: (typeof CODECS)[number], codec: Codec | null) => setCompressionCodec(CompressionType[name], codec as Codec);
  CODECS.forEach((name, i) => {
    const unpack = name === "LZ4_FRAME" ? unpackLz4 : (given?.ZSTD ?? before[i]?.decode);
    register(name, {
      encode: (data) => data,
      decode(data, outputLength) {
        if (unpack === undefined) throw new Error(`it is packed with ${name}; pass \`compressors\` from the package hyparquet-compressors`);
        unpacks(outputLength);
        const out = unpack(data, outputLength);
        if (out.length !== outputLength) throw new Error(`a piece of ${what} unpacks to another size than the file says`);
        // The reader needs its bytes to start at a multiple of 8.
        return out.byteOffset % 8 === 0 ? out : out.slice();
      },
    });
  });
  const { cache } = Column.prototype;
  const checked = new WeakSet<Column<unknown>>();
  Column.prototype.cache = function (this: Column<unknown>) {
    if (!checked.has(this)) check(this, true);
    checked.add(this);
    return cache.call(this);
  };
  try {
    return tableFromIPC(dictionariesFirst(bytes), { useBigInt: true, useDate: true });
  } finally {
    Column.prototype.cache = cache;
    CODECS.forEach((name, i) => register(name, before[i] ?? null));
  }
}

const readArrow =
  (given: LoadArrowInput["compressors"]): ReadColumns =>
  async (bytes, { what, maxRows, allow, unpacks, decodes, pause }) => {
    const check = valueChecker({ decodes });
    const table = await reading(what, FORMAT, () => {
      checkMessages(bytes, maxRows);
      return open(bytes, given, what, unpacks, check);
    });
    if (table.numCols === 0) throw new RangeError(`${what} cannot be read as an Arrow file: it has no columns`);
    allow(table.numRows, table.numCols);
    await reading(what, FORMAT, () => table.children.forEach((column) => check(column)));
    const columns: RawColumn[] = [];
    for (const [at, name] of table.names.entries()) {
      await pause();
      columns.push({ name, values: await reading(what, FORMAT, () => table.getChildAt(at).toArray()) });
    }
    return { length: table.numRows, columns };
  };

/**
 * Read a graph from Arrow files (IPC file or stream, Feather version 2). Rows
 * that cannot be used are left out and counted in `report`. Rejects with a
 * `RangeError` for bad input, and with an `Error` when an address cannot be read.
 */
export function loadArrowGraph(input: LoadArrowInput): Promise<LoadedGraph> {
  return loadColumnar(input, "loadArrowGraph", readArrow(input?.compressors));
}
