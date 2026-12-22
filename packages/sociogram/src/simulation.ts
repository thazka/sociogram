// Pure helpers for the simulation controls: settings validation and the
// translation of engine state changes into events. No DOM, no wasm.

export type SimulationState = "running" | "paused" | "stopped";

export interface LayoutSettings {
  /** Pull towards the middle of the layout space. 0 or more. */
  gravity: number;
  /** Pull towards the centre of mass of all nodes. 0 (off) or more. */
  center: number;
  /** How strongly nodes push each other away. 0 or more. */
  repulsion: number;
  /** Stiffness of links. 0 or more. */
  linkSpring: number;
  /** Rest length of a link, in world units. More than 0. */
  linkDistance: number;
  /** Share of velocity lost each step, from 0 up to (not including) 1. */
  friction: number;
  /** Share of energy lost each step, from 0 up to (not including) 1. */
  decay: number;
  /** How hard overlapping nodes push each other apart, 0 (off, default) to 1. */
  collision: number;
  /** One collision radius for every node, in world units. 0 (default) takes each node's own size. */
  collisionRadius: number;
  /** Added to every collision radius: nodes keep a gap of twice this. 0 or more. */
  collisionPadding: number;
}

/** The order of the engine's array. */
const KEYS = ["gravity", "center", "repulsion", "linkSpring", "linkDistance", "friction", "decay", "collision", "collisionRadius", "collisionPadding"] as const;
const MAX = 1e9;

function valid(key: (typeof KEYS)[number], value: number): boolean {
  // The engine works in 32-bit floats, so check the value it will really get.
  const v = Math.fround(value);
  if (!Number.isFinite(v)) return false;
  if (key === "friction" || key === "decay") return v >= 0 && v < 1;
  if (key === "linkDistance") return v > 0 && v <= MAX;
  if (key === "collision") return v >= 0 && v <= 1;
  return v >= 0 && v <= MAX;
}

/** `current` with `patch` applied. Throws `RangeError` (applying nothing) on any bad value or unknown key. */
export function mergeSettings(current: LayoutSettings, patch: Partial<LayoutSettings>): LayoutSettings {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (!(KEYS as readonly string[]).includes(key)) throw new RangeError(`unknown layout setting "${key}"`);
    if (value === undefined) continue;
    const k = key as (typeof KEYS)[number];
    if (typeof value !== "number" || !valid(k, value)) {
      throw new RangeError(`layout setting ${key} has an invalid value: ${String(value)}`);
    }
    next[k] = value;
  }
  return next;
}

export function settingsToArray(settings: LayoutSettings): Float32Array {
  return Float32Array.from(KEYS, (k) => settings[k]);
}

export function settingsFromArray(values: ArrayLike<number>): LayoutSettings {
  const out = {} as LayoutSettings;
  KEYS.forEach((k, i) => (out[k] = values[i] as number));
  return out;
}

const STATES: readonly SimulationState[] = ["running", "paused", "stopped"];

export function stateFromCode(code: number): SimulationState {
  const state = STATES[code];
  if (state === undefined) throw new RangeError(`unknown simulation state ${code}`);
  return state;
}

export type SimulationEventName = "start" | "pause" | "resume" | "end" | "tick";

/** The events for one observation: a start or resume comes before the tick, a pause or end after it. */
export function simulationEvents(previous: SimulationState, next: SimulationState, ticked: boolean): SimulationEventName[] {
  const out: SimulationEventName[] = [];
  const changed = previous !== next;
  if (changed && next === "running") out.push(previous === "paused" ? "resume" : "start");
  if (ticked) out.push("tick");
  if (changed && next === "paused") out.push("pause");
  if (changed && next === "stopped") out.push("end");
  return out;
}
