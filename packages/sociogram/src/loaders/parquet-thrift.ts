// Reads Thrift's compact protocol, in which Parquet keeps its headers and
// footer, only to look at the numbers in it before the reader does. Whatever is
// read here is refused if the reader could take it for something else.

export const broken = (what = "a header"): never => {
  throw new RangeError(`${what} is not possible`);
};

const MAX_FIELD = 32_767;

export class Thrift {
  /** By the path of their field, such as `5.1`. `NaN` for what is no number. */
  readonly numbers = new Map<string, number | boolean>();
  /** From where to where the struct at the path `cut` goes, each time it is there. */
  readonly cuts: [start: number, end: number][] = [];

  /** Reads one struct at `at`, which is left behind it. Only the footer has `lists`, in which a path comes back. */
  constructor(
    readonly view: DataView,
    public at: number,
    readonly lists: boolean,
    readonly cut?: string,
  ) {
    this.#struct("");
    if (this.at > view.byteLength) broken();
  }

  /** A number that has to be there: the reader reads on elsewhere without it. */
  need(field: string): number {
    const value = this.numbers.get(field);
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : broken();
  }

  #varint(): number {
    let value = 0;
    for (let i = 0, scale = 1; i < 10; i++, scale *= 128) {
      const byte = this.view.getUint8(this.at++);
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
    return broken();
  }

  #zigzag(): number {
    const n = this.#varint();
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
  }

  /** A length that fits in what is left. */
  #length(): number {
    const length = this.#varint();
    return length <= this.view.byteLength - this.at ? length : broken();
  }

  /** Too many in one another throw a `RangeError` by themselves. */
  #struct(path: string): void {
    const start = this.at;
    let field = 0;
    for (;;) {
      const byte = this.view.getUint8(this.at++);
      if (byte === 0) break;
      const step = byte >> 4;
      field = step === 0 ? this.#zigzag() : field + step;
      if (!(field >= 0 && field <= MAX_FIELD)) broken();
      this.#value(byte & 15, `${path}${field}`, false);
    }
    if (path === `${this.cut}.`) this.cuts.push([start, this.at]);
  }

  #value(type: number, path: string, inList: boolean): void {
    let value: number | boolean = Number.NaN;
    if (type === 1 || type === 2) {
      if (inList) this.at++;
      else value = type === 1; // in the type itself
    } else if (type === 3) value = this.view.getInt8(this.at++);
    else if (type >= 4 && type <= 6) {
      value = this.#zigzag();
      if (type < 6 && !(value >= -(2 ** 31) && value < 2 ** 31)) broken();
    } else if (type === 7) this.at += 8;
    else if (type === 8) {
      const length = this.#length();
      this.at += length;
    } else if (type === 9) {
      const byte = this.view.getUint8(this.at++);
      const length = byte >> 4 === 15 ? this.#length() : byte >> 4;
      for (let i = 0; i < length; i++) this.#value(byte & 15, path, true);
    } else if (type === 12) this.#struct(`${path}.`);
    else broken();
    // The last of two would count for some and the first for others.
    if (!this.lists && this.numbers.has(path)) broken();
    this.numbers.set(path, value);
  }
}

const MAGIC = 0x31524150; // PAR1
/** Of a column chunk, in the row groups of the footer. */
const STATISTICS = "4.1.3.12";

/**
 * The footer of a Parquet file as a file of its own, without the statistics of
 * its columns: the reader would work them out, which one long decimal can make
 * take minutes, and nothing here needs them.
 */
export function footerOf(file: ArrayBuffer): ArrayBuffer {
  const view = new DataView(file);
  const size = view.byteLength < 12 || view.getUint32(view.byteLength - 4, true) !== MAGIC ? 0 : view.getUint32(view.byteLength - 8, true);
  const start = view.byteLength - 8 - size;
  if (size === 0 || start < 0) return file; // the reader says what is wrong
  const { cuts } = new Thrift(new DataView(file, start, size), 0, true, STATISTICS);
  const from = new Uint8Array(file, start, size);
  const out = new Uint8Array(size + 8);
  let to = 0;
  let at = 0;
  const copy = (end: number): void => {
    out.set(from.subarray(at, end), to);
    to += end - at;
  };
  for (const [first, end] of cuts) {
    copy(first);
    at = end - 1; // keeps the byte that ends the struct
  }
  copy(size);
  const tail = new DataView(out.buffer, to, 8);
  tail.setUint32(0, to, true);
  tail.setUint32(4, MAGIC, true);
  return out.buffer.slice(0, to + 8);
}
