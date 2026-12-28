import { describe, expect, it, vi } from "vitest";
import { carry } from "../src/carry.js";
import { DataMethods } from "../src/data-methods.js";
import type { GraphChange } from "../src/types.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

const REMOVED = 0xffff_ffff;

/** Three nodes and two links; `update_data` answers as if node 1 were removed. */
function setup() {
  let nodes = 3;
  let links = 2;
  const calls: string[] = [];
  const engine = {
    node_count: () => nodes,
    edge_count: () => links,
    selection_active: () => true,
    update_data: vi.fn((add: number) => {
      calls.push("update");
      nodes = 2 + add;
      links = 0;
      return Uint32Array.from([0, REMOVED, 1, REMOVED, REMOVED]);
    }),
    reset_node_colors: vi.fn(),
    style_node_colors: vi.fn(),
    style_node_sizes: vi.fn(),
    legend: vi.fn(() => {
      calls.push("legend");
      return new Float32Array(0);
    }),
    set_link_arrows: vi.fn(),
  };
  class Probe extends DataMethods {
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
    protected styleEngine(): Sociogram {
      return engine as unknown as Sociogram;
    }
    protected notify(): void {}
    setSelection(): void {}
    clearSelection(): void {}
    protected imageFailed(): void {}
    protected emitLink(): void {}
    protected cancelGesture(): void {
      calls.push("cancel");
    }
    protected graphChanged(hadSelection: boolean): void {
      calls.push(`changed ${hadSelection}`);
    }
  }
  return { view: new Probe(), engine, calls };
}

describe("updateData", () => {
  it("sends flat lists and reads back where everything went", () => {
    const { view, engine, calls } = setup();
    const done = view.updateData({ addNodes: { count: 1, sizes: Float32Array.of(4) }, addLinks: [2, 3], removeNodes: [1] });
    const empty = new Float32Array(0);
    expect(engine.update_data).toHaveBeenCalledWith(1, empty, Float32Array.of(4), empty, empty, Uint32Array.of(2, 3), Uint32Array.of(1), new Uint32Array(0), new Uint32Array(0), Number.NaN, empty);
    expect([...done.nodeMap]).toEqual([0, -1, 1]);
    expect([...done.linkMap]).toEqual([-1, -1]);
    expect(calls).toEqual(["cancel", "update", "changed true"]);
  });

  it("sends the third coordinate of added nodes", () => {
    const { view, engine } = setup();
    view.updateData({ addNodes: { count: 1, positions: Float32Array.of(1, 2), positionsZ: Float32Array.of(3) } });
    expect((engine.update_data.mock.calls.at(-1) as unknown[] | undefined)?.[10]).toEqual(Float32Array.of(3));
  });

  it("passes the impulse on, NaN meaning the default, and refuses a bad one", () => {
    const { view, engine } = setup();
    view.updateData({ addNodes: { count: 1 }, impulse: 0 });
    expect((engine.update_data.mock.calls.at(-1) as unknown[] | undefined)?.[9]).toBe(0);
    view.updateData({ impulse: 0.8 });
    expect((engine.update_data.mock.calls.at(-1) as unknown[] | undefined)?.[9]).toBe(0.8);
    for (const impulse of [-0.1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => view.updateData({ impulse }), String(impulse)).toThrow(RangeError);
    }
  });

  it("moves the node columns with their nodes, and checks the new values first", () => {
    const { view, calls } = setup();
    view.setNodeData({ team: ["a", "b", "c"] });
    expect(() => view.updateData({ addNodes: { count: 1, data: { city: ["x"] } } })).toThrow(RangeError);
    expect(calls).toEqual([]);
    view.updateData({ addNodes: { count: 1, data: { team: ["d"] } }, removeNodes: [1] });
    expect(view.getNodeData()).toEqual({ team: ["a", "c", "d"] });
  });

  it("refuses bad input before the engine or a drag is touched", () => {
    const { view, calls } = setup();
    const bad: GraphChange[] = [
      { removeNodes: [3] },
      { removeNodes: [-1] },
      { removeLinks: [2] },
      { addLinks: [0] },
      { addLinks: [0, 3] },
      { addLinks: [0, 1], removeNodes: [1] },
      { addNodes: { count: -1 } },
      { addNodes: { count: 1.5 } },
      { addNodes: { count: 1, positions: Float32Array.of(0) } },
      { addNodes: { count: 1, colors: Float32Array.of(0, 0, Number.NaN, 1) } },
      { addNodes: { count: 1, labels: [] } },
      { addNodes: { count: 1, positionsZ: Float32Array.of(1) } },
      { addNodes: { count: 1, positions: Float32Array.of(0, 0), positionsZ: Float32Array.of(1, 2) } },
      { addNode: { count: 1 } } as unknown as GraphChange,
      { addNodes: { count: 1, color: 1 } } as unknown as GraphChange,
    ];
    for (const change of bad) expect(() => view.updateData(change), JSON.stringify(change)).toThrow(RangeError);
    expect(calls).toEqual([]);
  });

  it("applies styles without per-item values again, and leaves the others to the engine", () => {
    const { view, engine } = setup();
    view.setNodeColors({ strategy: "degree" });
    view.setNodeSizes({ strategy: "direct", values: [1, 2, 3] });
    view.setLinkArrows({ default: true });
    view.updateData({ removeNodes: [1] });
    expect(engine.style_node_colors).toHaveBeenCalledTimes(2);
    expect(engine.set_link_arrows).toHaveBeenCalledTimes(2);
    expect(engine.style_node_sizes).toHaveBeenCalledTimes(1);
  });

  it("works out the scale of a per-item style before the graph changes under it", () => {
    const { view, calls } = setup();
    view.setNodeColors({ strategy: "continuous", values: [1, 2, 3] });
    view.updateData({ removeNodes: [1] });
    expect(calls).toEqual(["cancel", "legend", "update", "changed true"]);
  });

  it("forgets a style that was removed again", () => {
    const { view, engine } = setup();
    view.setNodeColors({ strategy: "degree" });
    view.setNodeColors(undefined);
    view.updateData({ removeNodes: [1] });
    expect(engine.style_node_colors).toHaveBeenCalledTimes(1);
    expect(engine.reset_node_colors).toHaveBeenCalledTimes(1);
  });
});

describe("carry", () => {
  it("moves values with their items and fills the new ones", () => {
    expect(carry(["a", "b", "c"], Int32Array.of(0, -1, 1), 3, "new")).toEqual(["a", "c", "new"]);
  });
});
