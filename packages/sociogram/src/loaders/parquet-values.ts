// The values in a Parquet page, looked at before the reader decodes them: it
// repeats a value as often as the page says, whatever room there is for it.

import { broken as brokenThing } from "./parquet-thrift.js";

const broken = (): never => brokenThing("a value in a page");

/** Writers may fill up the last run, DuckDB to 256 values; more than this over what is needed is refused. */
const PADDING = 1023;

/** Bits every value takes at least when it is written out in full. */
const BITS: { readonly [type: string]: number } = { BOOLEAN: 1, INT32: 32, INT64: 64, INT96: 96, FLOAT: 32, DOUBLE: 64, BYTE_ARRAY: 32 };

export const PLAIN = 0;
export const PLAIN_DICTIONARY = 2;
export const RLE = 3;
export const DELTA_BINARY = 5;
export const DELTA_LENGTH = 6;
export const DELTA_BYTES = 7;
export const RLE_DICTIONARY = 8;
export const BYTE_STREAM_SPLIT = 9;

export interface ValueType {
  type: string;
  /** Of `FIXED_LEN_BYTE_ARRAY`. */
  length: number;
  /** The most bytes one value may have. */
  longest: number;
}

export class Values {
  readonly view: DataView;
  constructor(
    readonly bytes: Uint8Array,
    public at = 0,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get left(): number {
    return this.view.byteLength - this.at;
  }

  #varint(bytes: number): number {
    let value = 0;
    for (let i = 0, scale = 1; i < bytes; i++, scale *= 128) {
      const byte = this.view.getUint8(this.at++);
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
    return broken();
  }

  #int(): number {
    const value = this.#varint(5);
    return value < 2 ** 31 ? value : broken();
  }

  /** Checks `count` run-length encoded numbers of `width` bits; returns how many are `wanted`. */
  runs(width: number, count: number, wanted = -1): number {
    if (width > 32) broken();
    let found = 0;
    for (let seen = 0; seen < count; ) {
      const left = count - seen;
      const header = this.#int();
      if (header % 2 === 0) {
        const times = header / 2;
        // Nobody fills up these: they are as short for any number.
        if (times > left) broken();
        let value = 0;
        for (let i = 0; i < width; i += 8) value += this.view.getUint8(this.at++) * 2 ** i;
        if (value === wanted) found += Math.min(times, left);
        seen += times;
      } else {
        const groups = (header - 1) / 2;
        if (groups * 8 > left + PADDING || groups * width > this.left) broken();
        if (wanted >= 0) found += this.#packed(width, Math.min(groups * 8, left), wanted);
        // The reader takes a byte even for nothing.
        this.at += Math.max(groups * width, 1);
        seen += groups * 8;
      }
    }
    return found;
  }

  #packed(width: number, count: number, wanted: number): number {
    let found = 0;
    for (let i = 0, bit = this.at * 8; i < count; i++, bit += width) {
      const value = this.#bits(bit, width);
      if (value === wanted) found++;
    }
    return found;
  }

  #bits(bit: number, width: number): number {
    let value = 0;
    for (let have = 0; have < width; ) {
      const from = (bit + have) % 8;
      const take = Math.min(8 - from, width - have);
      value += ((this.view.getUint8(Math.floor((bit + have) / 8)) >> from) & ((1 << take) - 1)) * 2 ** have;
      have += take;
    }
    return value;
  }

  /** Runs with their size in front, as they are in old pages. */
  sizedRuns(width: number, count: number, wanted?: number): number {
    const size = this.view.getUint32(this.at, true);
    this.at += 4;
    const end = this.at + size;
    if (size > this.left) broken();
    const found = this.runs(width, count, wanted);
    this.at = end;
    return found;
  }

  #zigzag(): number {
    const n = this.#varint(10);
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
  }

  /** Checks numbers stored as differences. */
  deltas(count: number, out?: Int32Array): void {
    const block = this.#int();
    const parts = this.#int();
    this.#varint(5); // the count, which the reader does not use
    const each = block / parts;
    if (!(each > 0 && each % 8 === 0)) broken();
    // Beyond this the sums below would be rounded; no length comes near.
    const exact = (n: number): number => (out === undefined || Math.abs(n) <= 2 ** 32 ? n : broken());
    let value = exact(this.#zigzag()) | 0;
    if (out !== undefined && count > 0) out[0] = value;
    for (let seen = 1; seen < count; ) {
      const least = exact(this.#zigzag());
      const widths = this.at;
      this.at += parts;
      for (let i = 0; i < parts && seen < count; i++) {
        const width = this.view.getUint8(widths + i);
        if (width > (out === undefined ? 64 : 33)) broken();
        if (out !== undefined) {
          for (let k = 0; k < Math.min(each, count - seen); k++) {
            value = (value + least + this.#bits(this.at * 8 + k * width, width)) | 0;
            out[seen + k] = value;
          }
        }
        this.at += (each * width) / 8;
        seen += each;
      }
    }
  }

  /** The lengths of the values of a page. */
  #lengths(count: number): Int32Array {
    const lengths = new Int32Array(count);
    this.deltas(count, lengths);
    return lengths;
  }

  /** Checks `count` values of a page or dictionary. `repeats` gets the bytes that are there again. */
  check(encoding: number, count: number, { type, length, longest }: ValueType, repeats: (bytes: number) => void): void {
    if (count === 0) return;
    if (encoding === PLAIN || encoding === BYTE_STREAM_SPLIT) {
      const bits = type === "FIXED_LEN_BYTE_ARRAY" ? length * 8 : BITS[type];
      if (bits === undefined || !(bits > 0 && count * bits <= this.left * 8 && length <= longest)) broken();
      if (type !== "BYTE_ARRAY" || longest === Infinity) return;
      for (let i = 0; i < count; i++) {
        const size = this.view.getUint32(this.at, true);
        if (size > longest) broken();
        this.at += 4 + size;
      }
    } else if (encoding === DELTA_BINARY) this.deltas(count);
    else if (encoding === DELTA_LENGTH) {
      if (!this.#lengths(count).every((n) => n >= 0 && n <= longest)) broken();
    } else if (encoding === DELTA_BYTES) {
      const shared = this.#lengths(count);
      const own = this.#lengths(count);
      let before = 0;
      for (let i = 0; i < count; i++) {
        const [start, rest] = [shared[i] as number, own[i] as number];
        if (!(start >= 0 && start <= before && rest >= 0 && start + rest <= longest)) broken();
        before = start + rest;
        if (start > 0) repeats(before);
      }
    } else brokenThing(`an encoding of a page (${encoding})`);
  }
}
