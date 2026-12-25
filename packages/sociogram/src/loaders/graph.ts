// Tables to a graph: IDs become node indices, the other columns go along.

import { cellAt, column, header, lastRow, rawNames, type Cell, type Header, type Table } from "./columns.js";
import { knownKeys, type Pause } from "./options.js";
import type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadProblem, LoadReport } from "./types.js";

const COLUMN_KEYS = ["id", "source", "target", "label"];
const SAMPLES = 20;
/** `setNodeData` keeps these names for itself. */
const RESERVED = ["label", "index"];

export interface BuildOptions {
  columns?: LoadColumns;
  decimal?: "." | ",";
}

export function checkBuildOptions({ columns, decimal }: BuildOptions): void {
  if (columns !== undefined) {
    knownKeys(columns, COLUMN_KEYS, "columns");
    for (const value of Object.values(columns)) {
      if (value !== undefined && typeof value !== "string") throw new RangeError("column names must be strings");
    }
  }
  if (decimal !== undefined && decimal !== "." && decimal !== ",") throw new RangeError('decimal must be "." or ","');
}

const problem = (): LoadProblem => ({ count: 0, samples: [] });

function note(into: LoadProblem, issue: LoadIssue): void {
  into.count++;
  if (into.samples.length < SAMPLES) into.samples.push(issue);
}

function need(head: Header, name: string, file: "nodes" | "links"): number {
  const at = head.find(name);
  if (at === undefined) throw new RangeError(`the ${file} table has no column "${name}"; it has: ${head.names.join(", ")}`);
  return at;
}

/** A row as the user counts it, from 1: in a file the header is row 1. */
const rowOf = (table: Table, r: number): number => (table.typed ? r : r + 1);

const isBlank = (cell: Cell): boolean => cell === "" || (typeof cell === "string" && cell.trim() === "");

/** The rows to use: blank ones are passed over, over-long ones reported. */
async function dataRows(table: Table, width: number, report: LoadReport, pause: Pause): Promise<{ rows: number[]; read: number }> {
  const rows: number[] = [];
  let read = 0;
  const last = lastRow(table);
  for (let r = 1; r <= last; r++) {
    await pause(r);
    if ("columns" in table) {
      if (table.columns.every((values) => isBlank(values[r - 1] ?? ""))) continue;
      read++;
      rows.push(r);
      continue;
    }
    const cells = table.rows[r] as Cell[];
    if (cells.every(isBlank)) continue;
    read++;
    if (cells.length > width && cells.slice(width).some((c) => c !== "")) {
      note(report.badRows, { file: table.file, row: rowOf(table, r), value: "" });
    } else {
      rows.push(r);
    }
  }
  return { rows, read };
}

function id(table: Table, row: number, at: number): string {
  const cell = cellAt(table, row, at);
  if (typeof cell === "number" && Number.isInteger(cell) && !Number.isSafeInteger(cell)) {
    throw new RangeError(`${table.file} row ${rowOf(table, row)}: the ID ${cell} is a rounded number, so accounts could be mixed up; store IDs as texts or whole numbers of 64 bits`);
  }
  return String(cell).trim();
}

/** Without a name and without values, such as a row number column cut empty. */
const isUnused = (table: Table, at: number, values: LoadedColumn): boolean =>
  String(rawNames(table)[at] ?? "").trim() === "" && Array.isArray(values) && values.every((v) => v === "");

/** Set an own property, also for a column called `__proto__`. */
function put(into: Record<string, LoadedColumn>, name: string, values: LoadedColumn): void {
  Object.defineProperty(into, name, { value: values, enumerable: true, writable: true, configurable: true });
}

export async function buildGraph(nodes: Table | undefined, links: Table, options: BuildOptions, pause: Pause): Promise<LoadedGraph> {
  const { columns = {}, decimal = "." } = options;
  const report: LoadReport = {
    nodeRows: 0,
    linkRows: 0,
    duplicateIds: problem(),
    unknownIds: problem(),
    emptyIds: problem(),
    badRows: problem(),
    renamedColumns: [],
  };
  const ids: string[] = [];
  const index = new Map<string, number>();
  const nodeData: Record<string, LoadedColumn> = {};
  let labels: string[] | undefined;

  if (nodes !== undefined) {
    const { header: head, renamed } = header(nodes);
    report.renamedColumns.push(...renamed);
    const idAt = need(head, columns.id ?? "id", "nodes");
    const labelAt = columns.label === undefined ? head.find("label") : need(head, columns.label, "nodes");
    const { rows, read } = await dataRows(nodes, head.names.length, report, pause);
    report.nodeRows = read;
    const kept: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      await pause(i);
      const row = rows[i] as number;
      const value = id(nodes, row, idAt);
      if (value === "") note(report.emptyIds, { file: "nodes", row: rowOf(nodes, row), value });
      else if (index.has(value)) note(report.duplicateIds, { file: "nodes", row: rowOf(nodes, row), value });
      else {
        index.set(value, ids.length);
        ids.push(value);
        kept.push(row);
      }
    }
    if (labelAt !== undefined) labels = kept.map((row) => String(cellAt(nodes, row, labelAt)));
    const names = new Set(head.names);
    for (let at = 0; at < head.names.length; at++) {
      let name = head.names[at] as string;
      // The label column is searchable as "label" already.
      if (at === labelAt && at !== idAt) continue;
      // IDs stay texts, whatever they look like.
      const values = at === idAt ? ids.slice() : await column(nodes, at, kept, decimal, pause);
      if (isUnused(nodes, at, values)) continue;
      if (RESERVED.includes(name)) {
        let n = 2;
        while (names.has(`${name}_${n}`)) n++;
        report.renamedColumns.push({ file: "nodes", from: name, to: `${name}_${n}` });
        name = `${name}_${n}`;
        names.add(name);
      }
      put(nodeData, name, values);
    }
  }

  const { header: head, renamed } = header(links);
  report.renamedColumns.push(...renamed);
  const sourceAt = need(head, columns.source ?? "source", "links");
  const targetAt = need(head, columns.target ?? "target", "links");
  const { rows, read } = await dataRows(links, head.names.length, report, pause);
  report.linkRows = read;
  const edges = new Uint32Array(rows.length * 2);
  const kept: number[] = [];
  const node = (value: string): number | undefined => {
    let found = index.get(value);
    if (found === undefined && nodes === undefined) {
      index.set(value, (found = ids.length));
      ids.push(value);
    }
    return found;
  };
  for (let i = 0; i < rows.length; i++) {
    await pause(i);
    const row = rows[i] as number;
    const from = id(links, row, sourceAt);
    const to = id(links, row, targetAt);
    if (from === "" || to === "") {
      note(report.emptyIds, { file: "links", row: rowOf(links, row), value: from || to });
      continue;
    }
    const source = node(from);
    const target = node(to);
    if (source === undefined || target === undefined) {
      note(report.unknownIds, { file: "links", row: rowOf(links, row), value: source === undefined ? from : to });
      continue;
    }
    edges[kept.length * 2] = source;
    edges[kept.length * 2 + 1] = target;
    kept.push(row);
  }
  const linkData: Record<string, LoadedColumn> = {};
  for (let at = 0; at < head.names.length; at++) {
    if (at === sourceAt || at === targetAt) continue;
    const values = await column(links, at, kept, decimal, pause);
    if (isUnused(links, at, values)) continue;
    put(linkData, head.names[at] as string, values);
  }
  if (nodes === undefined) put(nodeData, "id", ids.slice());
  return {
    data: { nodeCount: ids.length, edges: edges.slice(0, kept.length * 2), labels: labels ?? ids.slice(), nodeData },
    ids,
    linkData,
    report,
  };
}
