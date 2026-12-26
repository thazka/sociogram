import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CpuLimitError, WebGpuUnsupportedError } from "../src/errors.js";
import { DEFAULT_CPU_LIMIT, resolveCpuLimit, withinCpuLimit } from "../src/renderer.js";
import type { CpuLimit, Renderer } from "../src/renderer.js";

/** A page of its own: it is told about the CPU once per page. */
async function choose(gpu: unknown, ...wanted: (Renderer | "auto" | undefined)[]): Promise<Renderer[]> {
  vi.stubGlobal("navigator", gpu === undefined ? {} : { gpu });
  vi.resetModules();
  const { chooseRenderer } = await import("../src/renderer.js");
  const out: Renderer[] = [];
  for (const w of wanted) out.push(await chooseRenderer(w));
  return out;
}

const adapter = (found: unknown) => ({ requestAdapter: vi.fn(() => Promise.resolve(found)) });

describe("chooseRenderer", () => {
  let info: ReturnType<typeof vi.spyOn>;
  beforeEach(() => void (info = vi.spyOn(console, "info").mockImplementation(() => {})));
  afterEach(() => {
    info.mockRestore();
    vi.unstubAllGlobals();
  });

  it("takes the GPU when there is one, and says nothing", async () => {
    expect(await choose(adapter({}), undefined, "auto", "webgpu")).toEqual(["webgpu", "webgpu", "webgpu"]);
    expect(info).not.toHaveBeenCalled();
  });

  it.each([
    ["no WebGPU", undefined],
    ["no adapter", adapter(null)],
    ["an adapter request that fails", { requestAdapter: () => Promise.reject(new Error("blocked")) }],
  ])("takes the CPU with %s, and tells the developer once", async (_, gpu) => {
    expect(await choose(gpu, "auto", undefined)).toEqual(["cpu", "cpu"]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toContain("cpuLimit");
  });

  it("does not ask for the GPU when the CPU was asked for", async () => {
    const gpu = adapter({});
    expect(await choose(gpu, "cpu")).toEqual(["cpu"]);
    expect(gpu.requestAdapter).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it("never falls back when WebGPU was asked for", async () => {
    await expect(choose(undefined, "webgpu")).rejects.toMatchObject({ name: "WebGpuUnsupportedError" });
    expect(new WebGpuUnsupportedError("x").name).toBe("WebGpuUnsupportedError");
  });

  it("rejects an unknown renderer", async () => {
    await expect(choose(adapter({}), "webgl" as Renderer)).rejects.toThrow(RangeError);
  });
});

describe("resolveCpuLimit", () => {
  it("fills in what is left out", () => {
    expect(resolveCpuLimit(undefined)).toEqual(DEFAULT_CPU_LIMIT);
    expect(resolveCpuLimit({})).toEqual(DEFAULT_CPU_LIMIT);
    expect(resolveCpuLimit({ nodes: 10 })).toEqual({ nodes: 10, links: DEFAULT_CPU_LIMIT.links });
    expect(resolveCpuLimit({ links: 0 })).toEqual({ nodes: DEFAULT_CPU_LIMIT.nodes, links: 0 });
    expect(resolveCpuLimit(false)).toBeUndefined();
  });

  it.each([{ nodes: -1 }, { nodes: 1.5 }, { links: NaN }, { links: Infinity }, { nodes: 2 ** 32 }, { node: 5 }, null, true, 5])(
    "rejects %j",
    (limit) => {
      expect(() => resolveCpuLimit(limit as CpuLimit)).toThrow(RangeError);
    },
  );
});

describe("withinCpuLimit", () => {
  const limit = { nodes: 3, links: 4 };
  const refuse = () => {
    throw Object.assign(new Error("engine"), { name: "TooLarge", nodes: 7, links: 8 });
  };

  it("hands through what the engine returns", () => {
    expect(withinCpuLimit(limit, () => 5)).toBe(5);
  });

  it("turns the engine's refusal into an error with the numbers", () => {
    let error: unknown;
    try {
      withinCpuLimit(limit, refuse);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(CpuLimitError);
    expect(error).toMatchObject({ name: "CpuLimitError", size: { nodes: 7, links: 8 }, limit });
    for (const part of ["7 nodes", "8 links", "3 nodes", "4 links", "cpuLimit"]) {
      expect((error as Error).message).toContain(part);
    }
  });

  it("leaves other errors alone", () => {
    const bad = new Error("invalid graph");
    expect(() =>
      withinCpuLimit(limit, () => {
        throw bad;
      }),
    ).toThrow(bad);
  });
});
