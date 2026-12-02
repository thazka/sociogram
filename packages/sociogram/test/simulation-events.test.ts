import { describe, expect, it } from "vitest";
import { SimulationNotifier } from "../src/simulation-events.js";
import type { SimulationEventName, SimulationState } from "../src/simulation.js";

function setup() {
  const world = { state: "stopped" as SimulationState, ticked: false, alive: true };
  const seen: SimulationEventName[] = [];
  let onEvent: ((name: SimulationEventName) => void) | undefined;
  const notifier = new SimulationNotifier({
    observe: () => {
      if (!world.alive) return undefined;
      const ticked = world.ticked;
      world.ticked = false;
      return { state: world.state, ticked };
    },
    deliver: (name) => {
      seen.push(name);
      onEvent?.(name);
    },
  });
  return { world, seen, notifier, on: (fn: (name: SimulationEventName) => void) => (onEvent = fn) };
}

describe("SimulationNotifier", () => {
  it("delivers changes once and nothing when nothing changed", () => {
    const { world, seen, notifier } = setup();
    world.state = "running";
    notifier.sync();
    notifier.sync();
    expect(seen).toEqual(["start"]);
  });

  it("keeps the order when a listener changes the state from inside an event", () => {
    const { world, seen, notifier, on } = setup();
    world.state = "running";
    notifier.sync();
    on((name) => {
      if (name !== "tick") return;
      on(() => undefined);
      world.state = "running"; // the listener restarts the simulation
      notifier.sync();
    });
    world.state = "stopped";
    world.ticked = true; // observed: tick, then end
    notifier.sync();
    expect(seen).toEqual(["start", "tick", "end", "start"]);
  });

  it("never runs one listener inside another", () => {
    const { world, notifier, on } = setup();
    let depth = 0;
    let deepest = 0;
    on(() => {
      depth++;
      deepest = Math.max(deepest, depth);
      if (depth === 1) {
        world.state = "paused"; // a listener changes the state from inside an event
        notifier.sync();
      }
      depth--;
    });
    world.state = "running";
    world.ticked = true; // start, tick
    notifier.sync();
    expect(deepest).toBe(1);
  });

  it("drops the rest once the view is gone", () => {
    const { world, seen, notifier, on } = setup();
    world.state = "running";
    world.ticked = true; // start, tick
    on(() => notifier.close());
    notifier.sync();
    expect(seen).toEqual(["start"]);
  });
});
