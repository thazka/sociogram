import { describe, expect, it } from "vitest";
import { parseColor } from "../src/color.js";
import { planLinkColors, planLinkWidths, planNodeColors, planNodeSizes } from "../src/style-spec.js";

const close = (a: ArrayLike<number> | undefined, b: readonly number[]): void => {
  expect(a).toBeDefined();
  expect(a?.length).toBe(b.length);
  b.forEach((v, i) => expect(a?.[i]).toBeCloseTo(v, 3));
};

describe("parsing colours", () => {
  it("reads hex in all four lengths", () => {
    close(parseColor("#f00"), [1, 0, 0, 1]);
    close(parseColor("#ff0000"), [1, 0, 0, 1]);
    close(parseColor("#f008"), [1, 0, 0, 0.5333]);
    close(parseColor("#ff000080"), [1, 0, 0, 0.502]);
    close(parseColor("  #00FF00 "), [0, 1, 0, 1]);
  });

  it("reads rgb() and hsl() with commas, spaces, percentages and alpha", () => {
    close(parseColor("rgb(255, 0, 0)"), [1, 0, 0, 1]);
    close(parseColor("rgba(0,0,255,0.5)"), [0, 0, 1, 0.5]);
    close(parseColor("rgb(100% 0% 0% / 25%)"), [1, 0, 0, 0.25]);
    close(parseColor("hsl(0, 100%, 50%)"), [1, 0, 0, 1]);
    close(parseColor("hsl(120 100% 25%)"), [0, 0.5, 0, 1]);
    close(parseColor("hsla(240, 100%, 50%, 0.4)"), [0, 0, 1, 0.4]);
    close(parseColor("transparent"), [0, 0, 0, 0]);
  });

  it("reads arrays from 0 to 1", () => {
    close(parseColor([1, 0.5, 0]), [1, 0.5, 0, 1]);
    close(parseColor([0, 0, 0, 0.25]), [0, 0, 0, 0.25]);
    close(parseColor(new Float32Array([1, 0, 0, 1])), [1, 0, 0, 1]);
  });

  it("refuses what is not a colour", () => {
    for (const bad of ["#12", "#12345", "#gggggg", "rgb(300, 0, 0)", "rgb(1, 2)", "rgb(1, 2, 3, 4, 5)", "hsl(0, 200%, 50%)", "", "(1, 2, 3)", "rgb(a, b, c)", 5, null, undefined, {}, [1, 2], [1, 2, 3, 4, 5], [2, 0, 0], [Number.NaN, 0, 0], ["a", "b", "c"]]) {
      expect(parseColor(bad, () => undefined), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it("asks a resolver for names and only trusts what it parses", () => {
    expect(parseColor("tomato", (n) => (n === "tomato" ? "#ff6347" : undefined))).toBeDefined();
    close(parseColor("tomato", () => "rgba(255, 99, 71, 0.5)"), [1, 0.388, 0.278, 0.5]);
    expect(parseColor("nonsense", () => undefined)).toBeUndefined();
    expect(parseColor("tomato", () => "not a colour")).toBeUndefined();
  });

  it("does not know names without a browser", () => {
    expect(parseColor("red")).toBeUndefined();
  });
});

const nodes = { count: 4, hasLinks: true };
const noLinks = { count: 4, hasLinks: false };

describe("choosing a node colour strategy", () => {
  it("follows the documented order when none is given", () => {
    expect(planNodeColors({ fn: () => "red" }, nodes).mode).toBe(1); // direct
    expect(planNodeColors({ map: { a: "#ff0000" }, values: ["a", "b", "a", "b"] }, nodes).mode).toBe(1); // map is direct colours
    expect(planNodeColors({ values: [1, 2, 3, 4] }, nodes).mode).toBe(4); // continuous
    expect(planNodeColors({ values: ["a", "b", "a", "b"] }, nodes).mode).toBe(2); // categories
    expect(planNodeColors({}, nodes).mode).toBe(5); // degree
    expect(planNodeColors({}, noLinks).mode).toBe(0); // single
  });

  it("can be forced", () => {
    expect(planNodeColors({ strategy: "preciseDegree" }, noLinks).mode).toBe(6);
    expect(planNodeColors({ strategy: "linkDirection" }, nodes).mode).toBe(7);
    expect(planNodeColors({ strategy: "single", default: "#00ff00" }, nodes).default).toEqual(Float32Array.from([0, 1, 0, 1]));
  });
});

describe("node colour values", () => {
  it("numbers the categories in the order they first appear", () => {
    const c = planNodeColors({ strategy: "categorical", values: ["b", "a", "b", null] }, nodes);
    expect(c.mode).toBe(2);
    expect(Array.from(c.values.slice(0, 3))).toEqual([0, 1, 0]);
    expect(c.values[3]).toBeNaN();
  });

  it("buckets numbers when asked for categories", () => {
    const c = planNodeColors({ strategy: "categorical", values: [1, 5, 10, 20], palette: ["red", "blue"].map((_, i) => (i ? [0, 0, 1] : [1, 0, 0])) as never }, nodes);
    expect(c.mode).toBe(3);
    expect(Array.from(c.values)).toEqual([1, 5, 10, 20]);
    expect(c.palette.length).toBe(8);
  });

  it("makes a gradient of text by sorted order", () => {
    const c = planNodeColors({ strategy: "continuous", values: ["c", "a", "b", "a"] }, nodes);
    expect(Array.from(c.values)).toEqual([2, 0, 1, 0]);
  });

  it("keeps numbers as they are for a gradient and turns the rest into missing values", () => {
    const c = planNodeColors({ strategy: "continuous", values: [1, "x", null, 4] }, nodes);
    // Mixed values count as text, so they are ranked.
    expect(c.values[2]).toBeNaN();
    const d = planNodeColors({ values: [1, null, undefined, 4] }, nodes);
    expect(d.mode).toBe(4);
    expect(d.values[0]).toBe(1);
    expect(d.values[1]).toBeNaN();
  });

  it("maps values to colours and leaves the rest unknown", () => {
    const c = planNodeColors({ strategy: "map", values: ["a", "b", "zzz", null], map: { a: "#ff0000", b: [0, 0, 1] } }, nodes);
    expect(c.mode).toBe(1);
    expect(Array.from(c.direct.slice(0, 8))).toEqual([1, 0, 0, 1, 0, 0, 1, 1]);
    expect(c.direct[8]).toBeNaN();
    expect(c.direct[12]).toBeNaN();
    expect(() => planNodeColors({ strategy: "map", values: ["a", "b", "a", "b"], map: { a: "no" } }, nodes)).toThrow(RangeError);
    expect(() => planNodeColors({ strategy: "map", values: ["a", "b", "a", "b"] }, nodes)).toThrow(RangeError);
  });

  it("calls a function with the value and the index", () => {
    const seen: Array<[unknown, number]> = [];
    const c = planNodeColors(
      {
        values: [5, 15, 8, 20],
        fn: (v, i) => {
          seen.push([v, i]);
          return (v as number) > 10 ? "#ff0000" : undefined;
        },
      },
      nodes,
    );
    expect(seen).toEqual([[5, 0], [15, 1], [8, 2], [20, 3]]);
    expect(c.mode).toBe(1);
    expect(c.direct[0]).toBeNaN();
    expect(Array.from(c.direct.slice(4, 8))).toEqual([1, 0, 0, 1]);
  });

  it("reads colours straight from the values for the direct strategy", () => {
    const c = planNodeColors({ strategy: "direct", values: ["#00ff00", "bad", [0, 0, 1], null] }, nodes);
    expect(Array.from(c.direct.slice(0, 4))).toEqual([0, 1, 0, 1]);
    expect(c.direct[4]).toBeNaN();
    expect(Array.from(c.direct.slice(8, 12))).toEqual([0, 0, 1, 1]);
    expect(c.direct[12]).toBeNaN();
  });

  it("parses the palette and the unknown colour", () => {
    const c = planNodeColors({ strategy: "degree", palette: ["#ff0000", "rgb(0, 0, 255)"], unknown: "#808080" }, nodes);
    expect(Array.from(c.palette)).toEqual([1, 0, 0, 1, 0, 0, 1, 1]);
    close(c.unknown, [0.502, 0.502, 0.502, 1]);
    expect(planNodeColors({ strategy: "degree" }, nodes).palette.length).toBe(0);
  });

  it("rejects bad input and changes nothing", () => {
    const bad: Array<[string, () => unknown]> = [
      ["unknown strategy", () => planNodeColors({ strategy: "rainbow" as never }, nodes)],
      ["unknown key", () => planNodeColors({ colour: "red" } as never, nodes)],
      ["no object", () => planNodeColors(null as never, nodes)],
      ["no values", () => planNodeColors({ strategy: "categorical" }, nodes)],
      ["wrong length", () => planNodeColors({ strategy: "continuous", values: [1, 2] }, nodes)],
      ["bad palette", () => planNodeColors({ strategy: "degree", palette: ["red", "nope(1)"] }, nodes)],
      ["bad unknown", () => planNodeColors({ strategy: "degree", unknown: "nope(1)" }, nodes)],
      ["bad default", () => planNodeColors({ strategy: "single", default: 5 as never }, nodes)],
      ["fn with wrong length values", () => planNodeColors({ values: [1], fn: () => "red" }, nodes)],
    ];
    for (const [name, call] of bad) expect(call, name).toThrow(RangeError);
  });
});

describe("node sizes", () => {
  it("chooses a strategy like the documentation says", () => {
    expect(planNodeSizes({ fn: () => 3 }, nodes).mode).toBe(1);
    expect(planNodeSizes({ values: [1, 2, 3, 4] }, nodes).mode).toBe(2);
    expect(planNodeSizes({}, nodes).mode).toBe(3);
    expect(planNodeSizes({}, noLinks).mode).toBe(0);
    expect(planNodeSizes({ strategy: "preciseDegree" }, noLinks).mode).toBe(4);
  });

  it("passes numbers, the range and the default on, and turns the rest into missing values", () => {
    const s = planNodeSizes({ strategy: "auto", values: [1, "x", null, 4], range: [3, 9], default: 6 }, nodes);
    expect(Array.from(s.values.slice(0, 1))).toEqual([1]);
    expect(s.values[1]).toBeNaN();
    expect(s.values[2]).toBeNaN();
    expect([s.min, s.max, s.default]).toEqual([3, 9, 6]);
    const none = planNodeSizes({ strategy: "degree" }, nodes);
    expect(none.min).toBeNaN();
    expect(none.default).toBeNaN();
  });

  it("calls a function for each node", () => {
    const s = planNodeSizes({ values: ["big", "small", "big", null], fn: (v) => (v === "big" ? 15 : v === "small" ? 5 : null) }, nodes);
    expect(s.mode).toBe(1);
    expect(Array.from(s.values.slice(0, 3))).toEqual([15, 5, 15]);
    expect(s.values[3]).toBeNaN();
  });

  it("rejects bad input", () => {
    const bad: Array<[string, () => unknown]> = [
      ["range order", () => planNodeSizes({ strategy: "degree", range: [5, 2] }, nodes)],
      ["negative range", () => planNodeSizes({ strategy: "degree", range: [-1, 2] }, nodes)],
      ["range not finite", () => planNodeSizes({ strategy: "degree", range: [1, Infinity] }, nodes)],
      ["range length", () => planNodeSizes({ strategy: "degree", range: [1] as never }, nodes)],
      ["default", () => planNodeSizes({ strategy: "single", default: -1 }, nodes)],
      ["default NaN", () => planNodeSizes({ strategy: "single", default: Number.NaN }, nodes)],
      ["no values", () => planNodeSizes({ strategy: "auto" }, nodes)],
      ["direct without values", () => planNodeSizes({ strategy: "direct" }, nodes)],
      ["wrong length", () => planNodeSizes({ strategy: "auto", values: [1] }, nodes)],
      ["strategy", () => planNodeSizes({ strategy: "huge" as never }, nodes)],
      ["key", () => planNodeSizes({ palette: [] } as never, nodes)],
    ];
    for (const [name, call] of bad) expect(call, name).toThrow(RangeError);
  });
});

const links = { count: 3, hasLinks: true };

describe("link colours and widths", () => {
  it("choose a strategy like the documentation says", () => {
    expect(planLinkColors({ fn: () => "red" }, links).mode).toBe(1);
    expect(planLinkColors({ values: [1, 2, 3] }, links).mode).toBe(4); // sum
    expect(planLinkColors({ values: ["a", "b", "c"] }, links).mode).toBe(2); // categories
    expect(planLinkColors({}, links).mode).toBe(6); // count
    expect(planLinkColors({}, { count: 0, hasLinks: false }).mode).toBe(0);
    expect(planLinkWidths({ fn: () => 2 }, links).mode).toBe(1);
    expect(planLinkWidths({ values: [1, 2, 3] }, links).mode).toBe(2); // sum
    expect(planLinkWidths({}, links).mode).toBe(4); // count
    expect(planLinkWidths({}, { count: 0, hasLinks: false }).mode).toBe(0);
  });

  it("pass values for the aggregating strategies", () => {
    const c = planLinkColors({ strategy: "average", values: [1, 2, null] }, links);
    expect(c.mode).toBe(5);
    expect(c.values[2]).toBeNaN();
    const w = planLinkWidths({ strategy: "sum", values: [4, 5, 6], range: [1, 8] }, links);
    expect([w.mode, w.min, w.max]).toEqual([2, 1, 8]);
    expect(planLinkWidths({ strategy: "average", values: [1, 2, 3] }, links).mode).toBe(3);
  });

  it("need one value per link", () => {
    expect(() => planLinkColors({ strategy: "sum", values: [1] }, links)).toThrow(RangeError);
    expect(() => planLinkColors({ strategy: "sum" }, links)).toThrow(RangeError);
    expect(() => planLinkWidths({ strategy: "sum" }, links)).toThrow(RangeError);
    expect(() => planLinkWidths({ strategy: "direct", values: [1, 2] }, links)).toThrow(RangeError);
    expect(() => planLinkColors({ strategy: "categorical", values: ["a"] }, links)).toThrow(RangeError);
  });

  it("accept categories, buckets and callbacks", () => {
    const c = planLinkColors({ strategy: "categorical", values: ["x", "y", "x"] }, links);
    expect(Array.from(c.values)).toEqual([0, 1, 0]);
    expect(planLinkColors({ strategy: "categorical", values: [1, 2, 3] }, links).mode).toBe(3);
    const d = planLinkColors({ values: [1, -1, 1], fn: (v) => ((v as number) > 0 ? "#00ff00" : "#ff0000") }, links);
    expect(Array.from(d.direct.slice(0, 8))).toEqual([0, 1, 0, 1, 1, 0, 0, 1]);
    expect(planLinkWidths({ values: ["strong", "weak", "strong"], fn: (v) => (v === "strong" ? 10 : 1) }, links).values[0]).toBe(10);
  });

  it("reject unknown strategies and keys", () => {
    expect(() => planLinkColors({ strategy: "degree" as never }, links)).toThrow(RangeError);
    expect(() => planLinkColors({ map: {} } as never, links)).toThrow(RangeError);
    expect(() => planLinkWidths({ strategy: "degree" as never }, links)).toThrow(RangeError);
    expect(() => planLinkWidths({ palette: [] } as never, links)).toThrow(RangeError);
  });
});
