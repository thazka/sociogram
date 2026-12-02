import { describe, expect, it } from "vitest";
import { mergeSettings, settingsFromArray, settingsToArray, simulationEvents, stateFromCode } from "../src/simulation.js";
import type { LayoutSettings } from "../src/simulation.js";

const base: LayoutSettings = { gravity: 0.5, center: 0, repulsion: 20, linkSpring: 0.25, linkDistance: 30, friction: 0.5, decay: 0.25 };

describe("layout settings", () => {
  it("merges a partial change and leaves the rest", () => {
    expect(mergeSettings(base, { linkDistance: 60 })).toEqual({ ...base, linkDistance: 60 });
    expect(mergeSettings(base, {})).toEqual(base);
    expect(mergeSettings(base, { gravity: undefined } as Partial<LayoutSettings>)).toEqual(base);
  });
  it("rejects every bad value with a RangeError", () => {
    const bad: Array<Partial<LayoutSettings>> = [
      { gravity: -1 }, { center: Number.NaN }, { repulsion: Number.POSITIVE_INFINITY }, { linkSpring: 2e9 },
      { linkDistance: 0 }, { friction: 1 }, { friction: 0.9999999999 }, { decay: -0.1 }, { decay: 1 },
      { gravity: "1" as unknown as number },
    ];
    for (const patch of bad) expect(() => mergeSettings(base, patch), JSON.stringify(patch)).toThrow(RangeError);
  });
  it("rejects unknown keys so a typo does not silently do nothing", () => {
    expect(() => mergeSettings(base, { gravty: 1 } as unknown as Partial<LayoutSettings>)).toThrow(/gravty/);
  });
  it("round-trips through the engine array in the documented order", () => {
    const array = settingsToArray(base);
    expect(Array.from(array)).toEqual([0.5, 0, 20, 0.25, 30, 0.5, 0.25]);
    expect(settingsFromArray(array)).toEqual(base);
  });
});

describe("simulation events", () => {
  it("decodes the engine state", () => {
    expect([0, 1, 2].map(stateFromCode)).toEqual(["running", "paused", "stopped"]);
    expect(() => stateFromCode(3)).toThrow(RangeError);
  });
  it.each([
    ["stopped", "running", false, ["start"]],
    ["paused", "running", false, ["resume"]],
    ["running", "paused", false, ["pause"]],
    ["running", "stopped", false, ["end"]],
    ["paused", "stopped", false, ["end"]],
    ["running", "running", false, []],
    ["stopped", "stopped", false, []],
    ["running", "running", true, ["tick"]],
    ["stopped", "stopped", true, ["tick"]],
    ["running", "stopped", true, ["tick", "end"]],
    ["stopped", "running", true, ["start", "tick"]],
  ] as const)("%s to %s (ticked: %s)", (previous, next, ticked, want) => {
    expect(simulationEvents(previous, next, ticked)).toEqual(want);
  });
});
