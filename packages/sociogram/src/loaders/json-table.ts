// A list of objects to a table: every property a column, nested ones as
// `outer.inner`.

import type { Cell, RowTable } from "./columns.js";
import type { Pause } from "./options.js";

export const MAX_COLUMNS = 1000;
/** Every column takes room for every row, also where most rows lack it. */
export const MAX_CELLS = 50_000_000;
/** Objects nested deeper than this become JSON text. */
export const MAX_DEPTH = 8;

const QUOTE = 34;
const BACKSLASH = 92;

const isDigit = (code: number): boolean => code >= 48 && code <= 57;
/** The characters a number may hold: digits, `+`, `-`, `.`, `E` and `e`. */
const isNumeric = (code: number): boolean => isDigit(code) || code === 43 || code === 45 || code === 46 || code === 69 || code === 101;

/**
 * Put quotes around the whole numbers that are not safe integers. A scan, not a
 * pattern: patterns run out of stack on long texts, or slow down on broken ones.
 */
function quoteLongNumbers(text: string): string {
  const parts: string[] = [];
  let copied = 0;
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (code === QUOTE) {
      for (at++; at < text.length && text.charCodeAt(at) !== QUOTE; at++) if (text.charCodeAt(at) === BACKSLASH) at++;
      at++;
    } else if (isNumeric(code)) {
      const start = at++;
      let whole = isDigit(code) || code === 45;
      for (; at < text.length && isNumeric(text.charCodeAt(at)); at++) whole &&= isDigit(text.charCodeAt(at));
      if (!whole || at - start < 16) continue;
      const number = text.slice(start, at);
      if (Number.isSafeInteger(Number(number))) continue;
      parts.push(text.slice(copied, start), `"${number}"`);
      copied = at;
    } else at++;
  }
  parts.push(text.slice(copied));
  return parts.join("");
}

/**
 * Parse JSON, with whole numbers too long for a JavaScript number (an account
 * ID of 19 digits) as texts: `JSON.parse` rounds them, which would merge accounts.
 */
export function parseJson(text: string, what: string): unknown {
  // Most files have no long number outside their texts, and need no scan.
  const safe = /[\s[:,-]\d{16}/.test(text) ? quoteLongNumbers(text) : text;
  try {
    return JSON.parse(safe);
  } catch (cause) {
    throw new RangeError(`${what} is not valid JSON: ${(cause as Error).message}`, { cause });
  }
}

/** What JSON has no form for: long whole numbers, and lists of numbers of one type. */
const plain = (_key: string, value: unknown): unknown =>
  typeof value === "bigint" ? String(value) : ArrayBuffer.isView(value) && !(value instanceof DataView) ? Array.from(value as unknown as ArrayLike<unknown>) : value;

export function toText(value: object): string {
  try {
    return JSON.stringify(value, plain) ?? "";
  } catch {
    return ""; // it holds itself, or something JSON has no form for
  }
}

/** `undefined`: a plain object, to be taken apart. */
export function cellOf(value: unknown): Cell | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : "";
  if (typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (typeof value !== "object" || value === null) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString().replace("T00:00:00.000Z", "");
  return Array.isArray(value) || ArrayBuffer.isView(value) ? toText(value) : undefined;
}

export interface ListOptions {
  file: "nodes" | "links";
  /** The columns with IDs. */
  ids: readonly string[];
  /** The ID column of the nodes: a link may hold the node itself. */
  nodeId: string;
  maxRows: number;
}

export async function tableOf(list: readonly unknown[], { file, ids, nodeId, maxRows }: ListOptions, pause: Pause): Promise<RowTable> {
  if (list.length > maxRows) throw new RangeError(`${file} has more than ${maxRows} rows (maxRows)`);
  // An empty list has no columns to find.
  if (list.length === 0) return { file, typed: true, rows: [[...ids]] };
  const columns = new Map<string, number>();
  /** Properties without a value so far. */
  const blank = new Set<string>();
  const rows: Cell[][] = [[]];
  const lower = ids.map((name) => name.toLowerCase());
  const isId = (name: string): boolean => ids.includes(name) || lower.includes(name.toLowerCase());

  const fill = (cells: Cell[], from: object, prefix: string, path: readonly object[]): void => {
    for (const key of Object.keys(from)) {
      const name = prefix + key;
      let value = (from as Record<string, unknown>)[key];
      let cell = cellOf(value);
      if (cell === undefined && file === "links" && isId(name)) {
        // d3-force puts the node in the place of its ID.
        value = (value as Record<string, unknown>)[nodeId];
        cell = cellOf(value) ?? "";
      }
      if (cell === undefined) {
        const inner = value as object;
        if (path.includes(inner)) continue; // it holds itself
        if (path.length < MAX_DEPTH) {
          fill(cells, inner, `${name}.`, [...path, inner]);
          continue;
        }
        cell = toText(inner);
      }
      let at = columns.get(name);
      if (at === undefined) {
        if (value === null || value === undefined) {
          blank.add(name);
          continue;
        }
        columns.set(name, (at = columns.size));
        if (columns.size > MAX_COLUMNS) throw new RangeError(`${file} has more than ${MAX_COLUMNS} columns`);
        if (columns.size * list.length > MAX_CELLS) throw new RangeError(`${file} has more than ${MAX_CELLS} cells (rows times columns)`);
      }
      if (typeof cell === "number" && Number.isInteger(cell) && !Number.isSafeInteger(cell) && isId(name)) {
        throw new RangeError(`${file}[${rows.length - 1}].${name} is ${cell}: a number this long is already rounded, so accounts could be mixed up; pass IDs as texts`);
      }
      cells[at] = cell;
    }
  };

  for (let i = 0; i < list.length; i++) {
    await pause(i);
    const item = list[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new RangeError(`${file}[${i}] is not an object`);
    const cells: Cell[] = [];
    fill(cells, item, "", [item]);
    rows.push(cells);
  }
  const names = [...columns.keys()];
  // An object that some rows lack is there as its `name.inner` columns.
  for (const name of blank) if (!columns.has(name) && !names.some((n) => n.startsWith(`${name}.`))) names.push(name);
  rows[0] = names;
  return { file, typed: true, rows };
}
