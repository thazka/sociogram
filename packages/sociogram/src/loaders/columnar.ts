// The page's side of the loaders of column formats (Parquet, Arrow): fetches the
// files and has a worker read them.

import type { ColumnarJob, Decompress } from "./columnar-read.js";
import { checkBuildOptions } from "./graph.js";
import { DEFAULT_MAX_ROWS, knownKeys, limit, type Pause } from "./options.js";
import { checkWorker, readAway, type WorkerChoice } from "./remote.js";
import { bytesOf, type FetchOptions, type FileSource } from "./source.js";
import type { LoadedGraph, LoadOptions } from "./types.js";

const KEYS = ["links", "nodes", "columns", "compressors", "maxBytes", "maxUnzippedBytes", "maxRows", "request", "signal", "worker"];
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_UNZIPPED = 500 * 1024 * 1024;

export interface LoadColumnarInput extends Omit<LoadOptions, "decimal"> {
  /** One row per link. */
  links: FileSource;
  /** One row per node. Without it the nodes are the IDs in `links`. */
  nodes?: FileSource;
  /** Largest size of what one file unpacks to, in bytes. Default 500 MB. */
  maxUnzippedBytes?: number;
  /** For addresses: `headers`, `credentials` and so on, as `fetch` takes them. */
  request?: FetchOptions;
}

export interface ColumnarFormat {
  /** The name of the public function. */
  loader: string;
  /** For the warning: what is read. */
  files: string;
  /** Starts the package's own worker. */
  start: () => Worker;
  inPage: (job: ColumnarJob, pause: Pause) => Promise<LoadedGraph>;
}

/** The whole of a loader, apart from reading the format. */
export async function loadColumnar(input: LoadColumnarInput & { compressors?: { readonly [codec: string]: Decompress | undefined }; worker?: WorkerChoice }, { loader, files, start, inPage }: ColumnarFormat): Promise<LoadedGraph> {
  knownKeys(input, KEYS, loader);
  checkBuildOptions(input);
  const { signal, request, compressors, worker } = input;
  checkWorker(worker);
  const maxBytes = limit(input.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
  const maxUnzipped = limit(input.maxUnzippedBytes, DEFAULT_MAX_UNZIPPED, "maxUnzippedBytes");
  const maxRows = limit(input.maxRows, DEFAULT_MAX_ROWS, "maxRows");
  signal?.throwIfAborted();

  const options = { maxBytes, signal, request };
  const nodes = input.nodes === undefined ? undefined : await bytesOf(input.nodes, "nodes", options);
  const links = await bytesOf(input.links, "links", options);
  return readAway({
    // `columns` is copied because a framework's reactive object cannot be sent.
    job: { nodes, links, maxRows, maxUnzipped, columns: { ...input.columns } },
    bytes: nodes === undefined ? [links] : [nodes, links],
    start,
    // Functions cannot be sent: the package's own worker would not have these.
    choice: compressors !== undefined && worker === undefined ? false : worker,
    signal,
    inPage,
    names: { files, loader },
  });
}
