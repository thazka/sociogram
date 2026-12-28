// How fast the pointer was when it let go of a graph in space, so that the
// graph can turn on. A pointer that rested before it let go has no speed.

/** Only the movement of the last milliseconds counts. */
const WINDOW_MS = 60;
/** Slower than this (CSS pixels per millisecond) is no swing. */
const LEAST_SPEED = 0.1;

export class Swing {
  #moves: Array<{ time: number; dx: number; dy: number }> = [];

  /** The pointer moved by this much; `time` is that of the event in milliseconds. */
  add(time: number, dx: number, dy: number): void {
    this.#moves.push({ time, dx, dy });
    while ((this.#moves[0]?.time ?? time) < time - WINDOW_MS) this.#moves.shift();
  }

  /** The speed in CSS pixels per millisecond, or `undefined` for (almost) none. Forgets the movement. */
  release(time: number): readonly [number, number] | undefined {
    const moves = this.#moves.filter((m) => m.time >= time - WINDOW_MS);
    this.#moves = [];
    // The first move only says when the counting starts.
    const start = moves.shift()?.time;
    if (start === undefined || moves.length === 0 || time <= start) return undefined;
    const speed = (way: "dx" | "dy"): number => moves.reduce((sum, m) => sum + m[way], 0) / (time - start);
    const [vx, vy] = [speed("dx"), speed("dy")];
    return Math.hypot(vx, vy) < LEAST_SPEED ? undefined : [vx, vy];
  }
}
