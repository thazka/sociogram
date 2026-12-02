import { describe, expect, it, vi } from "vitest";
import { LabelController } from "../src/label-controller.js";
import type { LabelEngine, LabelStyle, LabelSurface, PlacedLabel } from "../src/label-controller.js";
import {
  checkAnnotations,
  checkLabels,
  checkWeights,
  DEFAULT_LABEL_OPTIONS,
  MAX_ANNOTATIONS,
  resolveLabelOptions,
} from "../src/labels.js";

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

// Every character is 6 px wide, so a 4 letter label with padding is 28 px wide and 15 px high.
function surface() {
  const placed: PlacedLabel[][] = [];
  const s: LabelSurface = {
    style: vi.fn(() => style),
    measure: (text) => text.length * 6,
    place: (items) => void placed.push([...items]),
    destroy: vi.fn(),
  };
  return { s, placed, last: () => placed[placed.length - 1] ?? [] };
}

function engine(picks: number[], cam = [0, 0, 1]) {
  const calls: unknown[][] = [];
  const e = {
    camera: vi.fn(() => cam),
    label_picks: vi.fn((...args: unknown[]) => {
      calls.push(args);
      return picks;
    }),
    world_to_screen: vi.fn((x: number, y: number) => [x + 100, y + 50]),
  };
  return { e: e as unknown as LabelEngine, raw: e, calls };
}

// [index, x, y, dimmed] per label, positions in buffer pixels (a ratio of 2 below).
const pick = (index: number, x: number, y: number, dimmed = 0) => [index, x, y, dimmed];

describe("label options", () => {
  it("starts with the documented defaults", () => {
    expect(resolveLabelOptions(DEFAULT_LABEL_OPTIONS, undefined)).toEqual(DEFAULT_LABEL_OPTIONS);
    expect(DEFAULT_LABEL_OPTIONS).toMatchObject({ show: true, maxLabels: 100, dynamic: 0, maxSelected: 100, unselectedOpacity: 0.2 });
  });

  it("lays a patch over the previous options and leaves the old object alone", () => {
    const next = resolveLabelOptions(DEFAULT_LABEL_OPTIONS, { maxLabels: 5, ids: [3, 4], showHovered: false });
    expect(next.maxLabels).toBe(5);
    expect(Array.from(next.ids)).toEqual([3, 4]);
    expect(next.showHovered).toBe(false);
    expect(next.dynamic).toBe(0);
    expect(DEFAULT_LABEL_OPTIONS.maxLabels).toBe(100);
  });

  it("rejects bad values and unknown keys", () => {
    const bad: Array<Record<string, unknown>> = [
      { maxLabels: -1 },
      { maxLabels: 1.5 },
      { maxLabels: 10_001 },
      { dynamic: Number.NaN },
      { maxSelected: "5" },
      { show: 1 },
      { showUnselected: "yes" },
      { unselectedOpacity: 1.1 },
      { unselectedOpacity: Number.NaN },
      { ids: [1, -1] },
      { ids: [1.5] },
      { ids: [Number.NaN] },
      { colour: "red" },
    ];
    for (const patch of bad) {
      expect(() => resolveLabelOptions(DEFAULT_LABEL_OPTIONS, patch as never), JSON.stringify(patch)).toThrow(RangeError);
    }
  });

  it("checks the texts, weights and annotations", () => {
    expect(checkLabels(["a", "b"], 2)).toEqual(["a", "b"]);
    expect(() => checkLabels(["a"], 2)).toThrow(RangeError);
    expect(() => checkLabels(["a", 3 as never], 2)).toThrow(RangeError);
    expect(Array.from(checkWeights([1, 2.5], 2))).toEqual([1, 2.5]);
    expect(() => checkWeights([1], 2)).toThrow(RangeError);
    expect(() => checkWeights([1, Number.NaN], 2)).toThrow(RangeError);
    expect(() => checkWeights([1, Infinity], 2)).toThrow(RangeError);
    expect(checkAnnotations([{ x: 1, y: 2, text: "hi" }])).toEqual([{ x: 1, y: 2, text: "hi" }]);
    expect(() => checkAnnotations([{ x: Number.NaN, y: 0, text: "x" }])).toThrow(RangeError);
    expect(() => checkAnnotations([{ x: 0, y: 0, text: 5 as never }])).toThrow(RangeError);
    expect(() => checkAnnotations(Array.from({ length: MAX_ANNOTATIONS + 1 }, () => ({ x: 0, y: 0, text: "a" })))).toThrow(RangeError);
  });
});

describe("placing labels", () => {
  it("does nothing until there are texts and then draws the picks below their nodes", () => {
    const { s, last } = surface();
    const c = new LabelController(s);
    const { e, raw } = engine(pick(0, 200, 100));
    c.update(e, 2, false);
    expect(raw.label_picks).not.toHaveBeenCalled();
    c.setTexts(["abcd"]);
    c.update(e, 2, false);
    // Buffer (200, 100) at ratio 2 is CSS (100, 50); the box is 4 * 6 + 2 * 2 = 28 wide and 13 + 2 = 15 high.
    expect(last()).toEqual([{ text: "abcd", left: 86, top: 55, width: 28, height: 15, dimmed: false }]);
  });

  it("asks the engine for the options, hovered node first, and drops a missing text", () => {
    const { s } = surface();
    const c = new LabelController(s);
    c.setTexts(["a", "b", "c"]);
    c.setOptions({ maxLabels: 7, dynamic: 3, maxSelected: 4, ids: [2] });
    c.setHovered(1);
    c.setFocused(0);
    const { e, calls } = engine([]);
    c.update(e, 1, false);
    expect(Array.from(calls[0]?.[0] as Uint32Array)).toEqual([1, 0, 2]);
    expect(calls[0]?.slice(1)).toEqual([7, 3, 4, true]);
    c.setOptions({ showHovered: false, showFocused: false, showSelected: false, showUnselected: false });
    c.update(e, 1, false);
    expect(Array.from(calls[1]?.[0] as Uint32Array)).toEqual([2]);
    expect(calls[1]?.slice(1)).toEqual([7, 3, 0, false]);
  });

  it("hides a label that overlaps one with a higher priority", () => {
    const { s, last } = surface();
    const c = new LabelController(s);
    c.setTexts(["first", "second", "third"]);
    // Nodes 0 and 1 are 10 px apart, so their labels overlap; node 2 is far away.
    const { e } = engine([...pick(0, 100, 100), ...pick(1, 110, 100), ...pick(2, 400, 100)]);
    c.update(e, 1, false);
    expect(last().map((l) => l.text)).toEqual(["first", "third"]);
  });

  it("skips empty texts and marks labels outside a selection as dimmed", () => {
    const { s, last, placed } = surface();
    const c = new LabelController(s);
    c.setTexts(["", "b"]);
    c.setOptions({ unselectedOpacity: 0.4 });
    const { e } = engine([...pick(0, 50, 50), ...pick(1, 300, 50, 1)]);
    c.update(e, 1, false);
    expect(last().map((l) => [l.text, l.dimmed])).toEqual([["b", true]]);
    expect(placed.length).toBe(1);
  });

  it("puts annotations first and centres them on their point", () => {
    const { s, last } = surface();
    const c = new LabelController(s);
    c.setAnnotations([{ x: 10, y: 20, text: "abcd" }]);
    c.setTexts(["abcd"]);
    // The node's label would sit on the annotation, which wins.
    const { e } = engine(pick(0, 110, 70));
    c.update(e, 1, false);
    expect(last()).toEqual([{ text: "abcd", left: 96, top: 62.5, width: 28, height: 15, dimmed: false }]);
  });

  it("works from annotations alone", () => {
    const { s, last } = surface();
    const c = new LabelController(s);
    c.setAnnotations([{ x: 0, y: 0, text: "x" }]);
    expect(c.active).toBe(true);
    c.update(engine([]).e, 1, false);
    expect(last().length).toBe(1);
  });

  it("does not place anything while switched off, and clears what was placed", () => {
    const { s, last, placed } = surface();
    const c = new LabelController(s);
    c.setTexts(["abcd"]);
    const { e } = engine(pick(0, 100, 100));
    c.update(e, 1, false);
    expect(last().length).toBe(1);
    c.setOptions({ show: false });
    c.update(e, 1, false);
    expect(last()).toEqual([]);
    const count = placed.length;
    c.update(e, 1, false);
    expect(placed.length).toBe(count);
  });
});

describe("when labels are recomputed", () => {
  it("only on a change: options, hover, focus, camera, new positions or an invalidation", () => {
    const { s } = surface();
    const c = new LabelController(s);
    c.setTexts(["a", "b"]);
    const cam = [0, 0, 1];
    const { e, raw } = engine([], cam);
    c.update(e, 1, false);
    c.update(e, 1, false);
    expect(raw.label_picks).toHaveBeenCalledTimes(1);

    cam[2] = 2;
    c.update(e, 1, false);
    expect(raw.label_picks).toHaveBeenCalledTimes(2);
    c.update(e, 1, true); // new positions
    expect(raw.label_picks).toHaveBeenCalledTimes(3);
    c.setHovered(1);
    c.update(e, 1, false);
    expect(raw.label_picks).toHaveBeenCalledTimes(4);
    c.setHovered(1); // the same node again
    c.update(e, 1, false);
    expect(raw.label_picks).toHaveBeenCalledTimes(4);
    c.invalidate(); // selection changed, size changed
    c.update(e, 1, false);
    expect(raw.label_picks).toHaveBeenCalledTimes(5);
    c.update(e, 2, false); // the pixel ratio changed
    expect(raw.label_picks).toHaveBeenCalledTimes(6);
  });

  it("a hovered node does not matter while hover labels are off", () => {
    const { s } = surface();
    const c = new LabelController(s);
    c.setTexts(["a"]);
    c.setOptions({ showHovered: false });
    const { e, raw } = engine([]);
    c.update(e, 1, false);
    c.setHovered(0);
    c.update(e, 1, false);
    expect(raw.label_picks).toHaveBeenCalledTimes(1);
  });

  it("reads the style again only after a while", () => {
    let now = 0;
    const { s } = surface();
    const c = new LabelController(s, () => now);
    c.setTexts(["a"]);
    const { e } = engine([]);
    c.update(e, 1, false);
    c.invalidate();
    c.update(e, 1, false);
    expect(s.style).toHaveBeenCalledTimes(1);
    now = 1000;
    c.invalidate();
    c.update(e, 1, false);
    expect(s.style).toHaveBeenCalledTimes(2);
  });
});

describe("drawing into a picture", () => {
  function fakeContext() {
    const log: string[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "",
      textAlign: "",
      globalAlpha: 1,
      fillRect: (...a: number[]) => log.push(`rect ${a.join(",")}`),
      fillText: (t: string, x: number, y: number) => log.push(`text ${t} ${x},${y} a${ctx.globalAlpha} ${ctx.font}`),
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, log };
  }

  it("scales the boxes and the font and keeps dimming", () => {
    const { s } = surface();
    const c = new LabelController(s);
    c.setTexts(["abcd", "wxyz"]);
    c.setOptions({ unselectedOpacity: 0.5 });
    const { e } = engine([...pick(0, 100, 100), ...pick(1, 400, 100, 1)]);
    c.update(e, 1, false);
    const { ctx, log } = fakeContext();
    c.drawOnto(ctx, 2);
    // No background in this style, so no rectangles. Text sits one padding right of the box, in its middle.
    expect(log).toEqual([
      "text abcd 176,225 a1 normal 400 20px sans-serif",
      "text wxyz 776,225 a0.5 normal 400 20px sans-serif",
    ]);
    expect(ctx.globalAlpha).toBe(1);
  });

  it("fills a background when the style has one", () => {
    const solid = { ...style, background: "rgb(10, 20, 30)" };
    const { s } = surface();
    s.style = () => solid;
    const c = new LabelController(s);
    c.setTexts(["abcd"]);
    c.update(engine(pick(0, 100, 100)).e, 1, false);
    const { ctx, log } = fakeContext();
    c.drawOnto(ctx, 1);
    expect(log[0]).toBe("rect 86,105,28,15");
  });
});

describe("cleaning up", () => {
  it("destroys the surface", () => {
    const { s } = surface();
    const c = new LabelController(s);
    c.destroy();
    expect(s.destroy).toHaveBeenCalledTimes(1);
    expect(c.placed()).toEqual([]);
  });
});
