// `sociogram/loaders`: a graph from CSV or TSV files. Needs `papaparse`.

import { delimiterOf, parseCsv } from "./csv.js";
import { buildGraph, checkBuildOptions } from "./graph.js";
import { DEFAULT_MAX_ROWS, knownKeys, limit, pacer } from "./options.js";
import type { Table } from "./columns.js";
import { bytesOf, decode, type FetchOptions, type FileSource } from "./source.js";
import type { LoadedGraph, LoadOptions } from "./types.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";

const KEYS = ["links", "nodes", "columns", "decimal", "delimiter", "encoding", "maxBytes", "maxRows", "request", "signal"];
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;

export interface LoadCsvInput extends LoadOptions {
  /** One row per link, with a header. */
  links: FileSource;
  /** One row per node, with a header. Without it the nodes are the IDs in `links`. */
  nodes?: FileSource;
  /** Default: found from the header line (`,` `;` tab or `|`). */
  delimiter?: string;
  /** A `TextDecoder` name, such as `"windows-1252"`. Default `"utf-8"`. */
  encoding?: string;
  /** For addresses: `headers`, `credentials` and so on, as `fetch` takes them. */
  request?: FetchOptions;
}

/**
 * Read a graph from CSV files. Rows that cannot be used are left out and
 * counted in `report`. Rejects with a `RangeError` for bad input,
 * and with an `Error` when an address cannot be read.
 */
export async function loadGraph(input: LoadCsvInput): Promise<LoadedGraph> {
  knownKeys(input, KEYS, "loadGraph");
  checkBuildOptions(input);
  const { delimiter, encoding = "utf-8", signal, request } = input;
  if (delimiter !== undefined && (typeof delimiter !== "string" || delimiter.length !== 1)) {
    throw new RangeError("delimiter must be one character");
  }
  const maxBytes = limit(input.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
  const maxRows = limit(input.maxRows, DEFAULT_MAX_ROWS, "maxRows");
  const decoder = new TextDecoder(encoding, { fatal: true }); // throws RangeError for an unknown name
  signal?.throwIfAborted();

  const read = async (file: FileSource, what: "nodes" | "links"): Promise<Table> => {
    const text = decode(await bytesOf(file, what, { maxBytes, signal, request }), decoder, what, "; pass the right `encoding`");
    return { file: what, rows: await parseCsv(text, delimiter ?? delimiterOf(text), maxRows, what, signal) };
  };
  const nodes = input.nodes === undefined ? undefined : await read(input.nodes, "nodes");
  const links = await read(input.links, "links");
  return buildGraph(nodes, links, input, pacer(signal));
}
