// W, A, S and D turn a graph in space while they are held down, without a
// browser: the keys and the clock come in, angles go out.

/** Degrees per second while a key is down. */
export const TURN_SPEED = 90;
/** Let go of, the graph turns on with this part of the speed and slows down. */
export const GLIDE = 0.4;
/** Degrees that a press turns at once for users who asked for less motion, as nothing glides then. */
export const CALM_STEP = 10;
/** Milliseconds: a longer pause between two frames is not made up for. */
const LONGEST_FRAME = 100;

export interface TurnTarget {
  inSpace(): boolean;
  /** Move the eye around the graph, in degrees: to the right and up. */
  turn(right: number, up: number): void;
  /** Go on by itself, in degrees per millisecond, and slow down. */
  glide(right: number, up: number): void;
  /** The user asked for less motion. */
  calm(): boolean;
}

export type TurnPress = Pick<KeyboardEvent, "code" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">;

/** By the place of the key, so that it is the same four on every keyboard. */
const KEYS: ReadonlyMap<string, readonly [right: number, up: number]> = new Map([
  ["KeyW", [0, 1]],
  ["KeyA", [-1, 0]],
  ["KeyS", [0, -1]],
  ["KeyD", [1, 0]],
]);

export class KeyTurn {
  readonly #target: TurnTarget;
  readonly #held = new Set<string>();
  /** Time of the last frame with a key down. */
  #at: number | undefined;

  constructor(target: TurnTarget) {
    this.#target = target;
  }

  /** Returns whether the key meant something, so that the page must not use it too. */
  press(e: TurnPress): boolean {
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) {
      // While a system key is down, some systems do not tell when a letter is let go.
      this.stop();
      return false;
    }
    const way = KEYS.get(e.code);
    if (way === undefined || !this.#target.inSpace()) return false;
    if (this.#held.has(e.code)) return true; // it repeats
    this.#held.add(e.code);
    if (this.#target.calm()) this.#target.turn(way[0] * CALM_STEP, way[1] * CALM_STEP);
    return true;
  }

  release(code: string): void {
    const [right, up] = this.#way();
    if (!this.#held.delete(code) || this.#held.size > 0) return;
    this.#at = undefined;
    const speed = (TURN_SPEED / 1000) * GLIDE;
    if (this.#target.inSpace() && !this.#target.calm()) this.#target.glide(right * speed, up * speed);
  }

  /** The keyboard went elsewhere: no more is heard of the keys. */
  stop(): void {
    this.#held.clear();
    this.#at = undefined;
  }

  /** Once per frame. */
  frame(now: () => number): void {
    if (this.#held.size === 0) return;
    if (!this.#target.inSpace()) return this.stop();
    const at = now();
    const step = (TURN_SPEED / 1000) * Math.min(at - (this.#at ?? at), LONGEST_FRAME);
    this.#at = at;
    const [right, up] = this.#way();
    if (step > 0 && (right !== 0 || up !== 0)) this.#target.turn(right * step, up * step);
  }

  /** All keys that are down together. */
  #way(): [right: number, up: number] {
    let [right, up] = [0, 0];
    for (const code of this.#held) {
      const [x, y] = KEYS.get(code) ?? [0, 0];
      right += x;
      up += y;
    }
    return [right, up];
  }
}
