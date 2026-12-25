// From parsed or unparsed JSON to a graph: all the heavy work of the JSON
// loader. It runs in the page, or for large files in the worker.

import type { Table } from "./columns.js";
import { buildGraph, type BuildOptions } from "./graph.js";
import { parseJson, tableOf } from "./json-table.js";
import type { Pause } from "./options.js";
import { decode } from "./source.js";
import type { LoadedGraph } from "./types.js";

export type JsonBytes = Uint8Array<ArrayBuffer>;

/** A list to use as it is, or the file that holds it. */
export type JsonPart = { bytes: JsonBytes } | { value: unknown };

export interface JsonLists<Part> {
  nodes?: Part;
  links?: Part;
}

/** With bytes only, it can be sent to the worker as it is. */
export interface JsonJob extends BuildOptions, JsonLists<JsonPart> {
  /** A file with everything, in place of `nodes` and `links`. */
  whole?: JsonBytes;
  maxRows: number;
}

function contents(value: unknown): string {
  if (typeof value !== "object" || value === null) return `it is ${value === null || value === undefined ? String(value) : `a ${typeof value}`}`;
  const keys = Object.keys(value);
  return `it has: ${keys.slice(0, 20).join(", ")}${keys.length > 20 ? ", ..." : ""}`;
}

/** The lists in what was passed or parsed: links alone, or nodes and links under their names. */
export function listsOf(whole: unknown): JsonLists<unknown> {
  const parts = (Array.isArray(whole) ? { links: whole } : whole) as Record<string, unknown> | null;
  const part = (name: string): unknown => (typeof parts === "object" && parts !== null && Object.hasOwn(parts, name) ? (parts[name] ?? undefined) : undefined);
  const nodes = part("nodes");
  const [links, edges] = [part("links"), part("edges")];
  if (nodes === undefined && links === undefined && edges === undefined) {
    throw new RangeError(`the source has no list "nodes", "links" or "edges"; ${contents(parts)}`);
  }
  if (links !== undefined && edges !== undefined) throw new RangeError('the source has both "links" and "edges"; pass one of them');
  return { nodes, links: links ?? edges };
}

const parse = (bytes: JsonBytes, what: string): unknown => parseJson(decode(bytes, new TextDecoder("utf-8", { fatal: true }), what, ""), what);

export async function readJsonJob(job: JsonJob, pause: Pause): Promise<LoadedGraph> {
  const { columns = {}, maxRows } = job;
  let { nodes, links } = job;
  if (job.whole !== undefined) {
    const lists = listsOf(parse(job.whole, "the source"));
    // An address inside a file is not followed: whatever is there must be a list.
    nodes = lists.nodes === undefined ? undefined : { value: lists.nodes };
    links = lists.links === undefined ? undefined : { value: lists.links };
  }
  const nodeId = columns.id ?? "id";
  const table = async (part: JsonPart, file: "nodes" | "links", ids: string[]): Promise<Table> => {
    const list = "bytes" in part ? parse(part.bytes, file) : part.value;
    if (!Array.isArray(list)) throw new RangeError(`${file} is not a list; ${contents(list)}`);
    return tableOf(list, { file, ids, nodeId, maxRows }, pause);
  };
  return buildGraph(
    nodes === undefined ? undefined : await table(nodes, "nodes", [nodeId]),
    await table(links ?? { value: [] }, "links", [columns.source ?? "source", columns.target ?? "target"]),
    job,
    pause,
  );
}
