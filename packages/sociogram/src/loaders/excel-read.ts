// From the bytes of workbooks to a graph: all the heavy work of the Excel
// loader. It runs in the worker, or in the page where no worker can start.

// The variant without workers of its own: the others unpack large files in
// `blob:` workers, and wait for ever where the page's security policy forbids them.
import readXlsxFile from "read-excel-file/universal-single-thread";
import { MAX_DIGITS, type Cell, type Table } from "./columns.js";
import { buildGraph, type BuildOptions } from "./graph.js";
import type { Pause } from "./options.js";
import type { LoadedGraph } from "./types.js";

/** One sheet of `books`: by name, or by number from 1. */
export interface SheetRef {
  book: number;
  sheet: string | number;
}

/** Plain data only: it is sent to the worker as it is. */
export interface ExcelJob extends BuildOptions {
  books: Uint8Array<ArrayBuffer>[];
  nodes?: SheetRef;
  links: SheetRef;
  maxRows: number;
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

export async function readExcelJob(job: ExcelJob, pause: Pause): Promise<LoadedGraph> {
  const open = async (book: number, what: string) => {
    try {
      return await readXlsxFile<Raw>(new Blob([job.books[book] as Uint8Array<ArrayBuffer>]), { parseNumber: (raw) => ({ raw }) });
    } catch (cause) {
      throw new RangeError(`${what} cannot be read as an .xlsx file (the old .xls format is not supported)`, { cause });
    }
  };
  // One workbook for both tables is read once.
  const books = new Map<number, ReturnType<typeof open>>();
  const read = async ({ book, sheet }: SheetRef, what: "nodes" | "links"): Promise<{ table: Table; name: string }> => {
    let opened = books.get(book);
    if (opened === undefined) books.set(book, (opened = open(book, what)));
    const sheets = await opened;
    await pause();
    const found = typeof sheet === "number" ? sheets[sheet - 1] : sheets.find((s) => s.sheet === sheet);
    if (found === undefined) {
      throw new RangeError(`${what}: there is no sheet "${sheet}"; the file has: ${sheets.map((s) => s.sheet).join(", ")}`);
    }
    if (found.data.length > job.maxRows + 1) throw new RangeError(`${what} has more than ${job.maxRows} rows (maxRows)`);
    const rows: Cell[][] = [];
    for (let r = 0; r < found.data.length; r++) {
      await pause(r);
      rows.push((found.data[r] as unknown[]).map(cellOf));
    }
    return { table: { file: what, rows }, name: found.sheet };
  };
  const nodes = job.nodes === undefined ? undefined : await read(job.nodes, "nodes");
  const links = await read(job.links, "links");
  if (nodes !== undefined && job.nodes?.book === job.links.book && nodes.name === links.name) {
    throw new RangeError("nodes and links are the same sheet; name one with { file, sheet }");
  }
  return buildGraph(nodes?.table, links.table, job, pause);
}
