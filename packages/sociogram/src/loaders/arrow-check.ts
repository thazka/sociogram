// The Arrow reader trusts every length a file gives: one wrong byte can ask it
// for billions of values, which takes the page down. This looks first.

import { Type, type Batch, type Column } from "@uwdata/flechette";
import { footerOf } from "./arrow-order.js";
import { MAX_CELLS } from "./json-table.js";

/** What a field of a FlatBuffers table points to: a table, a list of tables, or a list of items of some bytes. */
type Kind = { table: string } | { tables: string } | { bytes: number };

const META: Kind = { tables: "KeyValue" };
const TEXT: Kind = { bytes: 1 };
/** The fields that point somewhere, by position (Arrow's Schema.fbs, Message.fbs and File.fbs). */
const FIELDS: Record<string, Record<number, Kind>> = {
  Footer: { 1: { table: "Schema" }, 2: { bytes: 24 }, 3: { bytes: 24 }, 4: META },
  Schema: { 1: { tables: "Field" }, 2: META, 3: { bytes: 8 } },
  Field: { 0: TEXT, 4: { table: "Dictionary" }, 5: { tables: "Field" }, 6: META },
  Dictionary: { 1: { table: "Plain" } },
  KeyValue: { 0: TEXT, 1: TEXT },
  Message: { 4: META },
  RecordBatch: { 1: { bytes: 16 }, 2: { bytes: 16 }, 3: { table: "Plain" }, 4: { bytes: 8 } },
  DictionaryBatch: { 1: { table: "RecordBatch" } },
  Decimal: {},
  Union: { 1: { bytes: 4 } },
  Timestamp: { 1: TEXT },
  Plain: {},
};
const TYPES: Record<number, string> = { 7: "Decimal", 10: "Timestamp", 14: "Union" };
const HEADERS: Record<number, string> = { 1: "Schema", 2: "DictionaryBatch", 3: "RecordBatch" };
/** Tables may share parts, so few bytes could describe endless ones. */
const MAX_TABLES = 1_000_000;
/** Batches times fields: a file may list one small batch over and over. */
const MAX_PIECES = 5_000_000;
/** The reader makes a list again for each batch that adds to it. */
const MAX_ADDITIONS = 10_000;
/** The reader works out 10 to this power. */
const MAX_SCALE = 1000;

const broken = (): never => {
  throw new RangeError("a length in it is not possible");
};

/** Reads outside the view throw a `RangeError` by themselves. */
class Checker {
  #tables = 0;
  #fields = 0;
  #batches = 0;
  #additions = 0;
  constructor(readonly maxRows: number) {}

  /** Where field `field` of the table at `table` is, if it is there. */
  #field(view: DataView, table: number, field: number): number | undefined {
    const slots = table - view.getInt32(table, true);
    const slot = 4 + field * 2;
    const at = slot < view.getUint16(slots, true) ? view.getUint16(slots + slot, true) : 0;
    return at === 0 ? undefined : table + at;
  }

  table(view: DataView, table: number, name: string, inDictionary = false): void {
    if (++this.#tables > MAX_TABLES) broken();
    const follow = (at: number): number => at + view.getUint32(at, true);
    for (const [field, kind] of Object.entries(FIELDS[name] ?? {})) {
      const at = this.#field(view, table, Number(field));
      if (at === undefined) continue;
      const target = follow(at);
      if ("table" in kind) {
        this.table(view, target, kind.table, inDictionary || name === "DictionaryBatch");
        continue;
      }
      const count = view.getUint32(target, true);
      if (target + 4 + count * ("bytes" in kind ? kind.bytes : 4) > view.byteLength) broken();
      if ("tables" in kind) for (let i = 0; i < count; i++) this.table(view, follow(target + 4 + i * 4), kind.tables);
    }
    if (name === "Decimal") {
      const scale = this.#field(view, table, 1);
      if (scale !== undefined && Math.abs(view.getInt32(scale, true)) > MAX_SCALE) broken();
    }
    if (name === "DictionaryBatch") {
      const adds = this.#field(view, table, 2);
      if (adds !== undefined && view.getUint8(adds) !== 0 && ++this.#additions > MAX_ADDITIONS) broken();
    }
    if (name === "RecordBatch" && ++this.#batches * this.#fields > MAX_PIECES) broken();
    if (name === "Field") {
      this.#fields++;
      const [type, at] = [this.#field(view, table, 2), this.#field(view, table, 3)];
      if (type !== undefined && at !== undefined) this.table(view, follow(at), TYPES[view.getUint8(type)] ?? "Plain");
    }
    if (name === "RecordBatch") this.#lengths(view, table, inDictionary ? this.maxRows : MAX_CELLS);
  }

  /** The values of each column, and the buffers of those that have any number of them. */
  #lengths(view: DataView, table: number, most: number): void {
    const list = (field: number): [number, number] => {
      const at = this.#field(view, table, field);
      const target = at === undefined ? 0 : at + view.getUint32(at, true);
      return at === undefined ? [0, 0] : [target + 4, view.getUint32(target, true)];
    };
    const [nodes, count] = list(1);
    for (let i = 0; i < count; i++) {
      const length = Number(view.getBigInt64(nodes + i * 16, true));
      if (!(length >= 0 && length <= most)) broken();
    }
    const [counts, columns] = list(4);
    let buffers = 0;
    for (let i = 0; i < columns; i++) {
      const n = Number(view.getBigInt64(counts + i * 8, true));
      buffers += n;
      if (n < 0 || buffers > list(2)[1]) broken();
    }
  }

  /** The message at `at`; returns where the next one starts, `undefined` after the last. */
  message(bytes: Uint8Array, at: number): number | undefined {
    if (at + 4 > bytes.length) return undefined;
    const all = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let head = at + 4;
    let length = all.getInt32(at, true);
    if (length === -1) {
      if (head + 4 > bytes.length) return undefined;
      length = all.getInt32(head, true);
      head += 4;
    }
    if (length === 0) return undefined;
    if (length < 0 || head + length > bytes.length) throw new RangeError("it is cut off, or no Arrow data");
    const view = new DataView(bytes.buffer, bytes.byteOffset + head, length);
    const table = view.getUint32(0, true);
    this.table(view, table, "Message");
    const [type, content, size] = [this.#field(view, table, 1), this.#field(view, table, 2), this.#field(view, table, 3)];
    const name = type === undefined ? undefined : HEADERS[view.getUint8(type)];
    if (name !== undefined && content !== undefined) this.table(view, content + view.getUint32(content, true), name);
    const body = size === undefined ? 0 : Number(view.getBigInt64(size, true));
    if (body < 0) broken();
    return head + length + body;
  }
}

/** Throws a `RangeError` if a length in the description of the data cannot be. */
export function checkMessages(bytes: Uint8Array, maxRows: number): void {
  const checker = new Checker(maxRows);
  const footer = footerOf(bytes);
  if (footer === undefined) {
    for (let at: number | undefined = 0; at !== undefined; ) at = checker.message(bytes, at);
    return;
  }
  checker.table(footer.view, footer.table, "Footer");
  for (const block of [...footer.dictionaries, ...footer.records]) checker.message(bytes, block.start);
}

/** One long text can be named by any number of rows, so what comes out is counted, not what is in the file. */
export interface ValueLimits {
  /** Called with the bytes of the texts in every column. */
  decodes(bytes: number): void;
}

/**
 * Returns a function that throws a `RangeError` if a list or text in a column
 * reaches outside its values, or if the columns it got have too much together.
 */
export function valueChecker({ decodes }: ValueLimits): (column: Column<unknown>, isDictionary?: boolean) => void {
  let cells = 0;
  const inside = (length: number, times: number): void => {
    cells += length * times;
    if (!(length >= 0 && cells <= MAX_CELLS)) broken();
  };

  /** Lengths of texts that are named one by one, inside their row or anywhere in the file. */
  const viewed = ({ length, values }: Batch<unknown>): number => {
    const { buffer, byteOffset, byteLength } = values as Uint8Array;
    const view = new DataView(buffer, byteOffset, byteLength);
    let total = 0;
    for (let i = 0; i < length; i++) {
      const size = view.getInt32(i * 16, true);
      total += size >= 0 ? size : broken();
    }
    return total;
  };

  /** `times`: how often the lists around it may name the same values. */
  const visit = (batch: Batch<unknown>, times: number): void => {
    const { length, offsets, sizes, values, children, type } = batch;
    const inner = children?.[0]?.length ?? values?.length ?? 0;
    let repeated = 1;
    if (type.typeId === Type.RunEndEncoded || (type.typeId === Type.Union && offsets)) {
      throw new RangeError("columns with a dense union or run-end encoding are not supported");
    }
    if (type.typeId === Type.FixedSizeList) {
      const { stride } = type as { stride: number };
      if (!(stride >= 0 && stride * length <= inner)) broken();
    } else if (offsets) {
      let last = 0;
      let total = 0;
      for (let i = 0; i < (sizes ? length : length && length + 1); i++) {
        const start = Number(offsets[i]);
        const count = sizes ? Number(sizes[i]) : 0;
        total += count;
        if (!(start >= last && count >= 0 && start + count <= inner)) broken();
        if (!sizes) last = start;
      }
      if (total > inner) repeated = total / inner;
      if (!children?.length) decodes(last * times);
    } else if (type.typeId === Type.Utf8View || type.typeId === Type.BinaryView) decodes(viewed(batch) * times);
    for (const child of children ?? []) {
      inside(child.length, times * repeated);
      visit(child, times * repeated);
    }
  };

  return (column, isDictionary = false) => {
    if (isDictionary) inside(column.length, 1);
    for (const batch of column.data) visit(batch, 1);
  };
}
