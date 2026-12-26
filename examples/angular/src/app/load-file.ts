import { loadArrowGraph } from 'sociogram/loaders/arrow';
import { loadExcelGraph } from 'sociogram/loaders/excel';
import { loadJsonGraph } from 'sociogram/loaders/json';
import { loadParquetGraph } from 'sociogram/loaders/parquet';
import type { LoadedGraph } from 'sociogram/loaders/json';

/**
 * A graph from a file of links with a "source" and a "target". A web worker reads it (for
 * JSON, from 1 MB on); Angular bundles only workers that the app itself starts.
 */
export function loadFile(file: File): Promise<LoadedGraph> {
  if (file.name.endsWith('.json')) {
    return loadJsonGraph(file, { worker: () => new Worker(new URL('./json.worker', import.meta.url), { type: 'module' }) });
  }
  if (file.name.endsWith('.parquet')) {
    return loadParquetGraph({ links: file, worker: () => new Worker(new URL('./parquet.worker', import.meta.url), { type: 'module' }) });
  }
  if (file.name.endsWith('.arrow')) {
    return loadArrowGraph({ links: file, worker: () => new Worker(new URL('./arrow.worker', import.meta.url), { type: 'module' }) });
  }
  return loadExcelGraph({ links: file, worker: () => new Worker(new URL('./excel.worker', import.meta.url), { type: 'module' }) });
}
