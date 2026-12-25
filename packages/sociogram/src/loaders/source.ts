// Where a loader reads from: a file, or an address to fetch.

import { checkSize } from "./options.js";

/** A `File` or `Blob`, or the address of one (text is always an address). */
export type FileSource = Blob | string | URL;

/** What `fetch` gets along with the address, such as `headers` or `credentials`. */
export type FetchOptions = Omit<RequestInit, "signal">;

export interface ReadOptions {
  maxBytes: number;
  signal: AbortSignal | undefined;
  request: FetchOptions | undefined;
}

export const isAddress = (value: unknown): value is string | URL => typeof value === "string" || value instanceof URL;

/** The bytes of the source, never more than `maxBytes`. */
export async function bytesOf(source: FileSource, what: string, { maxBytes, signal, request }: ReadOptions): Promise<Uint8Array<ArrayBuffer>> {
  if (!isAddress(source)) {
    checkSize(source, maxBytes, what);
    const bytes = await source.arrayBuffer();
    signal?.throwIfAborted();
    return new Uint8Array(bytes);
  }
  if (typeof source === "string" && /^\s*[[{]|[\r\n]/.test(source)) {
    throw new RangeError(`${what}: text is taken as an address; pass the content as new Blob([text])`);
  }
  const response = await fetch(source, signal === undefined ? { ...request } : { ...request, signal });
  const tooLarge = (): RangeError => new RangeError(`${what} is more than the ${maxBytes} bytes allowed (maxBytes)`);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${what}: the server answered ${response.status} ${response.statusText}`.trimEnd());
  }
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  // The length given may be missing, or that of the compressed file: count.
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part?.value !== undefined; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > maxBytes) {
      await reader?.cancel();
      throw tooLarge();
    }
    parts.push(part.value);
  }
  signal?.throwIfAborted();
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

/** Text of the bytes, or a `RangeError` where they are not of that encoding. */
export function decode(bytes: Uint8Array, decoder: TextDecoder, what: string, hint: string): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new RangeError(`${what} is not valid ${decoder.encoding}${hint}`);
  }
}
