// Filters of the view: each names a set of nodes, and the selection is the
// nodes that are in all of them. A filter about links names those as well, and
// the other links are greyed. Histograms and timelines use one filter each.

import { toIndices } from "./indices.js";
import { LegendMethods } from "./legend-methods.js";
import type { SelectOp } from "./pointer.js";
import type { SociogramEvents } from "./types.js";

interface Filter {
  nodes: Uint32Array;
  links: Uint32Array | undefined;
}

export abstract class FilterMethods extends LegendMethods {
  readonly #filters = new Map<string, Filter>();
  /** The engine greys links for the filters. */
  #linksFiltered = false;
  /** The next selection change is the filters' own. */
  #applying = false;
  #dataPending = false;

  abstract setSelection(indices: ArrayLike<number>, mode?: SelectOp): void;
  abstract clearSelection(): void;

  /**
   * Keep only these nodes (under the name `id`); `undefined` removes the
   * filter. The selection becomes the nodes that pass every filter. A selection
   * made in any other way, or a change of the graph, drops all filters.
   *
   * With `links`, links that are not listed are greyed even between two
   * selected nodes; with several such filters a link has to be in all of them.
   */
  setFilter(id: string, nodes: ArrayLike<number> | undefined, links?: ArrayLike<number>): void {
    if (typeof id !== "string" || id === "") throw new RangeError("a filter needs a name");
    const engine = this.cameraEngine();
    const count = engine.node_count();
    if (nodes === undefined) {
      if (!this.#filters.delete(id)) return;
    } else {
      this.#filters.set(id, { nodes: toIndices(nodes, count), links: links === undefined ? undefined : toIndices(links, engine.edge_count(), "link") });
    }
    const filters = [...this.#filters.values()];
    // Before the selection: its listeners find everything in place.
    this.#filterLinks(filters.flatMap((f) => (f.links === undefined ? [] : [f.links])));
    this.#applying = true;
    if (filters.length === 0) this.clearSelection();
    else this.setSelection(passing(filters.map((f) => f.nodes), count));
    this.#tell("filter");
  }

  /** The names of the filters in force. */
  getFilters(): string[] {
    return [...this.#filters.keys()];
  }

  /** Number of links of every node (self-loops not counted). */
  getDegrees(): Uint32Array {
    return this.cameraEngine().degrees();
  }

  /** The nodes at either end of these links, each once. */
  getNodesOfLinks(links: ArrayLike<number>): Uint32Array {
    const engine = this.cameraEngine();
    return engine.nodes_of_links(toIndices(links, engine.edge_count(), "link"));
  }

  /** The selection changed; if the filters did not do it, they no longer hold. */
  protected selectionReplaced(): void {
    if (this.#applying) {
      this.#applying = false;
      return;
    }
    this.#drop("selection");
  }

  /** The graph changed: node indices in the filters may be wrong now. */
  protected filtersGraphChanged(): void {
    this.#drop("data");
  }

  /** The graph or its columns changed: one `dataChange` after a run of changes. */
  protected override dataChanged(): void {
    if (this.#dataPending) return;
    this.#dataPending = true;
    queueMicrotask(() => {
      this.#dataPending = false;
      if (!this.destroyed) this.notify("dataChange");
    });
  }

  #drop(reason: "selection" | "data"): void {
    if (this.#filters.size === 0) return;
    this.#filters.clear();
    this.#filterLinks([]);
    this.#tell(reason);
  }

  #filterLinks(lists: Uint32Array[]): void {
    if (lists.length === 0 && !this.#linksFiltered) return;
    const engine = this.cameraEngine();
    this.#linksFiltered = lists.length > 0;
    if (lists.length === 0) engine.clear_link_filter();
    else engine.set_link_filter(lists.length === 1 ? (lists[0] as Uint32Array) : passing(lists, engine.edge_count()));
  }

  #tell(reason: "filter" | "selection" | "data"): void {
    this.notify("filterChange", { filters: this.getFilters(), reason });
  }
}

/** The items, of `count`, that are in every list. */
function passing(lists: Uint32Array[], count: number): Uint32Array {
  const hits = new Uint32Array(count);
  // An item counts once per list, even if the list names it twice.
  lists.forEach((list, i) => {
    for (const item of list) if (hits[item] === i) hits[item] = i + 1;
  });
  const out: number[] = [];
  for (let item = 0; item < count; item++) if (hits[item] === lists.length) out.push(item);
  return Uint32Array.from(out);
}
