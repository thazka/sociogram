import { describe, expect, it, vi } from "vitest";
import { planSearch, scan, score, textOf } from "../src/search.js";
import type { Column, SearchOptions } from "../src/search.js";
import { SearchMethods } from "../src/search-methods.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

const columns: Column[] = [
  { name: "label", values: ["Ada Lovelace", "Grace Hopper", "ada", "Madam", "Adam Smith", "Zed"] },
  { name: "team", values: ["math", "navy", null, "Ada team", undefined, 1815] },
];

async function find(query: string, options: SearchOptions = {}, cols = columns) {
  const plan = planSearch(query, options, cols, Number.POSITIVE_INFINITY, false);
  return Array.from((await scan(plan, cols[0]!.values.length, new WeakMap(), () => {})).indices);
}

describe("matching", () => {
  it("orders whole value, start, start of a word, inside", async () => {
    // 2 is whole, 0 and 4 start (node order), 3 has it at the start of "Ada team", nothing else.
    expect(await find("ada")).toEqual([2, 0, 3, 4]);
    expect(await find("ada", { orderBy: "index" })).toEqual([0, 2, 3, 4]);
    expect(await find("ada", { fields: ["label"] })).toEqual([2, 0, 4, 3]);
  });

  it("keeps to the match asked for", async () => {
    expect(await find("ada", { match: "exact" })).toEqual([2]);
    expect(await find("ada", { match: "startsWith", fields: ["label"] })).toEqual([2, 0, 4]);
  });

  it("ignores case unless told otherwise", async () => {
    expect(await find("ADA", { fields: ["label"] })).toEqual([2, 0, 4, 3]);
    expect(await find("Ada", { fields: ["label"], caseSensitive: true })).toEqual([0, 4]);
  });

  it("searches numbers as text and never matches an empty value", async () => {
    expect(await find("181")).toEqual([5]);
    expect(await find("null")).toEqual([]);
    expect(await find("undefined")).toEqual([]);
  });

  it("finds nothing for a blank query or without columns", async () => {
    expect(await find("")).toEqual([]);
    expect(await find("   ")).toEqual([]);
    expect(await find("ada", { fields: [] })).toEqual([]);
  });

  it("treats composed and decomposed letters as the same", async () => {
    const cols = [{ name: "label", values: ["Ren\u00e9", "Rene\u0301"] }];
    expect(await find("ren\u00e9", {}, cols)).toEqual([0, 1]);
  });

  it("ranks a word start above a match inside one, in any script", () => {
    expect(score("jean-paul", "paul")).toBe(2);
    expect(score("jeanpaul", "paul")).toBe(3);
    expect(score("\u00e9paul", "paul")).toBe(3);
    expect(score("xpaul paul", "paul")).toBe(2);
    expect(score("abc", "d")).toBe(-1);
  });

  it("turns values into text", () => {
    expect(textOf(new Date(Date.UTC(2026, 0, 5)))).toBe("2026-01-05T00:00:00.000Z");
    expect(textOf(new Date("nope"))).toBeUndefined();
    expect(textOf(Number.NaN)).toBeUndefined();
    expect(textOf(false)).toBe("false");
  });

  it("refuses bad options", () => {
    const bad: unknown[] = [
      { fields: ["nope"] },
      { fields: "label" },
      { match: "prefix" },
      { orderBy: "name" },
      { limit: -1 },
      { limit: 1.5 },
      { offset: -1 },
      { limt: 3 },
      { returnFields: ["label"] },
      null,
    ];
    for (const options of bad) expect(() => planSearch("a", options as never, columns, 1, false), JSON.stringify(options)).toThrow(RangeError);
    expect(() => planSearch(5 as never, {}, columns, 1, false)).toThrow(RangeError);
  });
});

/** A view over `nodes` nodes, with the camera calls recorded. */
function setup(nodes: number, labels?: string[]) {
  const engine = {
    node_count: () => nodes,
    camera: () => [0, 0, 1],
    zoom_to_node: vi.fn(),
    fit_view_nodes: vi.fn(),
  };
  let gone = false;
  class Probe extends SearchMethods {
    protected cancelGesture(): void {}
    get destroyed(): boolean {
      return gone;
    }
    protected cameraEngine(): Sociogram {
      if (gone) throw new Error("destroyed");
      return engine as unknown as Sociogram;
    }
    protected cameraRatio(): number {
      return 2;
    }
    protected labelCanvas(): HTMLCanvasElement {
      return {} as HTMLCanvasElement;
    }
    protected emitLink(): void {}
    protected override labelTexts(): readonly string[] | undefined {
      return labels;
    }
    addData(added: Parameters<SearchMethods["planAddedData"]>[0], count: number) {
      return this.planAddedData(added, count);
    }
  }
  return { view: new Probe(), engine, destroy: () => (gone = true) };
}

describe("searchNodes and findNodes", () => {
  const names = ["Ada", "Grace", "Adele"];

  it("returns rows with the columns asked for and the total", async () => {
    const { view } = setup(3, names);
    view.setNodeData({ team: ["a", "b", "c"] });
    expect(await view.searchNodes("ad")).toEqual({
      rows: [
        { index: 0, label: "Ada", team: "a" },
        { index: 2, label: "Adele", team: "c" },
      ],
      totalCount: 2,
    });
    expect(await view.searchNodes("ad", { returnFields: ["team"], limit: 1, offset: 1 })).toEqual({ rows: [{ index: 2, team: "c" }], totalCount: 2 });
  });

  it("limits rows to 100 but not indices", async () => {
    const many = Array.from({ length: 150 }, (_, i) => `node ${i}`);
    const { view } = setup(150, many);
    const found = await view.searchNodes("node");
    expect([found.rows.length, found.totalCount]).toEqual([100, 150]);
    expect((await view.findNodes("node")).length).toBe(150);
    expect(Array.from(await view.findNodes("node", { limit: 2, offset: 3 }))).toEqual([3, 4]);
  });

  it("refuses bad columns and keeps the old ones", async () => {
    const { view } = setup(3, names);
    view.setNodeData({ team: ["a", "b", "c"] });
    const bads: unknown[] = [{ team: ["a"] }, { label: ["a", "b", "c"] }, { index: [1, 2, 3] }, { city: "abc" }, [], null];
    for (const bad of bads) {
      expect(() => view.setNodeData(bad as never), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(Array.from(await view.findNodes("b", { fields: ["team"] }))).toEqual([1]);
    view.setNodeData(undefined);
    await expect(view.findNodes("b", { fields: ["team"] })).rejects.toThrow(RangeError);
  });

  it("carries columns through a change of the graph, and forgets cached text", async () => {
    const { view } = setup(3);
    view.setNodeData({ team: ["red", "green", "blue"], size: Float32Array.of(1, 2, 3) });
    expect(Array.from(await view.findNodes("blue"))).toEqual([2]);
    // Node 0 goes; one node is added with a team but no size.
    view.addData({ team: ["gold"] }, 1)(Int32Array.of(-1, 0, 1), 3);
    expect(view.getNodeData()).toEqual({ team: ["green", "blue", "gold"], size: [2, 3, undefined] });
    expect(Array.from(await view.findNodes("blue"))).toEqual([1]);
    expect(Array.from(await view.findNodes("gold"))).toEqual([2]);
    expect(() => view.addData({ city: ["x"] }, 1)).toThrow(RangeError);
    expect(() => view.addData({ team: [] }, 1)).toThrow(RangeError);
  });

  it("moves the camera only when asked, to one node or to all of them", async () => {
    const { view, engine } = setup(3, names);
    await view.findNodes("ad");
    await view.findNodes("grace", { reveal: false });
    await view.findNodes("zzz", { reveal: true });
    expect(engine.zoom_to_node).not.toHaveBeenCalled();
    expect(engine.fit_view_nodes).not.toHaveBeenCalled();
    await view.findNodes("grace", { reveal: true });
    expect(engine.zoom_to_node.mock.calls.at(-1)).toEqual([1, expect.any(Number), 6]);
    await view.searchNodes("grace", { reveal: { zoom: 5, duration: 0 } });
    expect(engine.zoom_to_node.mock.calls.at(-1)).toEqual([1, 0, 10]);
    await view.searchNodes("ad", { reveal: true, limit: 1 });
    // All matches, not only the page.
    expect(engine.fit_view_nodes.mock.calls.at(-1)?.[0]).toEqual(Uint32Array.of(0, 2));
    await expect(view.findNodes("zzz", { reveal: { zoom: 0 } })).rejects.toThrow(RangeError);
    await expect(view.findNodes("zzz", { reveal: { duration: -1 } })).rejects.toThrow(RangeError);
  });
});

describe("a long search", () => {
  const many = Array.from({ length: 200_000 }, (_, i) => `node ${i}`);
  /** Make every look at the clock see a used up slice. */
  function slow() {
    let now = 0;
    return vi.spyOn(performance, "now").mockImplementation(() => (now += 100));
  }

  it("gives the page turns and still finds everything", async () => {
    const clock = slow();
    let turns = 0;
    let running = true;
    const count = () => {
      turns++;
      if (running) setTimeout(count, 0);
    };
    setTimeout(count, 0);
    const { view } = setup(many.length, many);
    const found = await view.findNodes("node 19999");
    running = false;
    clock.mockRestore();
    expect(found.length).toBe(11);
    expect(turns).toBeGreaterThan(0);
  });

  it.each([
    ["the signal aborts", (t: ReturnType<typeof setup>, abort: AbortController) => abort.abort(), /abort/i],
    ["the data changes", (t: ReturnType<typeof setup>) => t.view.setNodeData({}), /data changed/],
    ["the view is destroyed", (t: ReturnType<typeof setup>) => t.destroy(), /destroyed/],
  ])("gives up when %s", async (_, act, message) => {
    const clock = slow();
    const t = setup(many.length, many);
    const abort = new AbortController();
    const search = t.view.findNodes("node", { signal: abort.signal, reveal: true });
    act(t, abort);
    await expect(search).rejects.toMatchObject({ name: "AbortError", message: expect.stringMatching(message) });
    expect(t.engine.fit_view_nodes).not.toHaveBeenCalled();
    clock.mockRestore();
  });

  it("does not act on an answer the data has moved past", async () => {
    // Short enough to be scanned at once: the change still comes before the answer.
    const { view, engine } = setup(3, ["a", "b", "c"]);
    const search = view.findNodes("a", { reveal: true });
    view.setNodeData({});
    await expect(search).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.zoom_to_node).not.toHaveBeenCalled();
  });

  it("does not start with an aborted signal", async () => {
    const { view } = setup(3, ["a", "b", "c"]);
    await expect(view.findNodes("a", { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  });
});
