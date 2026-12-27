import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startFrameLoop } from "../src/frame-loop.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

let next: FrameRequestCallback | undefined;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => ((next = f), 1));
  vi.stubGlobal("cancelAnimationFrame", () => (next = undefined));
});
afterEach(() => void vi.unstubAllGlobals());

/** Runs one frame per outcome, 10 ms apart; what the engine was told. */
function play(outcomes: ("drawn" | "waiting" | "still")[]) {
  let now = 0;
  const times: number[] = [];
  const snapshots: number[] = [];
  const painted: number[] = [];
  const nudged: number[] = [];
  const engine = {
    frame: () => outcomes[now / 10] === "drawn",
    awaits_gpu: () => outcomes[now / 10] === "waiting",
    report_frame_time: (ms: number) => void times.push(ms),
    request_snapshot: () => (snapshots.push(now / 10), true),
    poll_snapshot: () => false,
    nudge_gpu: () => void nudged.push(now / 10),
  } as unknown as Sociogram;
  const stop = startFrameLoop({
    engine: () => engine,
    paint: () => void painted.push(now / 10),
    afterFrame: () => {},
    snapshotEvery: () => 100,
    afterSnapshot: () => {},
    failed: (e) => {
      throw e;
    },
  });
  for (; now / 10 < outcomes.length; now += 10) next?.(now);
  stop();
  return { times, snapshots, painted, nudged };
}

describe("startFrameLoop", () => {
  it("counts the frames skipped for the GPU as part of the frame time", () => {
    expect(play(["drawn", "waiting", "waiting", "drawn", "drawn"]).times).toEqual([30, 10]);
  });

  it("does not count a still period as a slow frame", () => {
    expect(play(["drawn", "still", "still", "drawn", "drawn"]).times).toEqual([10]);
  });

  it("copies the positions once the picture is still, not while it waits", () => {
    expect(play(["drawn", "waiting", "drawn", "waiting", "still", "still"]).snapshots).toEqual([0, 4]);
  });

  it("lets the host paint exactly the frames that have a new picture", () => {
    expect(play(["drawn", "waiting", "drawn", "still"]).painted).toEqual([0, 2]);
  });

  it("nudges the GPU between frames, in Firefox only", () => {
    const outcomes = ["drawn", "waiting", "drawn", "still"] as const;
    const agents = {
      firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:149.0) Gecko/20100101 Firefox/149.0",
      chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    };
    const nudged = Object.entries(agents).map(([name, userAgent]) => {
      vi.stubGlobal("navigator", { userAgent });
      return [name, play([...outcomes]).nudged];
    });
    expect(nudged).toEqual([["firefox", [1, 3]], ["chrome", []], ["safari", []]]);
  });
});
