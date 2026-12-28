import { describe, expect, it, vi } from "vitest";
import { formatValue, legendData, parseScale, pickedItems, type Scale } from "../src/legend-data.js";
import { LegendMethods } from "../src/legend-methods.js";
import { planNodeColors, planNodeSizes } from "../src/style-spec.js";
import type { ColorCall, SizeCall } from "../src/style-spec.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

const red = [1, 0, 0, 1];
const blue = [0, 0, 1, 1];

function scale(part: Partial<Scale> & Pick<Scale, "kind">): Scale {
  return { domain: [0, 5, 10], outputs: Float32Array.from([...red, ...blue]), items: new Float32Array(0), unknown: new Float32Array(0), ...part };
}

describe("legend data", () => {
  it("lists categories in order with their colours and counts, cycling the palette", () => {
    const data = legendData(scale({ kind: "categories", names: ["a", "b", "c"], items: Float32Array.of(0, 2, 0, Number.NaN) }));
    expect(data).toEqual({
      type: "categories",
      categories: [
        { key: "a", label: "a", color: "rgba(255, 0, 0, 1)", count: 2 },
        { key: "c", label: "c", color: "rgba(255, 0, 0, 1)", count: 1 },
      ],
      unknown: { color: "rgba(128, 135, 148, 1)", count: 1 },
    });
  });

  it("counts the values a map has no colour for as unknown", () => {
    const outputs = Float32Array.from([...red, Number.NaN, Number.NaN, Number.NaN, Number.NaN]);
    const data = legendData(scale({ kind: "map", names: ["a", "b"], outputs, items: Float32Array.of(0, 1, 1), unknown: Float32Array.from(blue) }));
    expect(data).toMatchObject({ categories: [{ key: "a", count: 1 }], unknown: { color: "rgba(0, 0, 255, 1)", count: 2 } });
  });

  it("keeps empty buckets and labels them with their bounds", () => {
    const data = legendData(scale({ kind: "buckets", items: Float32Array.of(1, 1) }));
    expect(data).toMatchObject({ categories: [{ key: "0", label: "0 – 5", count: 0 }, { key: "1", label: "5 – 10", count: 2 }] });
  });

  it("gives ranges, the strings behind ranks, and sizes", () => {
    expect(legendData(scale({ kind: "range", domain: [0, 1, 2], names: ["low", "mid", "top"] }))).toMatchObject({
      type: "range",
      min: 0,
      max: 2,
      minLabel: "low",
      maxLabel: "top",
      colors: ["rgba(255, 0, 0, 1)", "rgba(0, 0, 255, 1)"],
    });
    expect(legendData(scale({ kind: "size", outputs: Float32Array.of(2, 12) }))).toEqual({ type: "size", min: 0, mid: 5, max: 10, sizes: [2, 12] });
    expect(legendData(undefined)).toEqual({ type: "none" });
  });

  it("shows values short, without losing whole digits", () => {
    expect([0, 1, 13.2127, 0.001234, -2.5, 12345.6].map(formatValue)).toEqual(["0", "1", "13.2", "0.00123", "-2.5", "12346"]);
  });

  it("reads the engine's flat scale", () => {
    expect(parseScale(new Float32Array(0))).toBeUndefined();
    const found = parseScale(Float32Array.of(1, 2, 3, 2, 4, 5, 6, 7));
    expect(found).toEqual({ domain: [1, 2, 3], outputs: Float32Array.of(4, 5), items: Float32Array.of(6, 7) });
  });

  it("picks a category, a bucket or an end of the scale", () => {
    const items = Float32Array.of(0, 10, 3, 12, -1, Number.NaN);
    expect(pickedItems(scale({ kind: "range", items }), { end: "min" })).toEqual([0, 4]);
    expect(pickedItems(scale({ kind: "size", items }), { end: "max" })).toEqual([1, 3]);
    expect(pickedItems(scale({ kind: "categories", names: ["a", "b"], items: Float32Array.of(1, 0, 1) }), { category: "b" })).toEqual([0, 2]);
    expect(pickedItems(scale({ kind: "buckets", items: Float32Array.of(1, 0) }), { category: "0" })).toEqual([1]);
    expect(pickedItems(scale({ kind: "direction", items: Float32Array.of(0, 2) }), { category: "target" })).toEqual([1]);
    expect(pickedItems(scale({ kind: "categories", names: ["a"], items: Float32Array.of(0) }), { category: "zz" })).toEqual([]);
    expect(pickedItems(scale({ kind: "range", items }), { category: "a" })).toEqual([]);
    expect(pickedItems(undefined, { end: "min" })).toEqual([]);
    expect(() => pickedItems(scale({ kind: "range", items }), { end: "mid" } as never)).toThrow(RangeError);
  });
});

describe("style plans for legends", () => {
  const ctx = { count: 3, hasLinks: true };

  it("remembers names and passes quantile bounds", () => {
    expect(planNodeColors({ values: ["b", "a", "b"] }, ctx).names).toEqual(["b", "a"]);
    expect(planNodeColors({ strategy: "continuous", values: ["b", "a", null] }, ctx).names).toEqual(["a", "b"]);
    const mapped = planNodeColors({ values: ["x", "y", "x"], map: { x: "#f00" } }, ctx);
    expect(mapped.names).toEqual(["x", "y"]);
    expect([...mapped.palette.slice(0, 4)]).toEqual(red);
    expect(mapped.palette[4]).toBeNaN();
    expect(planNodeColors({ strategy: "degree", quantileExtent: [0.1, 0.9] }, ctx)).toMatchObject({ low: 0.1, high: 0.9 });
    expect(planNodeSizes({ strategy: "degree" }, ctx)).toMatchObject({ low: Number.NaN, high: Number.NaN });
    for (const quantileExtent of [[0.5, 0.5], [-0.1, 1], [0, 1.1], [0.1], [Number.NaN, 1]]) {
      expect(() => planNodeSizes({ strategy: "degree", quantileExtent: quantileExtent as [number, number] }, ctx), String(quantileExtent)).toThrow(RangeError);
    }
  });
});

describe("LegendMethods", () => {
  function setup() {
    const engine = {
      legend: vi.fn(() => Float32Array.of(0, 1, 2, 8, ...red, ...blue, 0, 1, 2)),
      nodes_of_links: vi.fn(() => Uint32Array.of(4, 5)),
    };
    const events: string[] = [];
    let destroyed = false;
    class Probe extends LegendMethods {
      protected cancelGesture(): void {}
      get destroyed(): boolean {
        return destroyed;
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
      protected notify(event: string, ..._args: unknown[]): void {
        if (event === "styleChange") events.push("style");
      }
      record = (...args: Parameters<Probe["recordStyle"]>) => this.recordStyle(...args);
      keep = () => this.keepScales();
      carried = (...args: Parameters<Probe["carryScales"]>) => this.carryScales(...args);
    }
    return { view: new Probe(), engine, events, destroy: () => (destroyed = true) };
  }
  const color = (mode: number): ColorCall => ({ mode, values: Float32Array.of(1), direct: new Float32Array(0), palette: new Float32Array(0), unknown: new Float32Array(0), default: new Float32Array(0) });
  const width: SizeCall = { mode: 4, values: new Float32Array(0), min: Number.NaN, max: Number.NaN, default: Number.NaN };

  it("asks the engine once, and only for styles with a scale", () => {
    const { view, engine } = setup();
    expect(view.getLegend("nodeColor")).toEqual({ type: "none" });
    view.record("nodeColor", color(0), {});
    view.record("linkColor", color(1), {});
    expect(view.getLegend("nodeColor")).toEqual({ type: "none" });
    expect(view.getLegend("linkColor")).toEqual({ type: "none" });
    expect(engine.legend).not.toHaveBeenCalled();
    view.record("nodeColor", color(4), {});
    expect(view.getLegend("nodeColor")).toMatchObject({ type: "range", min: 0, max: 2 });
    view.getLegend("nodeColor");
    expect(engine.legend).toHaveBeenCalledTimes(1);
    expect(() => view.getLegend("nodes" as never)).toThrow(RangeError);
  });

  it("gives the nodes of a pick, through the links for link legends", () => {
    const { view, engine } = setup();
    view.record("nodeColor", color(4), {});
    expect([...view.getLegendNodes("nodeColor", { end: "max" })]).toEqual([2]);
    view.record("linkWidth", width, {});
    expect([...view.getLegendNodes("linkWidth", { end: "min" })]).toEqual([4, 5]);
    expect(engine.nodes_of_links).toHaveBeenCalledWith(Uint32Array.of(0));
  });

  it("keeps the scale of per-item styles over a change and moves the items", () => {
    const { view, engine } = setup();
    view.record("nodeColor", color(4), { values: [1] });
    view.record("nodeSize", width, {});
    view.keep();
    expect(engine.legend).toHaveBeenCalledTimes(1); // only the per-item one
    view.carried(Int32Array.of(-1, 0, 1), 3, new Int32Array(0), 0, false);
    expect([...view.getLegendNodes("nodeColor", { end: "max" })]).toEqual([1]);
    expect([...view.getLegendNodes("nodeColor", { end: "min" })]).toEqual([]);
    view.carried(new Int32Array(0), 0, new Int32Array(0), 0, true);
    expect(view.getLegend("nodeColor")).toEqual({ type: "none" });
  });

  it("tells once after a run of changes, and not after destroy", async () => {
    const { view, events, destroy } = setup();
    view.record("nodeColor", color(4), {});
    view.record("nodeColor", undefined, undefined);
    await Promise.resolve();
    expect(events).toEqual(["style"]);
    view.record("nodeColor", color(4), {});
    destroy();
    await Promise.resolve();
    expect(events).toEqual(["style"]);
  });
});
