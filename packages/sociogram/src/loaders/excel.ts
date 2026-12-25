// `sociogram/loaders/excel`: a graph from .xlsx files. Needs `read-excel-file`.

import type { ExcelJob, SheetRef } from "./excel-read.js";
import { readInWorker, WorkerUnavailable } from "./excel-remote.js";
import { checkBuildOptions } from "./graph.js";
import { DEFAULT_MAX_ROWS, knownKeys, limit, pacer } from "./options.js";
import { bytesOf, isAddress, type FetchOptions, type FileSource } from "./source.js";
import type { LoadedGraph, LoadOptions } from "./types.js";
import { unzippedBytes } from "./zip-size.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";

const KEYS = ["links", "nodes", "columns", "decimal", "maxBytes", "maxUnzippedBytes", "maxRows", "request", "signal", "worker"];
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_UNZIPPED = 200 * 1024 * 1024;

/** A workbook, or one sheet of it (by name, or by number from 1). A workbook alone means its first sheet. */
export type ExcelSource = FileSource | { file: FileSource; sheet: string | number };

export interface LoadExcelInput extends LoadOptions {
  links: ExcelSource;
  nodes?: ExcelSource;
  /** Largest size of what the file unpacks to, in bytes. Default 200 MB. */
  maxUnzippedBytes?: number;
  /** For addresses: `headers`, `credentials` and so on, as `fetch` takes them. */
  request?: FetchOptions;
  /**
   * The workbook is read in a web worker, so the page stays responsive.
   * `false` reads it in the page. A function makes the worker, for a bundler
   * that does not find the package's own (Angular): it is called for each load,
   * and the worker is ended afterwards. Its script is
   * `import "sociogram/loaders/excel-worker"`.
   */
  worker?: false | (() => Worker);
}

function source(value: ExcelSource, what: string): { file: FileSource; sheet: string | number } {
  if (value instanceof Blob || isAddress(value)) return { file: value, sheet: 1 };
  knownKeys(value, ["file", "sheet"], what);
  const { file, sheet = 1 } = value;
  if (typeof sheet !== "string" && typeof sheet !== "number") throw new RangeError(`${what}: sheet must be a name or a number`);
  return { file, sheet };
}

let warned = false;

/** Say once that workbooks hold the page here, and what to do about it. */
function warn(reason: string): void {
  if (warned) return;
  warned = true;
  console.warn(`sociogram: the worker that reads Excel files could not be started (${reason}), so they are read in the page, which stands still meanwhile. Pass \`worker\` to loadExcelGraph: a function that starts it, or false to accept this.`);
}

/**
 * Read a graph from Excel (.xlsx) files. Rows that cannot be used are left out
 * and counted in `report`. Rejects with a `RangeError` for bad input,
 * and with an `Error` when an address cannot be read.
 */
export async function loadExcelGraph(input: LoadExcelInput): Promise<LoadedGraph> {
  knownKeys(input, KEYS, "loadExcelGraph");
  checkBuildOptions(input);
  const { signal, request, worker } = input;
  if (worker !== undefined && worker !== false && typeof worker !== "function") throw new RangeError("worker must be false or a function that returns a Worker");
  const maxBytes = limit(input.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
  const maxUnzipped = limit(input.maxUnzippedBytes, DEFAULT_MAX_UNZIPPED, "maxUnzippedBytes");
  const maxRows = limit(input.maxRows, DEFAULT_MAX_ROWS, "maxRows");
  signal?.throwIfAborted();

  // One workbook for both tables is fetched, sent and read once.
  const files: (Blob | string)[] = [];
  const books: ExcelJob["books"] = [];
  const refer = async (value: ExcelSource, what: "nodes" | "links"): Promise<SheetRef> => {
    const { file: given, sheet } = source(value, what);
    const file = given instanceof URL ? given.href : given;
    const known = files.indexOf(file);
    if (known >= 0) return { book: known, sheet };
    const bytes = await bytesOf(file, what, { maxBytes, signal, request });
    const size = unzippedBytes(new DataView(bytes.buffer));
    if (size !== undefined && size > maxUnzipped) {
      throw new RangeError(`${what} unpacks to more than ${maxUnzipped} bytes (maxUnzippedBytes)`);
    }
    files.push(file);
    return { book: books.push(bytes) - 1, sheet };
  };
  const nodes = input.nodes === undefined ? undefined : await refer(input.nodes, "nodes");
  const links = await refer(input.links, "links");
  // `columns` is copied because a framework's reactive object cannot be sent.
  const job: ExcelJob = { books, nodes, links, maxRows, columns: { ...input.columns }, decimal: input.decimal };

  signal?.throwIfAborted();
  if (worker !== false && (worker !== undefined || typeof Worker !== "undefined")) {
    try {
      return await readInWorker(job, worker, signal);
    } catch (error) {
      if (!(error instanceof WorkerUnavailable)) throw error;
      warn(error.message);
    }
  }
  // Only fetched where it is needed: the worker has a copy of its own.
  const { readExcelJob } = await import("./excel-read.js");
  return readExcelJob(job, pacer(signal));
}
