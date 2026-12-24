import { describe, expect, it } from "vitest";
import { barAt, barRange, countsOf, draggedRange, itemsIn, makeBins, rangeSpan, spellRange, valueAt } from "../src/histogram-data.js";

describe("histogram bins", () => {
  it("splits numbers into bars of equal width, the largest in the last", () => {
    const bins = makeBins([0, 2.5, 5, 10, null, "a", Number.NaN], { barCount: 4 })!;
    expect([bins.lo, bins.hi, bins.width]).toEqual([0, 10, 2.5]);
    expect(bins.counts).toEqual([1, 1, 1, 1]);
    expect([...bins.bar]).toEqual([0, 1, 2, 3, -1, -1, -1]);
    expect(makeBins([null, "a"])).toBeUndefined();
    expect(makeBins([])).toBeUndefined();
  });

  it("gives few whole numbers a bar each", () => {
    const bins = makeBins([1, 1, 2, 4])!;
    expect([bins.integer, bins.counts]).toEqual([true, [2, 1, 0, 1]]);
    expect(barRange(bins, 1, 0)).toEqual({ start: 1, end: 2, exclusive: false });
    expect(itemsIn(bins, barRange(bins, 0, 1))).toEqual([0, 1, 2]);
    expect(rangeSpan(bins, barRange(bins, 0, 1))).toEqual([0, 0.5]);
    expect([valueAt(bins, 0), valueAt(bins, 0.49), valueAt(bins, 1)]).toEqual([1, 2, 4]);
  });

  it("picks exactly the items of the bars", () => {
    const bins = makeBins([0, 2.5, 5, 10], { barCount: 4 })!;
    expect(itemsIn(bins, barRange(bins, 0, 0))).toEqual([0]); // 2.5 starts the next bar
    expect(itemsIn(bins, barRange(bins, 1, 2))).toEqual([1, 2]);
    expect(itemsIn(bins, barRange(bins, 3, 3))).toEqual([3]);
    expect(itemsIn(bins, { start: 2.5, end: 5, exclusive: false })).toEqual([1, 2]);
    expect(countsOf(bins, [0, 3, 3, 99])).toEqual([1, 0, 0, 2]);
    expect([barAt(bins, -1), barAt(bins, 0.5), barAt(bins, 1)]).toEqual([0, 2, 3]);
  });

  it("takes an axis from dataStep, customExtent or quantiles", () => {
    expect(makeBins([0, 100], { dataStep: 30 })!.counts).toHaveLength(4);
    const given = makeBins([1, 5, 50], { customExtent: [0, 10], barCount: 2 })!;
    expect([given.lo, given.hi, given.counts, [...given.bar]]).toEqual([0, 10, [1, 1], [0, 1, -1]]);

    const values = [...Array.from({ length: 99 }, (_, i) => i), 10_000];
    const cut = makeBins(values, { useQuantiles: true, barCount: 10 })!;
    expect(cut.hi).toBeLessThan(100);
    expect(cut.counts.reduce((a, b) => a + b)).toBe(100); // outliers are in the end bars
    expect(itemsIn(cut, barRange(cut, 9, 9))).toContain(99);
    expect(itemsIn(cut, barRange(cut, 0, 0))).toContain(0);
    expect(itemsIn(cut, barRange(cut, 4, 4))).not.toContain(99);
  });

  it("says so when an end of the axis stands for values beyond it", () => {
    const values = [...Array.from({ length: 99 }, (_, i) => i), 10_000];
    const cut = makeBins(values, { useQuantiles: true, barCount: 10 })!;
    const words = (a: number, b: number) => spellRange(cut, barRange(cut, a, b), (v) => String(Math.round(v)));
    expect([cut.below, cut.above]).toEqual([true, true]);
    expect(words(0, 9)).toBe(`≤ ${Math.round(cut.lo)} – ≥ ${Math.round(cut.hi)}`);
    expect(words(4, 4)).not.toMatch(/[≤≥]/);
    // Nothing is beyond the low end here: the 5th percentile is the smallest.
    const skewed = makeBins([...Array<number>(50).fill(1), ...Array.from({ length: 50 }, (_, i) => i + 2), 9000], { useQuantiles: true })!;
    expect([skewed.below, skewed.above]).toEqual([false, true]);
    const all = makeBins(values, { barCount: 10 })!;
    expect([all.below, all.above]).toEqual([false, false]);
  });

  it("copes with one value only, and refuses bad settings", () => {
    const one = makeBins([2.5, 2.5])!;
    expect(one.counts).toEqual([2]);
    expect(rangeSpan(one, barRange(one, 0, 0))).toEqual([0, 1]);
    expect(itemsIn(one, barRange(one, 0, 0))).toEqual([0, 1]);
    expect(() => makeBins([1], { customExtent: [2, 1] })).toThrow(RangeError);
    expect(() => makeBins([1], { dataStep: 0 })).toThrow(RangeError);
  });

  it("moves and stretches a range by whole bars", () => {
    const bins = makeBins([0, 40], { barCount: 4 })!;
    const range = barRange(bins, 1, 2);
    const of = (kind: "start" | "end" | "move", x: number, anchor = 0.5) => draggedRange(bins, { kind, anchor, from: 0, range, moved: true }, x, true);
    expect(draggedRange(bins, { kind: "new", anchor: 0.6, from: 0, moved: true }, 0.1, true)).toEqual(barRange(bins, 0, 2));
    expect(of("start", 0.1)).toEqual(barRange(bins, 0, 2));
    expect(of("end", 0.9)).toEqual(barRange(bins, 1, 3));
    expect(of("move", 0.75)).toEqual(barRange(bins, 2, 3));
    expect(of("move", 1)).toEqual(barRange(bins, 2, 3)); // stops at the edge
    expect(of("move", 0)).toEqual(barRange(bins, 0, 1));
    expect(draggedRange(bins, { kind: "new", anchor: 0.1, from: 0, moved: true }, 0.35, false)).toMatchObject({ start: 4, end: 14 });
  });
});
