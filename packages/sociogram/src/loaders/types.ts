import type { GraphData } from "../types.js";

/** Which columns hold what. A name matches exactly, or else ignoring case. */
export interface LoadColumns {
  /** Node file: the ID of a node. Default `"id"`. */
  id?: string;
  /** Link file: the ID a link starts at. Default `"source"`. */
  source?: string;
  /** Link file: the ID a link ends at. Default `"target"`. */
  target?: string;
  /** Node file: the text of the label. Default `"label"` if there is one, else the ID. */
  label?: string;
}

export interface LoadOptions {
  columns?: LoadColumns;
  /** The decimal mark of numbers written as text. Default `"."`. */
  decimal?: "." | ",";
  /** Largest file, in bytes. */
  maxBytes?: number;
  /** Most data rows in one table. Default 2,000,000. */
  maxRows?: number;
  /** Give the load up; the promise rejects with the signal's reason. */
  signal?: AbortSignal;
}

/** One column: numbers if every filled value is safely one (empty is `NaN`), else texts. */
export type LoadedColumn = string[] | Float64Array;

export interface LoadIssue {
  file: "nodes" | "links";
  /** The row in the file, where the header is row 1; from JSON, Parquet and Arrow, the place in the list, from 1. */
  row: number;
  /** The ID concerned, or `""`. */
  value: string;
}

export interface LoadProblem {
  count: number;
  /** The first 20 of them. */
  samples: LoadIssue[];
}

export interface LoadReport {
  /** Data rows read, without the header and blank rows. */
  nodeRows: number;
  linkRows: number;
  /** Nodes whose ID an earlier row has; the earlier row is kept. */
  duplicateIds: LoadProblem;
  /** Links to an ID that the node file does not have; the link is left out. */
  unknownIds: LoadProblem;
  /** Rows without an ID where one is needed; left out. */
  emptyIds: LoadProblem;
  /** Rows with more values than the header has columns; left out. */
  badRows: LoadProblem;
  /** Columns that had no name, the name of another column, or a reserved one. */
  renamedColumns: { file: "nodes" | "links"; from: string; to: string }[];
}

export interface LoadedGraph {
  /** Pass to `setData`. */
  data: GraphData & { edges: Uint32Array; labels: string[]; nodeData: Record<string, LoadedColumn> };
  /** The ID of each node, by node index. */
  ids: string[];
  /** The other columns of the link file, one entry per link, for link colours and widths. */
  linkData: Record<string, LoadedColumn>;
  report: LoadReport;
}
