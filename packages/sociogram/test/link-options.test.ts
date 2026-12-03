import { describe, expect, it } from "vitest";
import { linkOptionsFromArray, linkOptionsToArray, mergeLinkOptions } from "../src/link-options.js";
import { planLinkArrows, planLinkStyles } from "../src/style-spec.js";

// What the engine reports for its defaults.
const engineDefaults = Float32Array.from([0, 0, 0.8, 0.5, 1, 1, 1, 0, 8, 4, 0]);
const defaults = linkOptionsFromArray(engineDefaults);

describe("link options", () => {
  it("reads the engine values with their documented defaults", () => {
    expect(defaults).toEqual({
      curved: false,
      curveSegments: "auto",
      curveWeight: 0.8,
      curveDistance: 0.5,
      arrowScale: 1,
      opacity: 1,
      widthScale: 1,
      scaleWithZoom: false,
      dashLength: 8,
      dashGap: 4,
      gradient: false,
    });
  });

  it("goes to the engine and back unchanged", () => {
    const changed = mergeLinkOptions(defaults, { curved: true, curveSegments: 12, opacity: 0.3, gradient: true, dashGap: 0 });
    expect(linkOptionsFromArray(linkOptionsToArray(changed))).toEqual(changed);
  });

  it("changes only what is given and leaves the old object alone", () => {
    const next = mergeLinkOptions(defaults, { widthScale: 2, curved: undefined } as never);
    expect(next.widthScale).toBe(2);
    expect(next.curved).toBe(false);
    expect(defaults.widthScale).toBe(1);
  });

  it("rejects bad values and unknown keys", () => {
    const bad: unknown[] = [
      null,
      { curved: 1 },
      { curveSegments: 1 },
      { curveSegments: 65 },
      { curveSegments: 2.5 },
      { curveSegments: "lots" },
      { curveWeight: -1 },
      { curveWeight: Number.NaN },
      { curveDistance: 11 },
      { arrowScale: -1 },
      { opacity: 1.01 },
      { widthScale: Infinity },
      { scaleWithZoom: "yes" },
      { dashLength: 0 },
      { dashGap: -1 },
      { gradient: 0 },
      { colour: "red" },
    ];
    for (const patch of bad) {
      expect(() => mergeLinkOptions(defaults, patch as never), JSON.stringify(patch)).toThrow(RangeError);
    }
  });
});

const links = { count: 5, hasLinks: true };

describe("link strokes", () => {
  it("reads names and numbers and gives the default to anything else", () => {
    const codes = planLinkStyles({ values: ["solid", "dashed", 2, "1", "wavy"] }, links);
    expect(Array.from(codes)).toEqual([0, 1, 2, 1, 0]);
    expect(Array.from(planLinkStyles({ values: ["x", null, undefined, 9, "dotted"], default: "dashed" }, links))).toEqual([1, 1, 1, 1, 2]);
  });

  it("styles every link with the default alone", () => {
    expect(Array.from(planLinkStyles({ default: "dotted" }, links))).toEqual([2, 2, 2, 2, 2]);
  });

  it("calls a function with the value and index", () => {
    const codes = planLinkStyles({ values: [1, -1, 1, -1, 1], fn: (v, i) => (i === 4 ? undefined : (v as number) > 0 ? "dashed" : "solid") }, links);
    expect(Array.from(codes)).toEqual([1, 0, 1, 0, 0]);
  });

  it("rejects bad input", () => {
    expect(() => planLinkStyles({ values: ["solid"] }, links)).toThrow(RangeError);
    expect(() => planLinkStyles({ default: "wavy" as never }, links)).toThrow(RangeError);
    expect(() => planLinkStyles({ strategy: "x" } as never, links)).toThrow(RangeError);
    expect(() => planLinkStyles(null as never, links)).toThrow(RangeError);
  });
});

describe("link arrows", () => {
  it("reads booleans and 0 or 1", () => {
    expect(Array.from(planLinkArrows({ values: [true, false, 1, 0, "yes"] }, links))).toEqual([1, 0, 1, 0, 0]);
    expect(Array.from(planLinkArrows({ values: [null, null, false, null, null], default: true }, links))).toEqual([1, 1, 0, 1, 1]);
    expect(Array.from(planLinkArrows({ default: true }, links))).toEqual([1, 1, 1, 1, 1]);
    expect(Array.from(planLinkArrows({}, links))).toEqual([0, 0, 0, 0, 0]);
  });

  it("calls a function and rejects bad input", () => {
    expect(Array.from(planLinkArrows({ fn: (_, i) => i % 2 === 0 }, links))).toEqual([1, 0, 1, 0, 1]);
    expect(() => planLinkArrows({ values: [true] }, links)).toThrow(RangeError);
    expect(() => planLinkArrows({ default: "yes" as never }, links)).toThrow(RangeError);
  });
});
