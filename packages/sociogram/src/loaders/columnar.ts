// What the loaders of column formats (Parquet, Arrow) share.

import type { Cell, ColumnTable } from "./columns.js";
import { buildGraph, checkBuildOptions } from "./graph.js";
import { cellOf, MAX_CELLS, MAX_COLUMNS, MAX_DEPTH, toText } from "./json-table.js";
import { DEFAULT_MAX_ROWS, knownKeys, limit, pacer, type Pause } from "./options.js";
import { bytesOf, type FetchOptions, type FileSource } from "./source.js";
import type { LoadedGraph, LoadOptions } from "./types.js";

const KEYS = ["links", "nodes", "columns", "compressors", "maxBytes", "maxUnzippedBytes", "maxRows", "request", "signal"];
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_UNZIPPED = 500 * 1024 * 1024;

/** Unpacks one piece; the file says that `outputLength` bytes come out. */
export type Decompress = (input: Uint8Array, outputLength: number) => Uint8Array;

export interface LoadColumnarInput extends Omit<LoadOptions, "decimal"> {
  /** One row per link. */
  links: FileSource;
  /** One row per node. Without it the nodes are the IDs in `links`. */
  nodes?: FileSource;
  /** Largest size of what one file unpacks to, in bytes. Default 500 MB. */
  maxUnzippedBytes?: number;
  /** For addresses: `headers`, `credentials` and so on, as `fetch` takes them. */
  request?: FetchOptions;
}

/** A column as the file has it. */
export interface RawColumn {
  name: string;
  values: ArrayLike<unknown>;
}

/** Thrown by us from inside a reader: passed on as it is. */
class Refusal extends RangeError {}

/** What a format reads with, and is held to. */
export interface ReadContext {
  what: "nodes" | "links";
  maxRows: number;
  /** Throws if a table of this size is not allowed. Call it before reading values. */
  allow(rows: number, columns: number): void;
  /** Throws once the pieces unpacked so far are too large together. Call it before unpacking each. */
  unpacks(bytes: number): void;
  /** The same for texts, where a file can name one more than once. Call it before reading them. */
  decodes(bytes: number): void;
  pause: Pause;
}

export type ReadColumns = (bytes: Uint8Array<ArrayBuffer>, context: ReadContext) => Promise<{ length: number; columns: RawColumn[] }>;

const isObject = (value: unknown): value is Record<string, unknown> => cellOf(value) === undefined;

/**
 * Columns of cells; one that holds objects becomes a column for each of their
 * properties. `writes` is called with the length of every list written as text.
 */
async function tableOf(file: "nodes" | "links", length: number, raw: readonly RawColumn[], writes: (size: number) => void, pause: Pause): Promise<ColumnTable> {
  const table: ColumnTable = { file, typed: true, names: [], columns: [], length };
  const add = async ({ name, values }: RawColumn, depth: number): Promise<void> => {
    const cells = new Array<Cell>(length);
    const inner = new Map<string, unknown[]>();
    let own = false;
    for (let i = 0; i < length; i++) {
      if (i % 512 === 0) await pause(i);
      const value = values[i];
      if (typeof value === "bigint") {
        cells[i] = value;
        own = true;
      } else if (isObject(value) && depth < MAX_DEPTH) {
        cells[i] = "";
        for (const key of Object.keys(value)) {
          let list = inner.get(key);
          if (list === undefined) {
            if (table.names.length + inner.size >= MAX_COLUMNS) throw new RangeError(`${file} has more than ${MAX_COLUMNS} columns`);
            inner.set(key, (list = new Array<unknown>(length)));
          }
          list[i] = value[key];
        }
      } else {
        const cell = cellOf(value) ?? toText(value as object);
        // A list can name one long text of the file any number of times.
        if (typeof value === "object" && typeof cell === "string") writes(cell.length);
        cells[i] = cell;
        own ||= cell !== "";
      }
    }
    if (own || inner.size === 0) {
      if ((table.names.length + 1) * length > MAX_CELLS) throw new RangeError(`${file} has more than ${MAX_CELLS} cells (rows times columns)`);
      table.names.push(name);
      table.columns.push(cells);
    }
    for (const [key, list] of inner) await add({ name: `${name}.${key}`, values: list }, depth + 1);
  };
  for (const column of raw) await add(column, 0);
  return table;
}

/** The whole of a loader, apart from reading the format. */
export async function loadColumnar(input: LoadColumnarInput, name: string, read: ReadColumns): Promise<LoadedGraph> {
  knownKeys(input, KEYS, name);
  checkBuildOptions(input);
  const { signal, request } = input;
  const maxBytes = limit(input.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
  const maxUnzipped = limit(input.maxUnzippedBytes, DEFAULT_MAX_UNZIPPED, "maxUnzippedBytes");
  const maxRows = limit(input.maxRows, DEFAULT_MAX_ROWS, "maxRows");
  signal?.throwIfAborted();
  const pause = pacer(signal);

  const table = async (file: FileSource, what: "nodes" | "links"): Promise<ColumnTable> => {
    const bytes = await bytesOf(file, what, { maxBytes, signal, request });
    /** Adds up sizes, and refuses the file once they are too large together. */
    const budget = (): ((size: number) => void) => {
      let total = 0;
      return (size) => {
        total += size;
        // Also for a size that is no number at all.
        if (!(size >= 0 && total <= maxUnzipped)) throw new Refusal(`${what} unpacks to more than ${maxUnzipped} bytes (maxUnzippedBytes)`);
      };
    };
    const { length, columns } = await read(bytes, {
      what,
      maxRows,
      pause,
      allow(rows, count) {
        if (rows > maxRows) throw new RangeError(`${what} has more than ${maxRows} rows (maxRows)`);
        if (count > MAX_COLUMNS) throw new RangeError(`${what} has more than ${MAX_COLUMNS} columns`);
        if (rows * count > MAX_CELLS) throw new RangeError(`${what} has more than ${MAX_CELLS} cells (rows times columns)`);
      },
      unpacks: budget(),
      decodes: budget(),
    });
    return tableOf(what, length, columns, budget(), pause);
  };
  const nodes = input.nodes === undefined ? undefined : await table(input.nodes, "nodes");
  return buildGraph(nodes, await table(input.links, "links"), input, pause);
}

/** Run a step of the reader; what it throws on a broken file becomes a `RangeError`. */
export async function reading<T>(what: string, format: string, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (cause) {
    if (cause instanceof Refusal) throw cause;
    throw new RangeError(`${what} cannot be read as ${format} file: ${(cause as Error).message}`, { cause });
  }
}
