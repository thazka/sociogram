// Column names and the types of their values.

import type { LoadedColumn, LoadReport } from "./types.js";
import type { Pause } from "./options.js";

/** A cell: text, or a number that the file itself stores as one. */
export type Cell = string | number;

/** `rows[0]` is the header. */
export interface Table {
  file: "nodes" | "links";
  /** From JSON: a text is meant as one, and no row of the source is a header. */
  json?: true;
  rows: Cell[][];
}

export interface Header {
  names: string[];
  /** The position of the column the user means; `undefined` if there is none. */
  find(name: string): number | undefined;
}

/** Names for every column: unnamed and repeated ones get a name of their own. */
export function header(table: Table): { header: Header; renamed: LoadReport["renamedColumns"] } {
  const raw = (table.rows[0] ?? []).map((cell) => String(cell).trim());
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

function toNumber(cell: Cell, decimal: "." | ",", json: boolean): number | undefined {
  if (typeof cell === "number") return cell;
  const text = cell.trim();
  if (text === "") return Number.NaN;
  if (json) return undefined;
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
    await pause(i);
    const n = toNumber(table.rows[rows[i] as number]?.[at] ?? "", decimal, table.json === true);
    if (n === undefined) break;
    numbers[i] = n;
    filled ||= !Number.isNaN(n);
  }
  if (i === rows.length && filled) return numbers;
  const texts = new Array<string>(rows.length);
  for (let k = 0; k < rows.length; k++) {
    await pause(k);
    texts[k] = String(table.rows[rows[k] as number]?.[at] ?? "");
  }
  return texts;
}
