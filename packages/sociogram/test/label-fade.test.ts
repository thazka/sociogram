import { describe, expect, it } from "vitest";
import { LabelController, opacityOf } from "../src/label-controller.js";
import type { LabelEngine, LabelStyle, LabelSurface, PlacedLabel } from "../src/label-controller.js";
import { FADE_MS, HIDDEN_MS } from "../src/label-fade.js";

const style: LabelStyle = {
  prefix: "normal 400",
  family: "sans-serif",
  size: 10,
  color: "white",
  background: "transparent",
  padX: 0,
  padY: 0,
  offset: 0,
  lineHeight: 10,
};

interface Seen {
  strength?: number;
  hidden?: boolean;
  dimmed?: boolean;
  x?: number;
}

/** Nodes "a", "b", ... in a row, 100 pixels apart, in a graph in space. */
function setup(nodes: Record<number, Seen>) {
  const state = { nodes, picks: Object.keys(nodes).map(Number), yaw: 0, inSpace: true, now: 1000, reads: 0 };
  let last: readonly PlacedLabel[] = [];
  const surface: LabelSurface = {
    style: () => style,
    measure: (text) => text.length * 6,
    place: (items) => void (last = [...items]),
    destroy: () => undefined,
  };
  const x = (i: number): number => state.nodes[i]?.x ?? i * 100 + 50;
  const engine = {
    camera: () => (state.inSpace ? [0, 0, 1, 0, state.yaw, 0] : [0, 0, 1]),
    label_picks: () => (state.reads++, state.picks.flatMap((i) => [i, x(i), 20, state.nodes[i]?.dimmed ? 1 : 0])),
    world_to_screen: () => [0, 0],
    labels_in_space: (list: Uint32Array) =>
      state.inSpace ? [...list].flatMap((i) => (state.nodes[i] === undefined ? [NaN, NaN, 0, 0] : [x(i), 20, state.nodes[i]?.strength ?? 1, state.nodes[i]?.hidden ? 1 : 0])) : [],
  } as unknown as LabelEngine;
  const labels = new LabelController(surface, () => state.now);
  labels.setTexts(["a", "b", "c", "d"]);
  const frame = (ms = 0): Record<string, number> => {
    state.now += ms;
    labels.update(engine, 1, false);
    return Object.fromEntries(last.map((l) => [l.text, Math.round(opacityOf(l, 0.2) * 100) / 100]));
  };
  const frames = (ms: number): Record<string, number> => {
    let shown = frame();
    for (let t = 0; t < ms; t += 10) shown = frame(10);
    return shown;
  };
  return { state, labels, frame, frames, last: () => last };
}

describe("labels of a graph in space", () => {
  it("are as strong as their node, and those of hidden nodes are not there", () => {
    const { frame } = setup({ 0: {}, 1: { strength: 0.4 }, 2: { hidden: true }, 3: { strength: 0.5, dimmed: true } });
    expect(frame()).toEqual({ a: 1, b: 0.4, d: 0.1 });
  });

  it("go softly, and only when the node has been hidden for a while", () => {
    const { state, frame, frames } = setup({ 0: {}, 1: {} });
    frame();
    state.nodes[1] = { hidden: true };
    state.yaw = 1;
    expect(frames(HIDDEN_MS - 20)).toEqual({ a: 1, b: 1 });
    const half = frames(20 + FADE_MS / 2);
    expect(half.b).toBeGreaterThan(0.2);
    expect(half.b).toBeLessThan(0.8);
    expect(frames(FADE_MS + 10)).toEqual({ a: 1 });
  });

  it("stay when the node is hidden only for a moment, each time anew", () => {
    const { state, frame, frames } = setup({ 0: {} });
    frame();
    for (let k = 1; k < 5; k++) {
      state.nodes[0] = { hidden: k % 2 === 1 };
      state.yaw = k;
      expect(frames(HIDDEN_MS - 100)).toEqual({ a: 1 });
    }
  });

  it("come softly, also without the camera moving, and then rest", () => {
    const { state, frame, frames } = setup({ 0: {}, 1: { hidden: true } });
    expect(frame()).toEqual({ a: 1 });
    state.nodes[1] = {};
    state.yaw = 1;
    expect(frame(1000)).toEqual({ a: 1, b: 0 });
    const some = frame(30).b as number;
    expect(some).toBeCloseTo(30 / FADE_MS, 1);
    // A slow frame does not make it jump.
    expect(frame(5000).b).toBeCloseTo(some + 50 / FADE_MS, 1);
    expect(frames(FADE_MS)).toEqual({ a: 1, b: 1 });
    const before = state.reads;
    frames(500);
    expect(state.reads).toBe(before);
  });

  it("follow the turn in every frame", () => {
    const { state, frame, last } = setup({ 0: {} });
    frame();
    state.nodes[0] = { x: 80 };
    state.yaw = 0.1; // only the angle is different
    frame(16);
    expect(last()[0]?.left).toBe(77);
  });

  it("go softly where the node is when it is not chosen any more, and at once behind the camera", () => {
    const { state, frame, last } = setup({ 0: {}, 1: {}, 2: {} });
    frame();
    state.picks = [0];
    state.nodes[1] = { x: 170 };
    delete state.nodes[2];
    state.yaw = 1;
    frame(16);
    expect(last().map((l) => l.text)).toEqual(["a", "b"]);
    expect(last()[1]?.left).toBe(167);
  });

  it("make room at once for a label that is more important", () => {
    const { state, frame, frames } = setup({ 0: {}, 1: {} });
    frame();
    state.nodes[1] = { x: 52 };
    state.yaw = 1;
    expect(frame(10).b).toBeGreaterThan(0);
    expect(frames(FADE_MS + 10)).toEqual({ a: 1 });
  });

  it("are always there for nodes that were asked for", () => {
    const hidden = { hidden: true, strength: 0.3 };
    const { labels, frame } = setup({ 0: hidden, 1: hidden, 2: hidden, 3: hidden });
    labels.setHovered(0);
    labels.setFocused(1);
    labels.setOptions({ ids: [2] });
    expect(frame()).toEqual({ a: 1, b: 1, c: 1 });
  });

  it("are finished at once for a picture", () => {
    const { state, labels, frame } = setup({ 0: {}, 1: {}, 2: { hidden: true } });
    frame();
    state.nodes = { 0: {}, 1: { hidden: true }, 2: {} };
    labels.settle();
    expect(frame(1)).toEqual({ a: 1, c: 1 });
  });

  it("are as ever in the plane, also after a visit to space", () => {
    const { state, frame, last } = setup({ 0: {}, 1: { hidden: true } });
    frame();
    state.inSpace = false;
    expect(frame(16)).toEqual({ a: 1, b: 1 });
    expect(last().every((l) => !("strength" in l))).toBe(true);
    const before = state.reads;
    frame(16);
    expect(state.reads).toBe(before);
    state.inSpace = true;
    expect(frame(16)).toEqual({ a: 1 });
  });
});
