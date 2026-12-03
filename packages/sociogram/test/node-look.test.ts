import { describe, expect, it } from "vitest";
import { IMAGE_CELL, IMAGE_CONCURRENCY, loadImages, MAX_IMAGES, placement, planNodeImages } from "../src/node-images.js";
import type { ImageItem, Rasterize } from "../src/node-images.js";
import { planNodeShapes, SHAPE_NAMES } from "../src/node-shapes.js";

describe("node shapes", () => {
  it("keeps the documented numbers and adds ours after them", () => {
    expect(SHAPE_NAMES.slice(0, 9)).toEqual(["circle", "square", "triangle", "diamond", "pentagon", "hexagon", "star", "cross", "none"]);
    expect(SHAPE_NAMES.slice(9)).toEqual(["person", "organization", "media"]);
  });

  it("reads names, numbers and account as a circle", () => {
    const s = planNodeShapes({ values: ["square", 2, "ACCOUNT", "person", " media ", 8] }, 6);
    expect(Array.from(s)).toEqual([1, 2, 0, 9, 11, 8]);
  });

  it("hands other texts the drawable shapes in turn and bad values the default", () => {
    const s = planNodeShapes({ values: ["alpha", "beta", "alpha", 99, null, "", -1, 1.5], default: "star" }, 8);
    expect(Array.from(s)).toEqual([0, 1, 0, 6, 6, 6, 6, 6]);
    const many = Array.from({ length: 10 }, (_, i) => `kind ${i}`);
    expect(Array.from(planNodeShapes({ values: many }, 10))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0, 1]);
  });

  it("calls a function and can give every node the default", () => {
    expect(Array.from(planNodeShapes({ values: [1, 2], fn: (v) => (v === 1 ? "media" : undefined) }, 2))).toEqual([11, 0]);
    expect(Array.from(planNodeShapes({ default: "organization" }, 3))).toEqual([10, 10, 10]);
  });

  it("rejects bad options", () => {
    for (const bad of [null, { values: ["square"] }, { default: "wavy" }, { default: 12 }, { shape: "x" }]) {
      expect(() => planNodeShapes(bad as never, 2), JSON.stringify(bad)).toThrow(RangeError);
    }
  });
});

describe("planning images", () => {
  it("gives equal pictures one slot and nodes without a URL none", () => {
    const plan = planNodeImages({ values: ["a.png", "b.png", "a.png", null, "", 5] }, 6, undefined);
    expect(Array.from(plan.slots)).toEqual([0, 1, 0, -1, -1, -1]);
    expect(plan.items).toEqual([
      { url: "a.png", fit: "cover" },
      { url: "b.png", fit: "cover" },
    ]);
    expect([plan.ring, plan.badge, plan.hideShape, plan.skipped]).toEqual([0.16, true, true, 0]);
  });

  it("contains logos of organizations and media, and the same URL can be both", () => {
    const shapes = Uint8Array.from([0, 9, 10, 11]);
    const plan = planNodeImages({ values: ["x", "x", "x", "x"] }, 4, shapes);
    expect(plan.items).toEqual([
      { url: "x", fit: "cover" },
      { url: "x", fit: "contain" },
    ]);
    expect(Array.from(plan.slots)).toEqual([0, 0, 1, 1]);
    expect(planNodeImages({ values: ["x", "x", "x", "x"], fit: "cover" }, 4, shapes).items).toHaveLength(1);
  });

  it("sizes pictures from sizes, then size, else the node", () => {
    const plan = planNodeImages({ values: ["a", "b", "c"], sizes: [12, null, -1], size: 20 }, 3, undefined);
    expect(Array.from(plan.radii)).toEqual([12, 20, 20]);
    expect(Array.from(planNodeImages({ values: ["a"] }, 1, undefined).radii)).toEqual([0]);
  });

  it("calls a function for the URL", () => {
    const plan = planNodeImages({ values: ["ada", "bo"], fn: (name) => (name === "ada" ? "/ada.png" : undefined) }, 2, undefined);
    expect(Array.from(plan.slots)).toEqual([0, -1]);
  });

  it("stops at the largest number of different pictures and says how many are left out", () => {
    const values = Array.from({ length: MAX_IMAGES + 3 }, (_, i) => `u${i}`);
    const plan = planNodeImages({ values }, values.length, undefined);
    expect(plan.items).toHaveLength(MAX_IMAGES);
    expect(plan.skipped).toBe(3);
    expect(plan.slots[MAX_IMAGES]).toBe(-1);
  });

  it("rejects bad options", () => {
    const bad: unknown[] = [null, {}, { values: ["a", "b"] }, { values: ["a"], size: 0 }, { values: ["a"], sizes: [1, 2] }, { values: ["a"], fit: "stretch" }, { values: ["a"], ring: 1 }, { values: ["a"], ring: -0.1 }, { values: ["a"], badge: 1 }, { values: ["a"], hideShape: "no" }, { values: ["a"], url: "x" }];
    for (const spec of bad) expect(() => planNodeImages(spec as never, 1, undefined), JSON.stringify(spec)).toThrow(RangeError);
  });
});

describe("placing a picture in its cell", () => {
  it("covers the cell, cutting the longer side evenly", () => {
    expect(placement(200, 100, "cover")).toEqual({ x: -32, y: 0, w: 128, h: 64 });
  });

  it("contains a wide logo inside the circle, centred", () => {
    const p = placement(400, 100, "contain");
    expect(p.w).toBeCloseTo(IMAGE_CELL * 0.72);
    expect(p.x + p.w / 2).toBeCloseTo(32);
    expect(p.y + p.h / 2).toBeCloseTo(32);
  });

  it("copes with a picture without a size", () => {
    expect(placement(0, 0, "cover")).toEqual({ x: 0, y: 0, w: 64, h: 64 });
  });
});

const items = (n: number): ImageItem[] => Array.from({ length: n }, (_, i) => ({ url: `u${i}`, fit: "cover" }));

describe("loading pictures", () => {
  it("loads all of them, never more than a few at once", async () => {
    let running = 0;
    let most = 0;
    const raster: Rasterize = async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return new Uint8Array(4);
    };
    const got: number[] = [];
    await loadImages(items(30), raster, (slot) => got.push(slot), () => {}).done;
    expect(got.sort((a, b) => a - b)).toEqual(items(30).map((_, i) => i));
    expect(most).toBe(IMAGE_CONCURRENCY);
  });

  it("reports a failure and carries on with the rest", async () => {
    const raster: Rasterize = async (item) => {
      if (item.url === "u1") throw new Error("blocked");
      return new Uint8Array(4);
    };
    const got: number[] = [];
    const failures: string[] = [];
    await loadImages(items(3), raster, (s) => got.push(s), (url, e) => failures.push(`${url} ${e.message}`)).done;
    expect(got.sort()).toEqual([0, 2]);
    expect(failures).toEqual(["u1 blocked"]);
  });

  it("reports nothing after a cancel and starts nothing more", async () => {
    const started: string[] = [];
    let release = (): void => {};
    const gate = new Promise<void>((r) => (release = r));
    const raster: Rasterize = async (item) => {
      started.push(item.url);
      await gate;
      return new Uint8Array(4);
    };
    const got: number[] = [];
    const failures: string[] = [];
    const load = loadImages(items(30), raster, (s) => got.push(s), (u) => failures.push(u));
    load.cancel();
    release();
    await load.done;
    expect(got).toEqual([]);
    expect(failures).toEqual([]);
    expect(started.length).toBeLessThanOrEqual(IMAGE_CONCURRENCY);
  });

  it("is done at once without pictures", async () => {
    await loadImages([], async () => new Uint8Array(4), () => {}, () => {}).done;
  });
});
