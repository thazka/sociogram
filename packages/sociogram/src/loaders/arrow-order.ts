// An Arrow file may store the values of a category column (a dictionary) after
// the rows that use them, as Polars does. The reader looks for them before.

interface Block {
  /** Where the footer says where the block starts. */
  entry: number;
  start: number;
  end: number;
}

/** "ARROW1" */
const MAGIC = [65, 82, 82, 79, 87, 49];
/** The blocks listed in a field of the footer (a FlatBuffers table). */
function blocks(view: DataView, table: number, field: number): Block[] {
  const slots = table - view.getInt32(table, true);
  const slot = 4 + field * 2;
  const at = slot < view.getUint16(slots, true) ? view.getUint16(slots + slot, true) : 0;
  if (at === 0) return [];
  const list = table + at + view.getUint32(table + at, true);
  const count = view.getUint32(list, true);
  if (list + 4 + count * 24 > view.byteLength) throw new RangeError("its footer is broken");
  const found: Block[] = [];
  for (let i = 0; i < count; i++) {
    const block = list + 4 + i * 24;
    const start = Number(view.getBigInt64(block, true));
    found.push({ entry: block, start, end: start + view.getInt32(block + 8, true) + Number(view.getBigInt64(block + 16, true)) });
  }
  return found;
}

export interface Footer {
  view: DataView;
  /** Where the footer starts, and where its FlatBuffers table is. */
  start: number;
  table: number;
  dictionaries: Block[];
  records: Block[];
}

/** The footer of a file; `undefined` for a stream, which has none. */
export function footerOf(bytes: Uint8Array): Footer | undefined {
  if (!MAGIC.every((byte, i) => bytes[i] === byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tail = bytes.length - MAGIC.length - 4;
  const start = tail - view.getInt32(tail, true);
  const table = start + view.getUint32(start, true);
  return { view, start, table, dictionaries: blocks(view, table, 2), records: blocks(view, table, 3) };
}

/**
 * The bytes as the reader wants them: as they are, or a copy of the file with
 * its dictionaries first. Throws a `RangeError` where the footer is broken.
 */
export function dictionariesFirst(bytes: Uint8Array): Uint8Array {
  const footer = footerOf(bytes);
  if (footer === undefined) return bytes;
  const { dictionaries, records } = footer;
  const first = records.reduce((least, r) => Math.min(least, r.start), Number.POSITIVE_INFINITY);
  if (!dictionaries.some((d) => d.start > first)) return bytes;

  // In a file dictionaries are never replaced, so all may come before all rows.
  const ordered = [...dictionaries, ...records];
  const start = ordered.reduce((least, b) => Math.min(least, b.start), first);
  let to = start;
  for (const block of ordered) to += block.end - block.start;
  // Blocks that overlap could make the copy far larger than the file.
  if (to > footer.start) throw new RangeError("the blocks in its footer overlap");
  const copy = bytes.slice();
  const footerOfCopy = new DataView(copy.buffer);
  to = start;
  for (const block of ordered) {
    copy.set(bytes.subarray(block.start, block.end), to);
    footerOfCopy.setBigInt64(block.entry, BigInt(to), true);
    to += block.end - block.start;
  }
  return copy;
}
