// An .xlsx file is a zip archive, and a small one can unpack to gigabytes. The
// reader unpacks all of it, into buffers of the sizes the archive's directory
// declares, so those sizes are checked first.

const END = 0x06054b50;
const ENTRY = 0x02014b50;

/**
 * The declared size of everything in the archive; `undefined` if this is not a
 * zip archive; `Infinity` for one whose sizes cannot be told (ZIP64).
 */
export function unzippedBytes(data: DataView): number | undefined {
  let end = data.byteLength - 22;
  const stop = Math.max(0, end - 0xffff);
  while (end >= stop && data.getUint32(end, true) !== END) end--;
  if (end < stop) return undefined;
  const entries = data.getUint16(end + 8, true);
  let at = data.getUint32(end + 16, true);
  if (entries === 0xffff || at === 0xffffffff) return Number.POSITIVE_INFINITY;
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (at + 46 > data.byteLength || data.getUint32(at, true) !== ENTRY) return undefined;
    const size = data.getUint32(at + 24, true);
    if (size === 0xffffffff) return Number.POSITIVE_INFINITY;
    total += size;
    at += 46 + data.getUint16(at + 28, true) + data.getUint16(at + 30, true) + data.getUint16(at + 32, true);
  }
  return total;
}
