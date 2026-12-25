// `sociogram/loaders/excel`: a graph from .xlsx files. Needs `read-excel-file`.

import readXlsxFile from "read-excel-file/browser";
import { MAX_DIGITS, type Cell, type Table } from "./columns.js";
import { buildGraph, checkBuildOptions } from "./graph.js";
import { DEFAULT_MAX_ROWS, knownKeys, limit, pacer, type Pause } from "./options.js";
import { bytesOf, isAddress, type FetchOptions, type FileSource } from "./source.js";
import type { LoadedGraph, LoadOptions } from "./types.js";
import { unzippedBytes } from "./zip-size.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";

const KEYS = ["links", "nodes", "columns", "decimal", "maxBytes", "maxUnzippedBytes", "maxRows", "request", "signal"];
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
}

/** A number as the file writes it, so long ones can be kept to the last digit. */
interface Raw {
  raw: string;
}

function cellOf(value: unknown): Cell {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString().replace("T00:00:00.000Z", "");
  if (typeof value === "object") {
    const { raw } = value as Raw;
    const n = Number(raw);
    // A long whole number (a NIK, an account number) is an ID: it stays as written, as from CSV.
    return !Number.isFinite(n) || (Number.isInteger(n) && Math.abs(n) >= 10 ** MAX_DIGITS) ? raw : n;
  }
  return String(value);
}

function source(value: ExcelSource, what: string): { file: FileSource; sheet: string | number } {
  if (value instanceof Blob || isAddress(value)) return { file: value, sheet: 1 };
  knownKeys(value, ["file", "sheet"], what);
  return { file: value.file, sheet: value.sheet ?? 1 };
}

/**
 * Read a graph from Excel (.xlsx) files. Rows that cannot be used are left out
 * and counted in `report`. Rejects with a `RangeError` for bad input,
 * and with an `Error` when an address cannot be read. A workbook being read cannot be interrupted: `signal` takes effect before and after.
 */
export async function loadExcelGraph(input: LoadExcelInput): Promise<LoadedGraph> {
  knownKeys(input, KEYS, "loadExcelGraph");
  checkBuildOptions(input);
  const { signal, request } = input;
  const maxBytes = limit(input.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
  const maxUnzipped = limit(input.maxUnzippedBytes, DEFAULT_MAX_UNZIPPED, "maxUnzippedBytes");
  const maxRows = limit(input.maxRows, DEFAULT_MAX_ROWS, "maxRows");
  signal?.throwIfAborted();
  const pause: Pause = pacer(signal);

  const open = async (file: FileSource, what: string) => {
    const bytes = await bytesOf(file, what, { maxBytes, signal, request });
    const size = unzippedBytes(new DataView(bytes.buffer));
    if (size !== undefined && size > maxUnzipped) {
      throw new RangeError(`${what} unpacks to more than ${maxUnzipped} bytes (maxUnzippedBytes)`);
    }
    signal?.throwIfAborted();
    try {
      return await readXlsxFile<Raw>(file instanceof Blob ? file : new Blob([bytes]), { parseNumber: (raw) => ({ raw }) });
    } catch (cause) {
      throw new RangeError(`${what} cannot be read as an .xlsx file (the old .xls format is not supported)`, { cause });
    }
  };
  // One workbook for both tables is read once.
  const books = new Map<Blob | string, ReturnType<typeof open>>();
  const read = async (value: ExcelSource, what: "nodes" | "links"): Promise<{ table: Table; key: unknown[] }> => {
    const { file: given, sheet } = source(value, what);
    const file = given instanceof URL ? given.href : given;
    let book = books.get(file);
    if (book === undefined) books.set(file, (book = open(file, what)));
    const sheets = await book;
    signal?.throwIfAborted();
    const found = typeof sheet === "number" ? sheets[sheet - 1] : sheets.find((s) => s.sheet === sheet);
    if (found === undefined) {
      throw new RangeError(`${what}: there is no sheet "${sheet}"; the file has: ${sheets.map((s) => s.sheet).join(", ")}`);
    }
    if (found.data.length > maxRows + 1) throw new RangeError(`${what} has more than ${maxRows} rows (maxRows)`);
    const rows: Cell[][] = [];
    for (let r = 0; r < found.data.length; r++) {
      await pause(r);
      rows.push((found.data[r] as unknown[]).map(cellOf));
    }
    return { table: { file: what, rows }, key: [file, found.sheet] };
  };
  const nodes = input.nodes === undefined ? undefined : await read(input.nodes, "nodes");
  const links = await read(input.links, "links");
  if (nodes !== undefined && nodes.key[0] === links.key[0] && nodes.key[1] === links.key[1]) {
    throw new RangeError("nodes and links are the same sheet; name one with { file, sheet }");
  }
  return buildGraph(nodes?.table, links.table, input, pause);
}
