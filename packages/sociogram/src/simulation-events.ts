// Turns observations of the engine into events, in order, without re-entrancy,
// and builds the tick payload.

import { simulationEvents } from "./simulation.js";
import type { SimulationEventName, SimulationState } from "./simulation.js";
import type { SimulationTick } from "./types.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

export interface NotifierDeps {
  /** The current state and whether the layout stepped; `undefined` once destroyed. */
  observe(): { state: SimulationState; ticked: boolean } | undefined;
  deliver(name: SimulationEventName): void;
}

export class SimulationNotifier {
  readonly #deps: NotifierDeps;
  #state: SimulationState = "stopped";
  #queue: SimulationEventName[] = [];
  #delivering = false;
  #gone = false;

  constructor(deps: NotifierDeps) {
    this.#deps = deps;
  }

  /** Look at the engine and deliver what changed. Safe to call from a listener. */
  sync(): void {
    const seen = this.#deps.observe();
    if (seen === undefined) {
      this.#gone = true;
      return;
    }
    // The common case, every frame: nothing to say, nothing to allocate.
    if (seen.state === this.#state && !seen.ticked) return;
    this.#queue.push(...simulationEvents(this.#state, seen.state, seen.ticked));
    this.#state = seen.state;
    if (this.#delivering) return; // the running loop below delivers them in order
    this.#delivering = true;
    try {
      for (let name = this.#queue.shift(); name !== undefined && !this.#gone; name = this.#queue.shift()) {
        this.#deps.deliver(name);
      }
    } finally {
      this.#delivering = false;
    }
  }

  /** The view was destroyed: deliver nothing more. */
  close(): void {
    this.#gone = true;
    this.#queue.length = 0;
  }
}

/** The payload of `simulationTick`; `hovered` is the node under the pointer or -1. */
export function buildTick(engine: Sociogram, hovered: number): SimulationTick {
  const tick: SimulationTick = { energy: engine.simulation_energy() };
  if (hovered >= 0) {
    const p = engine.node_screen_position(hovered);
    if (p.length === 2) {
      const w = engine.screen_to_world(p[0] as number, p[1] as number);
      tick.hoveredIndex = hovered;
      tick.hoveredPosition = { x: w[0] as number, y: w[1] as number };
    }
  }
  return tick;
}
