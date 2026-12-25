import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadGraph } from "../src/loaders/index.js";
import { parseJson } from "../src/loaders/json-table.js";
import { loadJsonGraph, type JsonSource, type LoadJsonOptions } from "../src/loaders/json.js";
import { readAway } from "../src/loaders/remote.js";
import { StandIn, standIns } from "./worker-stand-in.js";

const file = (value: unknown) => new Blob([typeof value === "string" ? value : JSON.stringify(value)]);
const edges = (g: Awaited<ReturnType<typeof loadJsonGraph>>) => [...g.data.edges];

afterEach(() => void vi.unstubAllGlobals());

describe("loadJsonGraph", () => {
  it("reads nodes and links, or edges, from objects or a file", async () => {
    const graph = {
      directed: true,
      nodes: [{ id: "x", label: "Ann", followers: 10 }, { id: 7, label: "Bob" }],
      links: [{ source: 7, target: "x", weight: 2 }, { source: "x", target: "ghost" }],
    };
    const { links, ...rest } = graph;
    for (const source of [graph, file(graph), file({ ...rest, edges: links }), { nodes: file(graph.nodes), links }]) {
      const g = await loadJsonGraph(source);
      expect([g.ids, g.data.labels, edges(g)]).toEqual([["x", "7"], ["Ann", "Bob"], [1, 0]]);
      expect(g.data.nodeData).toEqual({ id: ["x", "7"], followers: Float64Array.of(10, Number.NaN) });
      expect(g.linkData).toEqual({ weight: Float64Array.of(2) });
      expect(g.report.unknownIds).toEqual({ count: 1, samples: [{ file: "links", row: 2, value: "ghost" }] });
    }
  });

  it("takes links alone, nodes alone and empty lists", async () => {
    const links = [{ from: "a", to: "b" }];
    const alone = await loadJsonGraph(links, { columns: { source: "from", target: "to" } });
    expect([alone.ids, edges(alone)]).toEqual([["a", "b"], [0, 1]]);
    const nodes = await loadJsonGraph({ nodes: [{ id: "a" }, { id: "b" }] });
    expect([nodes.data.nodeCount, edges(nodes)]).toEqual([2, []]);
    expect((await loadJsonGraph({ nodes: [], links: [] })).data.nodeCount).toBe(0);
    expect((await loadJsonGraph(file({ nodes: null, links: [{ source: 1, target: 2 }] }))).ids).toEqual(["1", "2"]);
  });

  it("keeps the types JSON gives, and makes columns of nested objects", async () => {
    const g = await loadJsonGraph({
      nodes: [
        { id: "00123", zip: "123", active: true, tags: ["a", "b"], profile: { city: "Bogor", geo: { lat: -6.5 } }, joined: new Date(Date.UTC(2026, 0, 2)), n: 1 },
        { id: "b", zip: "", active: false, profile: null, joined: null, n: null, never: null },
      ],
    });
    expect(g.data.nodeData).toEqual({
      id: ["00123", "b"],
      zip: ["123", ""], // written as a text, so it is one
      active: ["true", "false"],
      tags: ['["a","b"]', ""],
      "profile.city": ["Bogor", ""],
      "profile.geo.lat": Float64Array.of(-6.5, Number.NaN),
      joined: ["2026-01-02", ""],
      n: Float64Array.of(1, Number.NaN),
      never: ["", ""],
    });
  });

  it("takes links whose ends d3 has replaced by nodes, and objects that hold themselves", async () => {
    const a: Record<string, unknown> = { id: "a", x: 1 };
    const b: Record<string, unknown> = { id: "b", x: 2, friend: a };
    a.self = a;
    a.friend = b;
    const g = await loadJsonGraph({ nodes: [a, b], links: [{ source: a, target: b }] });
    expect([edges(g), g.linkData]).toEqual([[0, 1], {}]);
    expect(g.data.nodeData["friend.id"]).toEqual(["b", "a"]);
  });

  it("keeps IDs too long for a number apart", async () => {
    const text = '{"nodes":[{"id":1234567890123456789,"note":"see :1234567890123456789,"},{"id":1234567890123456788}],"links":[{"source":1234567890123456789,"target": 1234567890123456788 }]}';
    const g = await loadJsonGraph(file(text));
    expect([g.ids, edges(g)]).toEqual([["1234567890123456789", "1234567890123456788"], [0, 1]]);
    expect(g.data.nodeData.note).toEqual(["see :1234567890123456789,", ""]);
    // Parsed before: the digits are lost already.
    await expect(loadJsonGraph(JSON.parse(text) as object)).rejects.toThrow(/nodes\[0\]\.id .*texts/);
    await expect(loadJsonGraph([{ source: 2 ** 60, target: 1 }])).rejects.toThrow(/links\[0\]\.source/);
  });

  it("changes nothing but long whole numbers when parsing", () => {
    const same = '[0.12345678901234567890, 1.5e300, 9007199254740991, -12, "\\"[12345678901234567890]", "\\\\", 1234567890123456.5, 1e-1234567890123456789]';
    expect(parseJson(`[12345678901234567890,${same}]`, "x")).toEqual(["12345678901234567890", JSON.parse(same)]);
    expect(parseJson("[-12345678901234567890]", "x")).toEqual(["-12345678901234567890"]);
    // Millions of escapes in one text, and a text that never ends.
    const escapes = '\\"'.repeat(5_000_000);
    expect((parseJson(`[12345678901234567890,"${escapes}"]`, "x") as string[])[1]).toHaveLength(5_000_000);
    expect(() => parseJson(`[12345678901234567890,"${escapes}`, "x")).toThrow(/x is not valid JSON/);
    const long = "x".repeat(5_000_000);
    expect(parseJson(JSON.stringify([long, "a\\\"".repeat(200_000)]).replace("[", "[12345678901234567890,"), "x")).toHaveLength(3);
  });

  it("refuses bad input with a RangeError that says why", async () => {
    const cases: [unknown, unknown, RegExp][] = [
      [file("{nope"), {}, /not valid JSON/],
      [new Blob([Uint8Array.of(0x22, 0xff, 0x22)]), {}, /not valid utf-8/],
      [file({ data: { nodes: [] }, meta: 1 }), {}, /"nodes".*it has: data, meta/],
      [file("null"), {}, /it is null/],
      [null, {}, /it is null/],
      [undefined, {}, /it is undefined/],
      [{ links: [], edges: [] }, {}, /both "links" and "edges"/],
      [{ nodes: { a: 1 } }, {}, /nodes is not a list; it has: a/],
      [{ nodes: ["a"] }, {}, /nodes\[0\] is not an object/],
      [{ nodes: [{ name: "a" }] }, {}, /no column "id"; it has: name/],
      [[{ source: 1, target: 2 }], { maxRows: 1, colums: {} }, /unknown loadJsonGraph field "colums"/],
      [[{ source: 1, target: 2 }, { source: 1, target: 2 }], { maxRows: 1 }, /more than 1 rows/],
      [file([{ source: 1, target: 2 }]), { maxBytes: 5 }, /maxBytes/],
      ['{"nodes":[]}', {}, /new Blob/],
      [{ nodes: [Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`c${i}`, 1]))] }, {}, /1000 columns/],
    ];
    for (const [source, options, why] of cases) {
      const load = loadJsonGraph(source as JsonSource, options as LoadJsonOptions);
      await expect(load, String(why)).rejects.toThrow(why);
      await expect(load).rejects.toBeInstanceOf(RangeError);
    }
    // One row with many columns makes room for them in every row.
    const wide = Array.from({ length: 60_000 }, () => ({ id: 1 }) as Record<string, number>);
    for (let i = 0; i < 900; i++) (wide[0] as Record<string, number>)[`c${i}`] = 1;
    await expect(loadJsonGraph({ nodes: wide })).rejects.toThrow(/cells/);
  });

  it("gives up when aborted", async () => {
    const stop = new AbortController();
    const many = Array.from({ length: 200_000 }, (_, i) => ({ source: i, target: i + 1 }));
    const load = loadJsonGraph(many, { signal: stop.signal });
    // Not at once: in the middle of the work, which gives the page a turn now and then.
    setTimeout(() => stop.abort(new Error("enough")), 5);
    await expect(load).rejects.toThrow("enough");
  });
});

describe("addresses", () => {
  const serve = (answer: (url: string, init: RequestInit) => Response) => {
    const fetched = vi.fn(async (url: string | URL, init: RequestInit) => answer(String(url), init));
    vi.stubGlobal("fetch", fetched);
    return fetched;
  };

  it("fetches with the request given, and reads JSON or CSV", async () => {
    const fetched = serve((url) => new Response(url.endsWith("csv") ? "source,target\na,b\n" : '{"links":[{"source":"a","target":"b"}]}'));
    const request = { headers: { authorization: "Bearer t" } };
    expect((await loadJsonGraph("/api/graph", { request })).ids).toEqual(["a", "b"]);
    expect(fetched).toHaveBeenLastCalledWith("/api/graph", request);
    expect((await loadGraph({ links: new URL("https://example.com/links.csv") })).ids).toEqual(["a", "b"]);
  });

  it("does not follow an address inside a file", async () => {
    const fetched = serve(() => new Response('{"nodes":"https://elsewhere.example/steal","links":[]}'));
    await expect(loadJsonGraph("/api/graph", { request: { headers: { authorization: "secret" } } })).rejects.toThrow(/nodes is not a list/);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("says what the server answered, and stops at maxBytes whatever the length given", async () => {
    serve(() => new Response("no", { status: 404, statusText: "Not Found" }));
    await expect(loadJsonGraph("/gone")).rejects.toThrow("the server answered 404 Not Found");
    serve(() => new Response("[]", { headers: { "content-length": "999" } }));
    await expect(loadJsonGraph("/large", { maxBytes: 100 })).rejects.toThrow(/maxBytes/);
    let sent = 0;
    const cancelled = vi.fn();
    serve(() => new Response(new ReadableStream({ pull: (c) => void (sent++, c.enqueue(new Uint8Array(50))), cancel: cancelled })));
    await expect(loadJsonGraph("/endless", { maxBytes: 100 })).rejects.toThrow(/maxBytes/);
    expect(cancelled).toHaveBeenCalled();
    expect(sent).toBeLessThan(10);
  });
});

describe("the JSON worker", () => {
  const MB = 1024 * 1024;
  const make = standIns(() => import("../src/loaders/json-worker.js"));
  const warn = vi.spyOn(console, "warn");
  /** The text, made this many bytes long with blanks. */
  const sized = (text: string, bytes: number) => new Blob([text, " ".repeat(bytes - text.length)]);
  const nodes = '[{"id":1234567890123456789,"label":"Siti","at":{"city":"Bogor"},"score":1.5},{"id":1234567890123456788,"label":"Joko"}]';
  const links = '[{"from":1234567890123456789,"to":1234567890123456788,"kind":"follow","weight":2},{"from":1234567890123456789,"to":3}]';
  const columns = { source: "from", target: "to" };

  beforeEach(() => {
    StandIn.started = [];
    warn.mockReset();
  });

  it("gives the same graph as the page does, IDs of 19 digits apart", async () => {
    const whole = `{"nodes":${nodes},"edges":${links}}`;
    for (const [source, moved] of [
      [sized(whole, MB), 1],
      [{ nodes: sized(nodes, MB), links: file(links) }, 2],
      [{ links: sized(links, MB) }, 1],
    ] as const) {
      const page = await loadJsonGraph(source, { columns, worker: false });
      expect(StandIn.started).toHaveLength(0);
      const g = await loadJsonGraph(source, { columns: new Proxy(columns, {}), worker: make() });
      expect(g).toEqual(page);
      expect(g.ids.slice(0, 2)).toEqual(["1234567890123456789", "1234567890123456788"]);
      expect(StandIn.started.map((w) => [w.ended, w.moved])).toEqual([[true, moved]]);
      StandIn.started = [];
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("is used from 1 MB on, for files only", async () => {
    const used = async (source: JsonSource) => {
      StandIn.started = [];
      await loadJsonGraph(source, { columns, worker: make() });
      return StandIn.started.length;
    };
    expect(await used(sized(links, MB - 1))).toBe(0);
    expect(await used(sized(links, MB))).toBe(1);
    expect(await used({ nodes: sized(nodes, MB / 2), links: sized(links, MB / 2) })).toBe(1);
    expect(await used({ nodes: sized(nodes, MB), links: [{ from: "a", to: "b" }] })).toBe(0);
    expect(await used({ nodes: [{ id: "a" }], links: sized(links, MB) })).toBe(0);
  });

  it("is the package's own where there are workers", async () => {
    let asked: unknown[] = [];
    vi.stubGlobal("Worker", class extends StandIn {
      constructor(...given: unknown[]) {
        super("real", () => import("../src/loaders/json-worker.js"));
        asked = given;
      }
    });
    await loadJsonGraph(sized(links, MB), { columns });
    expect(String(asked[0])).toMatch(/loaders\/json-worker\.js$/);
    expect(asked[1]).toEqual({ type: "module" });
  });

  it("reports what is wrong with a file as the page does", async () => {
    for (const [text, options, problem] of [
      ["{", {}, /the source is not valid JSON/],
      ['{"data":[]}', {}, /has no list "nodes", "links" or "edges"; it has: data/],
      ['{"nodes":"https://elsewhere.example/steal"}', {}, /nodes is not a list/],
      [links, { maxRows: 1 }, /maxRows/],
    ] as const) {
      for (const worker of [false, make()] as const) {
        const error = await loadJsonGraph(sized(text, MB), { ...options, worker }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RangeError);
        expect(String(error)).toMatch(problem);
      }
    }
    expect(StandIn.started).toHaveLength(4);
  });

  it("leaves the work to the page, with one warning, where it cannot start", async () => {
    for (let i = 0; i < 2; i++) expect((await loadJsonGraph(sized(links, MB), { columns, worker: make("missing") })).ids).toHaveLength(3);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).toMatch(/large JSON files .* loadJsonGraph/);
  });

  it("is not started for a load that was given up before", async () => {
    const [start, inPage] = [vi.fn(), vi.fn()];
    const signal = AbortSignal.abort(new Error("enough"));
    await expect(readAway({ job: {}, bytes: [], start, choice: start, signal, inPage, names: { files: "", loader: "" } })).rejects.toThrow("enough");
    expect([start, inPage].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  });

  it("ends when the load is given up, and refuses a wrong worker option", async () => {
    const stop = new AbortController();
    const load = loadJsonGraph(sized(links, MB), { signal: stop.signal, worker: make("silent") });
    await vi.waitFor(() => expect(StandIn.started).toHaveLength(1));
    stop.abort(new Error("enough"));
    await expect(load).rejects.toThrow("enough");
    expect(StandIn.started[0]?.ended).toBe(true);
    await expect(loadJsonGraph([], { worker: true as never })).rejects.toThrow(/worker must be/);
  });
});
