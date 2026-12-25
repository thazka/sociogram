// Column names and the types of their values.

import type { LoadedColumn, LoadReport } from "./types.js";
import type { Pause } from "./options.js";

/** A cell: text, or a number that the file itself stores as one. */
export type Cell = string | number | bigint;

interface TableBase {
  file: "nodes" | "links";
  /** The format has types: a text is meant as one, and no row is a header. */
  typed?: true;
}

/** `rows[0]` is the header. */
export interface RowTable extends TableBase {
  rows: Cell[][];
}

/** From formats that store columns: they are used as they are, without rows. */
export interface ColumnTable extends TableBase {
  typed: true;
  names: string[];
  /** One list per name, each of `length` cells. */
  columns: Cell[][];
  length: number;
}

export type Table = RowTable | ColumnTable;

export const rawNames = (table: Table): readonly Cell[] => ("columns" in table ? table.names : (table.rows[0] ?? []));

/** The number of the last row; the first is 1. */
export const lastRow = (table: Table): number => ("columns" in table ? table.length : table.rows.length - 1);

export const cellAt = (table: Table, row: number, at: number): Cell => ("columns" in table ? table.columns[at]?.[row - 1] : table.rows[row]?.[at]) ?? "";

export interface Header {
  names: string[];
  /** The position of the column the user means; `undefined` if there is none. */
  find(name: string): number | undefined;
}

/** Names for every column: unnamed and repeated ones get a name of their own. */
export function header(table: Table): { header: Header; renamed: LoadReport["renamedColumns"] } {
  const raw = rawNames(table).map((cell) => String(cell).trim());
  const taken = new Set<string>();
  const renamed: LoadReport["renamedColumns"] = [];
  const names = raw.map((from, i) => {
    const base = from === "" ? `column${i + 1}` : from;
    let name = base;
    for (let n = 2; taken.has(name) || (from !== name && raw.includes(name)); n++) name = `${base}_${n}`;
    taken.add(name);
    if (name !== from) renamed.push({ file: table.file, from, to: name });
    return name;
  });
  const find = (name: string) => {
    const exact = names.indexOf(name);
    if (exact >= 0) return exact;
    const lower = name.toLowerCase();
    const near = names.flatMap((n, i) => (n.toLowerCase() === lower ? [i] : []));
    return near.length === 1 ? near[0] : undefined;
  };
  return { header: { names, find }, renamed };
}

// No leading zeros ("00123" is an ID, not a number) and no exponents.
const PLAIN = { ".": /^-?(0|[1-9]\d*)(\.\d+)?$/, ",": /^-?(0|[1-9]\d*)(,\d+)?$/ };
/** More digits than this do not survive as a number. */
export const MAX_DIGITS = 15;

function toNumber(cell: Cell, decimal: "." | ",", typed: boolean): number | undefined {
  if (typeof cell === "number") return cell;
  if (typeof cell === "bigint") return Number.isSafeInteger(Number(cell)) ? Number(cell) : undefined;
  const text = cell.trim();
  if (text === "") return Number.NaN;
  if (typed) return undefined;
  if (!PLAIN[decimal].test(text)) return undefined;
  const digits = text.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length > MAX_DIGITS) return undefined;
  return Number(text.replace(",", "."));
}

/** The values of column `at` in the given rows. */
export async function column(table: Table, at: number, rows: readonly number[], decimal: "." | ",", pause: Pause): Promise<LoadedColumn> {
  const numbers = new Float64Array(rows.length);
  let filled = false;
  let i = 0;
  for (; i < rows.length; i++) {
    if (i % 512 === 0) await pause(i);
    const n = toNumber(cellAt(table, rows[i] as number, at), decimal, table.typed === true);
    if (n === undefined) break;
    numbers[i] = n;
    filled ||= !Number.isNaN(n);
  }
  if (i === rows.length && filled) return numbers;
  const texts = new Array<string>(rows.length);
  for (let k = 0; k < rows.length; k++) {
    if (k % 512 === 0) await pause(k);
    texts[k] = String(cellAt(table, rows[k] as number, at));
  }
  return texts;
}
