import { describe, expect, it, vi } from "vitest";
import { ClusterMethods } from "../src/cluster-methods.js";
import { clusterIdsOf, MAX_CLUSTERS, NO_CLUSTER, planClusters } from "../src/cluster-spec.js";
import { LabelController } from "../src/label-controller.js";
import type { LabelEngine, LabelStyle, LabelSurface, PlacedLabel } from "../src/label-controller.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

describe("planClusters", () => {
  it("numbers clusters by first appearance and leaves empty values out", () => {
    const plan = planClusters({ values: ["b", "a", null, "b", undefined, Number.NaN, 7, "7"] }, 8);
    expect([...plan.ids]).toEqual([0, 1, NO_CLUSTER, 0, NO_CLUSTER, NO_CLUSTER, 2, 2]);
    expect(plan.names).toEqual(["b", "a", "7"]);
    expect(plan.strength).toBe(0.05);
    expect(plan.labels).toEqual({ show: true, minSize: 24 });
    expect(plan.fixed.length).toBe(9);
    expect(plan.fixed.every(Number.isNaN)).toBe(true);
  });

  it("places named clusters", () => {
    const plan = planClusters({ values: ["a", "b"], positions: { b: [3, -4] }, strength: 2, labels: { minSize: 10 } }, 2);
    expect(Number.isNaN(plan.fixed[0])).toBe(true);
    expect([...plan.fixed.slice(3)]).toEqual([3, -4, 0]);
    const deep = planClusters({ values: ["a"], positions: { a: [3, -4, 5] } }, 1);
    expect([...deep.fixed]).toEqual([3, -4, 5]);
    expect(plan.strength).toBe(2);
    expect(plan.labels).toEqual({ show: true, minSize: 10 });
    expect(planClusters({ values: ["a"], labels: false }, 1).labels.show).toBe(false);
  });

  it("refuses bad input", () => {
    const bad: [unknown, number][] = [
      [{ values: ["a"] }, 2],
      [{}, 1],
      [{ values: ["a"], strength: -1 }, 1],
      [{ values: ["a"], strength: 1001 }, 1],
      [{ values: ["a"], strength: Number.NaN }, 1],
      [{ values: ["a"], positions: { z: [0, 0] } }, 1],
      [{ values: ["a"], positions: { a: [0] } }, 1],
      [{ values: ["a"], positions: { a: [0, 0, 0, 0] } }, 1],
      [{ values: ["a"], positions: { a: [0, 0, Infinity] } }, 1],
      [{ values: ["a"], positions: { a: [0, Number.NaN] } }, 1],
      [{ values: ["a"], labels: { minSize: -1 } }, 1],
      [{ values: ["a"], labels: { size: 3 } }, 1],
      [{ values: ["a"], colour: 1 }, 1],
      [null, 1],
    ];
    for (const [spec, count] of bad) expect(() => planClusters(spec as never, count)).toThrow(RangeError);
  });

  it("refuses more clusters than the engine takes", () => {
    const values = Array.from({ length: MAX_CLUSTERS + 1 }, (_, i) => i);
    expect(() => planClusters({ values }, values.length)).toThrow(RangeError);
    const ok = values.slice(0, MAX_CLUSTERS);
    expect(planClusters({ values: ok }, ok.length).names.length).toBe(MAX_CLUSTERS);
  });
});

describe("clusterIdsOf", () => {
  const index = new Map([
    ["a", 0],
    ["7", 1],
  ]);
  it("looks names up, numbers as text", () => {
    expect([...clusterIdsOf(["a", 7, null], index, 3)]).toEqual([0, 1, NO_CLUSTER]);
  });
  it("refuses unknown names and a wrong count", () => {
    expect(() => clusterIdsOf(["z"], index, 1)).toThrow(RangeError);
    expect(() => clusterIdsOf(["a"], index, 2)).toThrow(RangeError);
  });
});

function setup() {
  const engine = {
    node_count: () => 3,
    set_clusters: vi.fn(),
    clear_clusters: vi.fn(),
  };
  const named: unknown[] = [];
  class Probe extends ClusterMethods {
    protected cancelGesture(): void {}
    protected cameraEngine(): Sociogram {
      return engine as unknown as Sociogram;
    }
    protected cameraRatio(): number {
      return 1;
    }
    protected labelCanvas(): HTMLCanvasElement {
      return {} as HTMLCanvasElement;
    }
    protected emitLink(): void {}
    protected override labelsClusters(c: Parameters<ClusterMethods["labelsClusters"]>[0]): void {
      named.push(c);
    }
    add(values: Parameters<ClusterMethods["addedClusters"]>[0], count: number) {
      return this.addedClusters(values, count);
    }
    rebuilt() {
      this.clustersChanged(true);
    }
  }
  return { view: new Probe(), engine, named };
}

describe("setClusters", () => {
  it("hands the engine numbers and names the clusters on screen", () => {
    const { view, engine, named } = setup();
    view.setClusters({ values: ["x", "y", "x"], strength: 1 });
    expect(engine.set_clusters).toHaveBeenCalledWith(Uint32Array.of(0, 1, 0), 2, expect.any(Float32Array), 1);
    expect(view.getClusterNames()).toEqual(["x", "y"]);
    expect(named.at(-1)).toEqual({ names: ["x", "y"], minSize: 24 });
  });

  it("changes nothing for bad input", () => {
    const { view, engine, named } = setup();
    expect(() => view.setClusters({ values: ["x"] })).toThrow(RangeError);
    expect(engine.set_clusters).not.toHaveBeenCalled();
    expect(named).toEqual([]);
  });

  it("removes clusters with null, and a rebuilt graph has none", () => {
    const { view, engine, named } = setup();
    view.setClusters({ values: ["x", "y", "x"], labels: false });
    expect(named.at(-1)).toBeUndefined();
    view.setClusters(null);
    expect(engine.clear_clusters).toHaveBeenCalled();
    expect(view.getClusterNames()).toEqual([]);
    view.setClusters({ values: ["x", "y", "x"] });
    view.rebuilt();
    expect(view.getClusterNames()).toEqual([]);
  });

  it("maps clusters of added nodes by name, and needs clusters", () => {
    const { view } = setup();
    expect(() => view.add(["x"], 1)).toThrow(RangeError);
    expect(view.add(undefined, 2)).toEqual(new Uint32Array(0));
    view.setClusters({ values: ["x", "y", "x"] });
    expect([...view.add(["y", null], 2)]).toEqual([1, NO_CLUSTER]);
    expect(() => view.add(["q"], 1)).toThrow(RangeError);
  });
});

describe("cluster names on screen", () => {
  const style: LabelStyle = {
    prefix: "normal 400",
    family: "sans-serif",
    size: 10,
    color: "white",
    background: "rgba(0, 0, 0, 0)",
    padX: 2,
    padY: 1,
    offset: 5,
    lineHeight: 13,
  };
  function run(found: number[], names = ["north", "south"], minSize = 20) {
    const placed: PlacedLabel[][] = [];
    const surface: LabelSurface = {
      style: () => style,
      measure: (text, look) => text.length * look.size * 0.6,
      place: (items) => void placed.push([...items]),
      destroy: () => {},
    };
    const controller = new LabelController(surface);
    controller.setClusters({ names, minSize });
    const engine = {
      camera: () => [0, 0, 1],
      label_picks: () => [],
      world_to_screen: () => [0, 0],
      cluster_labels: () => Float32Array.from(found),
    } as unknown as LabelEngine;
    controller.update(engine, 2, false);
    return placed.at(-1) ?? [];
  }

  it("draws the name centred on the cluster, larger", () => {
    // x, y, cluster, radius, nodes in buffer pixels; ratio 2.
    const [label] = run([200, 100, 1, 80, 5]);
    expect(label?.text).toBe("south");
    expect(label?.emphasis).toBe(true);
    expect((label?.left ?? 0) + (label?.width ?? 0) / 2).toBeCloseTo(100);
    expect((label?.top ?? 0) + (label?.height ?? 0) / 2).toBeCloseTo(50);
    expect(label?.height).toBeCloseTo(13 * 1.25 + 2);
  });

  it("hides small clusters and unknown ones", () => {
    expect(run([200, 100, 0, 30, 5])).toEqual([]); // 15 css px < 20
    expect(run([200, 100, 5, 80, 5])).toEqual([]);
  });

  it("is active even without node labels", () => {
    const surface = { style: () => style, measure: () => 10, place: () => {}, destroy: () => {} };
    const controller = new LabelController(surface);
    expect(controller.active).toBe(false);
    controller.setClusters({ names: ["a"], minSize: 0 });
    expect(controller.active).toBe(true);
  });
});
