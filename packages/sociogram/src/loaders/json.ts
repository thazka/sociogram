// `sociogram/loaders/json`: a graph from JSON, or from objects the page has
// already. Needs no other package.

import { checkBuildOptions } from "./graph.js";
import { listsOf, readJsonJob, type JsonBytes, type JsonJob, type JsonPart } from "./json-read.js";
import { DEFAULT_MAX_ROWS, knownKeys, limit } from "./options.js";
import { checkWorker, readAway, type WorkerChoice } from "./remote.js";
import { bytesOf, isAddress, type FetchOptions, type FileSource } from "./source.js";
import type { LoadedGraph, LoadOptions } from "./types.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";

const KEYS = ["columns", "maxBytes", "maxRows", "request", "signal", "worker"];
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
/** Smaller files hold the page for less than a frame, and starting a worker takes longer than reading them. */
const WORKER_BYTES = 1024 * 1024;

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
  /**
   * Files of 1 MB or more are read in a web worker, so the page stays
   * responsive. `false` reads them in the page. A function makes the worker,
   * for a bundler that does not find the package's own (Angular): it is called
   * for each load that needs one, and the worker is ended afterwards. Its
   * script is `import "sociogram/loaders/json-worker"`.
   */
  worker?: WorkerChoice;
}

const isFile = (value: unknown): value is FileSource => isAddress(value) || value instanceof Blob;

/**
 * Read a graph from JSON. Links to unknown nodes, repeated IDs and the like are
 * left out and counted in `report`. Rejects with a `RangeError` for bad input,
 * and with an `Error` when an address cannot be read.
 */
export async function loadJsonGraph(source: JsonSource, options: LoadJsonOptions = {}): Promise<LoadedGraph> {
  knownKeys(options, KEYS, "loadJsonGraph");
  checkBuildOptions(options);
  const { signal, request, worker } = options;
  checkWorker(worker);
  const maxBytes = limit(options.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
  const maxRows = limit(options.maxRows, DEFAULT_MAX_ROWS, "maxRows");
  signal?.throwIfAborted();
  // `columns` is copied because a framework's reactive object cannot be sent.
  const job: JsonJob = { maxRows, columns: { ...options.columns } };
  const files: JsonBytes[] = [];
  const read = async (file: FileSource, what: string): Promise<JsonBytes> => {
    const bytes = await bytesOf(file, what, { maxBytes, signal, request });
    files.push(bytes);
    return bytes;
  };
  const part = async (value: unknown, what: string): Promise<JsonPart> => (isFile(value) ? { bytes: await read(value, what) } : { value });
  let sendable = true;
  if (isFile(source)) job.whole = await read(source, "the source");
  else {
    const { nodes, links } = listsOf(source);
    if (nodes !== undefined) job.nodes = await part(nodes, "nodes");
    if (links !== undefined) job.links = await part(links, "links");
    // Copying objects to a worker takes the page longer than using them here, in slices.
    sendable = [job.nodes, job.links].every((each) => each === undefined || "bytes" in each);
  }
  const size = files.reduce((sum, bytes) => sum + bytes.byteLength, 0);
  return readAway({
    job,
    bytes: files,
    // Bundlers look for exactly this expression to find the worker's script.
    start: () => new Worker(new URL("./json-worker.js", import.meta.url), { type: "module" }),
    choice: sendable && size >= WORKER_BYTES ? worker : false,
    signal,
    inPage: readJsonJob,
    names: { files: "large JSON files", loader: "loadJsonGraph" },
  });
}
