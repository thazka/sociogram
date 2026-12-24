// Node columns and text search for `SociogramView`, in their own base class so
// the view file stays small. The matching itself is in `search.ts`.

import { carry } from "./carry.js";
import { ClusterMethods } from "./cluster-methods.js";
import { pick, planSearch, scan } from "./search.js";
import type { Column, FindOptions, NodeData, SearchOptions, SearchResult, SearchRow, TextCache } from "./search.js";

/** Names a column cannot take: `label` is the node's text, `index` the node. */
const RESERVED = ["label", "index"];
const DEFAULT_ROWS = 100;
/** Zoom for a single revealed match. */
const REVEAL_ZOOM = 3;

function checkColumns(data: NodeData, length: number, what: string): [string, ArrayLike<unknown>][] {
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new RangeError(`${what} must be an object of columns`);
  return Object.entries(data).map(([name, values]) => {
    if (RESERVED.includes(name)) throw new RangeError(`${what} cannot have a column named "${name}"`);
    if (typeof values !== "object" || values === null || values.length !== length) {
      throw new RangeError(`${what}.${name} needs one entry per node (${length})`);
    }
    return [name, values];
  });
}

export abstract class SearchMethods extends ClusterMethods {
  #data: NodeData = {};
  #cache: TextCache = new WeakMap();
  /** Grows with every change of the data: a search started before it is stale. */
  #version = 0;

  abstract get destroyed(): boolean;
  /** The graph or its columns changed. */
  protected dataChanged(): void {}

  /** Changes whenever the graph's data does: node indices kept from before may then be wrong. */
  get dataVersion(): number {
    return this.#version;
  }

  /**
   * Columns about the nodes, one entry per node, for `searchNodes` and
   * `findNodes` (not copied: do not change them afterwards). The labels are the
   * column `"label"`. `undefined` removes them. Bad input throws `RangeError`.
   */
  setNodeData(data: NodeData | undefined): void {
    const nodes = this.cameraEngine().node_count();
    this.planNodeData(data, nodes)();
  }

  getNodeData(): NodeData {
    return this.#data;
  }

  /** The nodes that match, as rows. See {@link SearchOptions}. */
  async searchNodes(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const columns = this.#columns();
    const returned = pick(columns, options?.returnFields, "returnFields");
    const found = await this.#search(query, options, columns, DEFAULT_ROWS, true);
    const rows = Array.from(found.page, (index) => {
      const row: SearchRow = { index };
      for (const { name, values } of returned) row[name] = values[index];
      return row;
    });
    return { rows, totalCount: found.totalCount };
  }

  /** The nodes that match, all of them unless `limit` says otherwise. */
  async findNodes(query: string, options: FindOptions = {}): Promise<Uint32Array> {
    return (await this.#search(query, options, this.#columns(), Number.POSITIVE_INFINITY, false)).page;
  }

  /** Columns that come with new data: checked before it is set; the result puts them in place. */
  protected planNodeData(data: NodeData | undefined, nodes: number): () => void {
    const entries = data === undefined ? [] : checkColumns(data, nodes, "nodeData");
    return () => this.#use(Object.fromEntries(entries));
  }

  /** Check the columns of nodes about to be added; the result applies the change of the graph. */
  protected planAddedData(added: NodeData | undefined, count: number): (nodeMap: Int32Array, nodes: number) => void {
    const entries = added === undefined ? [] : checkColumns(added, count, "addNodes.data");
    for (const [name] of entries) {
      if (!Object.hasOwn(this.#data, name)) throw new RangeError(`addNodes.data.${name} is not a column of the data`);
    }
    const byName = new Map(entries);
    return (nodeMap, nodes) => {
      const next = Object.entries(this.#data).map(([name, values]) => {
        const out = carry<unknown>(values, nodeMap, nodes, undefined);
        const fresh = byName.get(name);
        if (fresh !== undefined) for (let i = 0; i < count; i++) out[nodes - count + i] = fresh[i];
        return [name, out] as const;
      });
      this.#use(Object.fromEntries(next));
    };
  }

  #use(data: NodeData): void {
    this.#data = data;
    this.#cache = new WeakMap();
    this.#version++;
    this.dataChanged();
  }

  #columns(): Column[] {
    const labels = this.labelTexts();
    const columns: Column[] = labels === undefined ? [] : [{ name: "label", values: labels }];
    for (const [name, values] of Object.entries(this.#data)) columns.push({ name, values });
    return columns;
  }

  async #search(
    query: string,
    options: SearchOptions,
    columns: Column[],
    limit: number,
    rows: boolean,
  ): Promise<{ page: Uint32Array; totalCount: number }> {
    const nodes = this.cameraEngine().node_count();
    const plan = planSearch(query, options, columns, limit, rows);
    const reveal = revealOptions(options.reveal);
    const version = this.#version;
    const { signal } = options;
    const check = (): void => {
      signal?.throwIfAborted();
      if (this.destroyed) throw new DOMException("the view was destroyed during the search", "AbortError");
      if (version !== this.#version) throw new DOMException("the data changed during the search", "AbortError");
    };
    const found = await scan(plan, nodes, this.#cache, check);
    // The host may have changed things between the scan and this line.
    check();
    if (reveal !== undefined && found.totalCount > 0) {
      if (found.totalCount === 1) this.zoomToNode(found.indices[0] as number, reveal);
      else this.fitViewToNodes(found.indices, reveal.duration === undefined ? {} : { duration: reveal.duration });
    }
    const end = Math.min(found.indices.length, plan.offset + plan.limit);
    return { page: found.indices.slice(plan.offset, end), totalCount: found.totalCount };
  }
}

/** Checked before the scan, so a bad value is reported even when nothing matches. */
function revealOptions(reveal: FindOptions["reveal"]): { zoom: number; duration?: number } | undefined {
  if (reveal === undefined || reveal === false) return undefined;
  const given = reveal === true ? {} : reveal;
  const zoom = given.zoom ?? REVEAL_ZOOM;
  if (!Number.isFinite(zoom) || zoom <= 0) throw new RangeError("reveal.zoom must be a positive number");
  const { duration } = given;
  if (duration === undefined) return { zoom };
  if (!Number.isFinite(duration) || duration < 0) throw new RangeError("reveal.duration must be at least 0 milliseconds");
  return { zoom, duration };
}
