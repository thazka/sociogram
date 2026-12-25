// `sociogram/loaders/json`: a graph from JSON, or from objects the page has
// already. Needs no other package.

import type { Table } from "./columns.js";
import { buildGraph, checkBuildOptions } from "./graph.js";
import { parseJson, tableOf } from "./json-table.js";
import { DEFAULT_MAX_ROWS, knownKeys, limit, pacer } from "./options.js";
import { bytesOf, decode, isAddress, type FetchOptions, type FileSource } from "./source.js";
import type { LoadedGraph, LoadOptions } from "./types.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";

const KEYS = ["columns", "maxBytes", "maxRows", "request", "signal"];
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;

/** One object per node or link; or a file or address that holds such a list. */
export type JsonList = readonly object[] | FileSource;

/**
 * Nodes and links (`edges` is another name for them), a list of links alone, or
 * a file or address that holds either.
 */
export type JsonSource = FileSource | readonly object[] | { nodes?: JsonList; links?: JsonList; edges?: JsonList };

export interface LoadJsonOptions extends Omit<LoadOptions, "decimal"> {
  /** For addresses: `headers`, `credentials` and so on, as `fetch` takes them. */
  request?: FetchOptions;
}

const isFile = (value: unknown): value is FileSource => isAddress(value) || value instanceof Blob;

function contents(value: unknown): string {
  if (typeof value !== "object" || value === null) return `it is ${value === null || value === undefined ? String(value) : `a ${typeof value}`}`;
  const keys = Object.keys(value);
  return `it has: ${keys.slice(0, 20).join(", ")}${keys.length > 20 ? ", ..." : ""}`;
}

/**
 * Read a graph from JSON. Links to unknown nodes, repeated IDs and the like are
 * left out and counted in `report`. Rejects with a `RangeError` for bad input,
 * and with an `Error` when an address cannot be read.
 */
export async function loadJsonGraph(source: JsonSource, options: LoadJsonOptions = {}): Promise<LoadedGraph> {
  knownKeys(options, KEYS, "loadJsonGraph");
  checkBuildOptions(options);
  const { columns = {}, signal, request } = options;
  const maxBytes = limit(options.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
  const maxRows = limit(options.maxRows, DEFAULT_MAX_ROWS, "maxRows");
  signal?.throwIfAborted();
  const pause = pacer(signal);
  const read = async (file: FileSource, what: string): Promise<unknown> => {
    const text = decode(await bytesOf(file, what, { maxBytes, signal, request }), new TextDecoder("utf-8", { fatal: true }), what, "");
    return parseJson(text, what);
  };

  const whole = isFile(source) ? await read(source, "the source") : source;
  const parts = (Array.isArray(whole) ? { links: whole } : whole) as Record<string, unknown> | null;
  const part = (name: string): unknown => (typeof parts === "object" && parts !== null && Object.hasOwn(parts, name) ? (parts[name] ?? undefined) : undefined);
  const nodes = part("nodes");
  const [links, edges] = [part("links"), part("edges")];
  if (nodes === undefined && links === undefined && edges === undefined) {
    throw new RangeError(`the source has no list "nodes", "links" or "edges"; ${contents(parts)}`);
  }
  if (links !== undefined && edges !== undefined) throw new RangeError('the source has both "links" and "edges"; pass one of them');

  const nodeId = columns.id ?? "id";
  const table = async (value: unknown, file: "nodes" | "links", ids: string[]): Promise<Table> => {
    // Only the page names addresses: one inside a file read is not followed, nor sent `request`.
    const list = isFile(value) && !isFile(source) ? await read(value, file) : value;
    if (!Array.isArray(list)) throw new RangeError(`${file} is not a list; ${contents(list)}`);
    return tableOf(list, { file, ids, nodeId, maxRows }, pause);
  };
  return buildGraph(
    nodes === undefined ? undefined : await table(nodes, "nodes", [nodeId]),
    await table(links ?? edges ?? [], "links", [columns.source ?? "source", columns.target ?? "target"]),
    options,
    pause,
  );
}
