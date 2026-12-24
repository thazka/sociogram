// Filters of the view: each names a set of nodes, and the selection is the
// nodes that are in all of them. Histograms use one filter each.

import { toIndices } from "./indices.js";
import { LegendMethods } from "./legend-methods.js";
import type { SelectOp } from "./pointer.js";
import type { SociogramEvents } from "./types.js";

export abstract class FilterMethods extends LegendMethods {
  readonly #filters = new Map<string, Uint32Array>();
  /** The next selection change is the filters' own. */
  #applying = false;
  #dataPending = false;

  abstract setSelection(indices: ArrayLike<number>, mode?: SelectOp): void;
  abstract clearSelection(): void;

  /**
   * Keep only these nodes (under the name `id`); `undefined` removes the
   * filter. The selection becomes the nodes that pass every filter. A selection
   * made in any other way, or a change of the graph, drops all filters.
   */
  setFilter(id: string, nodes: ArrayLike<number> | undefined): void {
    if (typeof id !== "string" || id === "") throw new RangeError("a filter needs a name");
    const count = this.cameraEngine().node_count();
    if (nodes === undefined) {
      if (!this.#filters.delete(id)) return;
    } else {
      this.#filters.set(id, toIndices(nodes, count));
    }
    this.#applying = true;
    if (this.#filters.size === 0) this.clearSelection();
    else this.setSelection(passing([...this.#filters.values()], count));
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
    this.#tell(reason);
  }

  #tell(reason: "filter" | "selection" | "data"): void {
    this.notify("filterChange", { filters: this.getFilters(), reason });
  }
}

/** The nodes that are in every list. */
function passing(lists: Uint32Array[], count: number): Uint32Array {
  const hits = new Uint32Array(count);
  // A node counts once per list, even if the list names it twice.
  lists.forEach((list, i) => {
    for (const node of list) if (hits[node] === i) hits[node] = i + 1;
  });
  const out: number[] = [];
  for (let node = 0; node < count; node++) if (hits[node] === lists.length) out.push(node);
  return Uint32Array.from(out);
}
