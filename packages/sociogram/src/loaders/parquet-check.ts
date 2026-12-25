// The Parquet reader trusts what a file says: one wrong byte can ask it for
// billions of values, which holds the page for minutes. This looks first, at
// the pages as the reader will read them.

import type { ColumnMetaData, SchemaTree } from "hyparquet";
import { MAX_CELLS } from "./json-table.js";
import { broken, Thrift } from "./parquet-thrift.js";
import { PLAIN, PLAIN_DICTIONARY, RLE, RLE_DICTIONARY, Values, type ValueType } from "./parquet-values.js";

/** Longer decimals than any tool writes; the reader takes the square of the length to read one. */
const MAX_DECIMAL_BYTES = 64;
/** Deeper lists in lists than any table has. */
const MAX_PATH = 64;

const DATA = 0;
const DICTIONARY = 2;
const DATA_V2 = 3;

/** Unpacks a page with the codec of its column. */
export type Unpack = (bytes: Uint8Array, length: number) => Uint8Array;

/** Called with the unpacked size of every page, before it is unpacked. */
type Unpacks = (bytes: number) => void;

/** A number the reader also takes for one. */
export function integer(value: unknown): number {
  const n = typeof value === "bigint" || typeof value === "number" ? Number(value) : -1;
  return Number.isSafeInteger(n) && n >= 0 ? n : broken();
}

const bitsFor = (n: number): number => 32 - Math.clz32(n);

function typeOf(column: ColumnMetaData, { element }: SchemaTree): ValueType {
  const decimal = element.converted_type === "DECIMAL" || element.logical_type?.type === "DECIMAL";
  return {
    type: String(column.type),
    length: element.type_length === undefined ? 0 : integer(element.type_length),
    longest: decimal ? MAX_DECIMAL_BYTES : Infinity,
  };
}

type CheckChunk = (column: ColumnMetaData, path: readonly SchemaTree[], rows: number, unpack: Unpack) => void;

/**
 * Returns a function that throws a `RangeError` if the pages of a column in one
 * row group ask for more than they have, or if the ones it got hold too many
 * values together. `path` leads from the root of the schema to the column.
 */
export function chunkChecker(file: ArrayBuffer, unpacks: Unpacks): CheckChunk {
  let cells = 0;
  return (column, path, rows, unpack) => {
    cells += checkChunk(file, column, path, rows, unpack, unpacks);
    if (cells > MAX_CELLS) broken("the number of values");
  };
}

/** Returns how many values the pages hold. */
function checkChunk(file: ArrayBuffer, column: ColumnMetaData, path: readonly SchemaTree[], rows: number, unpack: Unpack, unpacks: Unpacks): number {
  if (path.length > MAX_PATH) broken("the depth of a column");
  const leaf = path[path.length - 1] as SchemaTree;
  const type = typeOf(column, leaf);
  // How deep lists and missing values go; the root is always there.
  const maxRepeat = path.filter((p) => p.element.repetition_type === "REPEATED").length;
  const maxDefined = path.slice(1).filter((p) => p.element.repetition_type !== "REQUIRED").length;
  const flat = path.length === 2 && leaf.element.repetition_type !== "REPEATED" && leaf.children.length === 0;

  /** Checks the levels at the start of a page; returns how many values are there. */
  const present = (values: Values, count: number, sizes?: readonly [repeat: number, defined: number]): number => {
    const levels = (max: number, start: number): number => {
      if (max === 0) return count;
      if (sizes === undefined) return values.sizedRuns(bitsFor(max), count, max);
      values.at = start;
      return values.runs(bitsFor(max), count, max);
    };
    levels(maxRepeat, 0);
    return levels(maxDefined, sizes?.[0] ?? 0);
  };

  const page = (bytes: Uint8Array, header: Thrift, count: number, unpacked: number, v2: boolean): void => {
    const encoding = header.need(v2 ? "8.4" : "5.2");
    let values: Values;
    let there: number;
    if (v2) {
      const sizes = [header.need("8.6"), header.need("8.5")] as const;
      const levels = sizes[0] + sizes[1];
      const nulls = header.need("8.2");
      header.need("8.3");
      if (levels > bytes.length || levels > unpacked || nulls > count) broken();
      there = present(new Values(bytes), count, sizes);
      if (flat || maxDefined === 0) there = count - nulls;
      const body = bytes.subarray(levels);
      const packed = header.numbers.get("8.7") !== false && unpacked > levels;
      values = new Values(packed ? unpack(body, unpacked - levels) : body);
    } else {
      values = new Values(unpack(bytes, unpacked));
      there = present(values, count);
    }

    const dictionary = encoding === PLAIN_DICTIONARY || encoding === RLE_DICTIONARY;
    if (v2 ? encoding === RLE : (dictionary || encoding === RLE) && type.type === "BOOLEAN") values.sizedRuns(1, there);
    else if (dictionary || encoding === RLE) {
      const width = values.view.getUint8(values.at++);
      // Old pages have nothing more when there is one value to choose from.
      if (v2 || width > 0) values.runs(width, there);
    } else values.check(encoding, there, type, unpacks);
  };

  const start = integer(column.dictionary_page_offset || column.data_page_offset);
  const view = new DataView(file, start, integer(column.total_compressed_size));
  const most = flat ? rows : MAX_CELLS;
  let total = 0;
  // As the reader does: flat columns end with their rows, others with their bytes.
  for (let at = 0; at < view.byteLength - 1 && (!flat || total < rows); ) {
    const header = new Thrift(view, at, false);
    const [kind, unpacked, packed] = [header.need("1"), header.need("2"), header.need("3")];
    if (header.at + packed > view.byteLength) broken();
    unpacks(unpacked);
    const bytes = new Uint8Array(file, start + header.at, packed);
    if (kind === DICTIONARY) {
      new Values(unpack(bytes, unpacked)).check(PLAIN, header.need("7.1"), type, unpacks);
    } else if (kind === DATA || kind === DATA_V2) {
      const count = header.need(kind === DATA ? "5.1" : "8.1");
      total += count;
      if (total > most) broken();
      page(bytes, header, count, unpacked, kind === DATA_V2);
    } else broken();
    at = header.at + packed;
  }
  return total;
}
