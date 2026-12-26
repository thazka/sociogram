import { loadArrowGraph } from "sociogram/loaders/arrow";
import { loadExcelGraph } from "sociogram/loaders/excel";
import { loadJsonGraph } from "sociogram/loaders/json";
import { loadParquetGraph } from "sociogram/loaders/parquet";
import type { LoadedGraph } from "sociogram/loaders/json";

/** The file types that `loadFile` takes, for the file input. */
export const FILE_TYPES = ".xlsx,.json,.parquet,.arrow";

/** A graph from a file of links with a "source" and a "target". A web worker reads it (for JSON, from 1 MB on). */
export function loadFile(file: File): Promise<LoadedGraph> {
  if (file.name.endsWith(".json")) return loadJsonGraph(file);
  if (file.name.endsWith(".parquet")) {
    // A worker of the app's own, because the package's cannot unpack zstd.
    return loadParquetGraph({ links: file, worker: () => new Worker(new URL("./parquet.worker.ts", import.meta.url), { type: "module" }) });
  }
  if (file.name.endsWith(".arrow")) return loadArrowGraph({ links: file });
  return loadExcelGraph({ links: file });
}
