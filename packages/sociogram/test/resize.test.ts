import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeCanvasSize } from "../src/resize.js";

// A browser window that can move to another screen.
const page = { ratio: 1, css: [300, 200], device: [300, 200] as number[] | undefined };
let report: (() => void) | undefined; // the pending answer of the observer
let ratioChanged: (() => void) | undefined;
let undo: (() => void)[] = [];

/** The next frame: first the media queries, then the observer. */
function screen(ratio: number, css: number[], device?: number[]): void {
  const sameSize = device !== undefined && String(device) === String(page.device);
  const changed = ratio !== page.ratio;
  Object.assign(page, { ratio, css, device });
  if (!sameSize) report = answer;
  if (changed) ratioChanged?.();
  const due = report;
  report = undefined;
  due?.();
}

let answer: () => void;

beforeEach(() => {
  Object.assign(page, { ratio: 1, css: [300, 200], device: [300, 200] });
  undo = [];
  vi.stubGlobal("window", { get devicePixelRatio() { return page.ratio; } });
  vi.stubGlobal("matchMedia", () => ({
    addEventListener: (_: string, f: () => void) => (ratioChanged = f),
    removeEventListener: () => (ratioChanged = undefined),
  }));
  vi.stubGlobal("ResizeObserver", class {
    constructor(tell: (entries: unknown[]) => void) {
      const box = ([inlineSize, blockSize]: number[]) => [{ inlineSize, blockSize }];
      answer = () => tell([{ contentBoxSize: box(page.css), devicePixelContentBoxSize: page.device && box(page.device) }]);
    }
    observe() { report = answer; }
    unobserve() { report = undefined; }
    disconnect() { report = undefined; }
  });
});
afterEach(() => vi.unstubAllGlobals());

function watch(maxPixelRatio = Infinity) {
  const canvas = { width: 300, height: 200 };
  const calls: number[][] = [];
  observeCanvasSize(canvas as HTMLCanvasElement, maxPixelRatio, () => true, (...a) => void calls.push(a), (f) => undo.push(f));
  report?.();
  report = undefined;
  return { canvas, calls };
}

describe("observeCanvasSize", () => {
  it("takes the whole pixels of the browser, also when only the ratio changes", () => {
    const { canvas, calls } = watch();
    expect(calls).toEqual([]);
    screen(1.25, [300.3, 200.5], [375, 250]); // 375.4 x 250.6 would be 375 x 251
    expect(canvas).toEqual({ width: 375, height: 250 });
    // Zoomed in the browser: smaller in CSS pixels, the same on the screen.
    screen(2.5, [150.15, 100.25], [375, 250]);
    expect(canvas).toEqual({ width: 375, height: 250 });
    expect(calls).toEqual([[375, 250, 1.25], [375, 250, 2]]);
  });

  it("works the size out where the browser does not tell it", () => {
    const { calls } = watch();
    screen(1.5, [300, 201]);
    // Emulated screens report CSS pixels as device pixels.
    screen(2, [300, 201], [300, 201]);
    expect(calls.map(([w, h]) => [w, h])).toEqual([[450, 302], [600, 402]]);
  });

  it("does not grow beyond the largest ratio", () => {
    const { calls } = watch(1.5);
    screen(3, [300, 200], [900, 600]);
    screen(2, [300, 200], [600, 400]);
    expect(calls).toEqual([[450, 300, 1.5]]);
  });

  it("stops at the end", () => {
    const { calls } = watch();
    for (const f of undo) f();
    expect(ratioChanged).toBeUndefined();
    screen(2, [300, 200], [300, 200]);
    expect(calls).toEqual([]);
  });
});
