import { describe, expect, it, vi } from "vitest";
import { CALM_STEP, GLIDE, KeyTurn, TURN_SPEED } from "../src/key-turn.js";
import type { TurnPress } from "../src/key-turn.js";

const key = (code: string, more: Partial<TurnPress> = {}): TurnPress => ({ code, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...more });

function setup() {
  const state = { space: true, calm: false };
  const target = { inSpace: () => state.space, calm: () => state.calm, turn: vi.fn(), glide: vi.fn() };
  const keys = new KeyTurn(target);
  /** One frame at each of these times. */
  const frames = (...times: number[]) => times.forEach((t) => keys.frame(() => t));
  /** Degrees turned since the last call. */
  const turned = () => target.turn.mock.calls.splice(0).reduce(([x, y], [dx, dy]) => [x + dx, y + dy], [0, 0]);
  return { state, target, keys, frames, turned };
}
const PER_MS = TURN_SPEED / 1000;

describe("turning with keys", () => {
  it("turns while a key is down, as far at any frame rate", () => {
    const { keys, frames, turned } = setup();
    for (const [code, right, up] of [["KeyW", 0, 1], ["KeyA", -1, 0], ["KeyS", 0, -1], ["KeyD", 1, 0]] as const) {
      expect(keys.press(key(code))).toBe(true);
      frames(0, 10, 20, 50, 100);
      const [x = 0, y = 0] = turned();
      expect(x).toBeCloseTo(right * 100 * PER_MS);
      expect(y).toBeCloseTo(up * 100 * PER_MS);
      keys.release(code);
      frames(110, 120);
      expect(turned()).toEqual([0, 0]);
    }
  });

  it("glides when the last key is let go, the way it was turning", () => {
    const { keys, frames, target } = setup();
    keys.press(key("KeyW"));
    keys.press(key("KeyD"));
    frames(0, 10);
    expect(target.turn).toHaveBeenLastCalledWith(10 * PER_MS, 10 * PER_MS);
    keys.release("KeyW");
    expect(target.glide).not.toHaveBeenCalled();
    keys.release("KeyX");
    keys.release("KeyD");
    keys.release("KeyD");
    expect(target.glide.mock.calls).toEqual([[PER_MS * GLIDE, 0]]);
  });

  it("does not run faster because a key repeats, nor jump after a long pause", () => {
    const { keys, frames, turned } = setup();
    keys.press(key("KeyD"));
    frames(0);
    expect(keys.press(key("KeyD"))).toBe(true);
    frames(10, 5000);
    expect(turned()[0]).toBeCloseTo(110 * PER_MS);
  });

  it("does not count the time between two presses", () => {
    const { keys, frames, turned } = setup();
    keys.press(key("KeyD"));
    frames(0, 10);
    keys.release("KeyD");
    turned();
    keys.press(key("KeyD"));
    frames(60);
    expect(turned()).toEqual([0, 0]);
  });

  it("leaves the keys to the page in the plane, with a modifier, and other keys", () => {
    const { keys, frames, state, target } = setup();
    for (const e of [key("KeyE"), key(""), ...["shiftKey", "altKey", "ctrlKey", "metaKey"].map((m) => key("KeyS", { [m]: true }))]) expect(keys.press(e)).toBe(false);
    state.space = false;
    expect(keys.press(key("KeyW"))).toBe(false);
    frames(0, 10);
    expect(target.turn).not.toHaveBeenCalled();
  });

  it("stops when the keyboard leaves, a system key is pressed or the graph goes back to the plane", () => {
    const ends: Array<(s: ReturnType<typeof setup>) => void> = [
      ({ keys }) => keys.stop(),
      ({ keys }) => void keys.press(key("MetaLeft", { metaKey: true })),
      ({ state, frames }) => {
        state.space = false;
        frames(20);
        state.space = true;
      },
    ];
    for (const end of ends) {
      const s = setup();
      s.keys.press(key("KeyW"));
      s.frames(0, 10);
      s.turned();
      end(s);
      s.frames(30, 40);
      s.keys.release("KeyW");
      expect(s.turned()).toEqual([0, 0]);
      expect(s.target.glide).not.toHaveBeenCalled();
    }
  });

  it("does not glide in the plane", () => {
    const { keys, state, target } = setup();
    keys.press(key("KeyW"));
    state.space = false;
    keys.release("KeyW");
    expect(target.glide).not.toHaveBeenCalled();
  });

  it("steps instead of gliding for users who asked for less motion", () => {
    const { keys, state, target } = setup();
    state.calm = true;
    keys.press(key("KeyA"));
    keys.press(key("KeyA"));
    keys.release("KeyA");
    expect(target.turn.mock.calls).toEqual([[-CALM_STEP, 0]]);
    expect(target.glide).not.toHaveBeenCalled();
  });
});
