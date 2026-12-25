// Unpacks LZ4 frames, as Feather files hold them. Never writes, or makes room
// for, more than the size expected, whatever the data says.

const MAGIC = 0x184d2204;
const RAW = 0x80000000;

const broken = (): never => {
  throw new RangeError("an LZ4 part of it is broken");
};

/** One block, from `at` to `end`, written to `out` from `to`; returns where it ends there. */
function block(input: Uint8Array, at: number, end: number, out: Uint8Array, to: number): number {
  const more = (length: number): number => {
    if (length !== 15) return length;
    for (let byte = 255; byte === 255; length += byte) byte = at < end ? (input[at++] as number) : broken();
    return length;
  };
  while (at < end) {
    const token = input[at++] as number;
    const literals = more(token >> 4);
    if (at + literals > end || to + literals > out.length) broken();
    out.set(input.subarray(at, at + literals), to);
    at += literals;
    to += literals;
    if (at === end) break; // the last part has no match
    const offset = (input[at] as number) | ((input[at + 1] ?? 0) << 8);
    at += 2;
    const length = more(token & 15) + 4;
    if (offset === 0 || offset > to || to + length > out.length) broken();
    // Byte by byte: a match may run into what it writes.
    for (let i = 0; i < length; i++, to++) out[to] = out[to - offset] as number;
  }
  return to;
}

export function unpackLz4(input: Uint8Array, outputLength: number): Uint8Array {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const out = new Uint8Array(outputLength);
  if (view.getUint32(0, true) !== MAGIC) broken();
  const flags = view.getUint8(4);
  // Magic, flags, block size and header checksum; the size and dictionary may follow.
  let at = 7 + (flags & 8 ? 8 : 0) + (flags & 1 ? 4 : 0);
  let to = 0;
  for (;;) {
    const size = view.getUint32(at, true);
    at += 4;
    if (size === 0) break;
    const length = size & ~RAW;
    const end = at + length;
    if (length < 0 || end > input.length) broken();
    if (size >= RAW) {
      if (to + length > out.length) broken();
      out.set(input.subarray(at, end), to);
      to += length;
    } else to = block(input, at, end, out, to);
    at = end + (flags & 16 ? 4 : 0);
  }
  if (to !== outputLength) broken();
  return out;
}
