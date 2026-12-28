import { describe, expect, it } from "vitest";
import { FilterMethods } from "../src/filter-methods.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

function setup() {
  let selected: number[] | undefined;
  const events: string[] = [];
  let links: number[] | undefined;
  const engine = {
    node_count: () => 5,
    edge_count: () => 6,
    set_link_filter: (l: Uint32Array) => void (links = [...l]),
    clear_link_filter: () => void (links = undefined),
  };
  class Probe extends FilterMethods {
    protected cancelGesture(): void {}
    get destroyed(): boolean {
      return false;
    }
    protected cameraEngine(): Sociogram {
      return engine as unknown as Sociogram;
    }
    protected cameraRatio(): number {
      return 1;
    }
    protected labelCanvas(): HTMLCanvasElement {
      return {} as HTMLCanvasElement;
    }
    setSelection(nodes: ArrayLike<number>): void {
      selected = Array.from(nodes);
      this.selectionReplaced();
    }
    clearSelection(): void {
      selected = undefined;
      this.selectionReplaced();
    }
    protected notify(event: string, ...args: unknown[]): void {
      const e = args[0] as { filters: string[]; reason: string } | undefined;
      events.push(e === undefined ? event : `${e.reason}:${e.filters.join("+")}`);
    }
    graph = () => this.filtersGraphChanged();
    columns = () => this.dataChanged();
  }
  return { view: new Probe(), events, selected: () => selected, links: () => links };
}

describe("filters", () => {
  it("selects the nodes that pass every filter", () => {
    const { view, events, selected } = setup();
    view.setFilter("a", [0, 1, 2, 2]);
    expect(selected()).toEqual([0, 1, 2]);
    view.setFilter("b", [2, 3, 1]);
    expect(selected()).toEqual([1, 2]);
    view.setFilter("a", [0]);
    expect(selected()).toEqual([]); // nothing passes: still a selection, so all is dimmed
    view.setFilter("a", undefined);
    expect(selected()).toEqual([1, 2, 3]);
    view.setFilter("b", undefined);
    expect(selected()).toBeUndefined();
    expect(events).toEqual(["filter:a", "filter:a+b", "filter:a+b", "filter:b", "filter:"]);
  });

  it("drops the filters when something else selects or the graph changes", () => {
    const { view, events } = setup();
    view.setFilter("a", [0]);
    view.setSelection([4]);
    expect(view.getFilters()).toEqual([]);
    view.setFilter("a", [0]);
    view.graph();
    expect(events).toEqual(["filter:a", "selection:", "filter:a", "data:"]);
  });

  it("does nothing for removing a filter that is not there, and refuses bad input", () => {
    const { view, events, selected } = setup();
    view.setSelection([3]);
    view.setFilter("a", undefined);
    expect(selected()).toEqual([3]);
    expect(events).toEqual([]);
    expect(() => view.setFilter("", [0])).toThrow(RangeError);
    expect(() => view.setFilter("a", [9])).toThrow(RangeError);
    expect(view.getFilters()).toEqual([]);
  });

  it("greys the links outside every filter that is about links", () => {
    const { view, selected, links } = setup();
    view.setFilter("nodes", [0, 1, 2]);
    expect(links()).toBeUndefined();
    view.setFilter("a", [0, 1], [5, 3, 1]);
    expect([selected(), links()]).toEqual([[0, 1], [5, 3, 1]]);
    view.setFilter("b", [1, 2], [1, 2, 3]);
    expect([selected(), links()]).toEqual([[1], [1, 3]]);
    view.setFilter("a", undefined);
    expect(links()).toEqual([1, 2, 3]);
    expect(() => view.setFilter("b", [1], [6])).toThrow(/link/);
    view.setSelection([4]);
    expect(links()).toBeUndefined();
    view.setFilter("a", [], []);
    expect(links()).toEqual([]);
    view.graph();
    expect(links()).toBeUndefined();
  });

  it("tells once after a run of data changes", async () => {
    const { view, events } = setup();
    view.columns();
    view.columns();
    await Promise.resolve();
    expect(events).toEqual(["dataChange"]);
  });
});
