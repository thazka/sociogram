import { describe, expect, it, vi } from "vitest";
import { DEFAULT_KEYBOARD, KeyboardCursor, PAN_STEP, resolveKeyboard, ZOOM_STEP } from "../src/keyboard.js";
import type { KeyboardTarget, KeyPress } from "../src/keyboard.js";

const key = (name: string, more: Partial<KeyPress> = {}): KeyPress => ({ key: name, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, repeat: false, ...more });

/** Nodes 0 to 4 in a row; node 1 is linked to 0, 3 and 4 (and itself). */
function setup() {
  const links: Record<number, number[]> = { 1: [0, 1, 3, 4] };
  const target = {
    beside: vi.fn((index: number, dx: number) => (index + dx >= 0 && index + dx < 5 ? index + dx : -1)),
    first: vi.fn(() => 1),
    neighbors: vi.fn((index: number) => Uint32Array.from(links[index] ?? [])),
    show: vi.fn(),
    click: vi.fn(),
    clearSelection: vi.fn(() => true),
    look: vi.fn(),
    zoom: vi.fn(),
    fit: vi.fn(),
  } satisfies KeyboardTarget;
  const cursor = new KeyboardCursor(target);
  const press = (...names: string[]) => names.map((n) => (cursor.press(key(n)), cursor.index));
  return { target, cursor, press };
}

describe("the current node", () => {
  it("is chosen when the keyboard arrives, by a key too, and kept for the next time", () => {
    const { cursor, target, press } = setup();
    expect(press("ArrowRight")).toEqual([1]); // the first key only shows where it begins
    expect(press("ArrowRight")).toEqual([2]);
    cursor.enter();
    expect(cursor.index).toBe(2);
    expect(target.first).toHaveBeenCalledTimes(1);
    expect(target.show.mock.calls).toEqual([[1], [2], [2]]);
  });

  it("follows the arrows and stays where there is nothing further", () => {
    const { cursor, target, press } = setup();
    cursor.enter();
    expect(press("ArrowLeft", "ArrowLeft", "ArrowRight")).toEqual([0, 0, 1]);
    press("ArrowUp", "ArrowDown");
    expect(target.beside.mock.calls.slice(-2)).toEqual([
      [1, 0, -1],
      [1, 0, 1],
    ]);
  });

  it("goes round the linked nodes with N, back with Shift, and not to itself", () => {
    const { cursor, press } = setup();
    cursor.enter();
    expect(press("n", "n", "N", "n")).toEqual([0, 3, 4, 0]);
    expect((cursor.press(key("N", { shiftKey: true })), cursor.index)).toBe(4);
    cursor.place(1);
    expect((cursor.press(key("N", { shiftKey: true })), cursor.index)).toBe(4);
  });

  it("follows the links of the node last clicked or reached with an arrow", () => {
    const { cursor, press } = setup();
    cursor.place(1);
    expect(press("n", "Enter", "n")).toEqual([0, 0, 0]); // 0 was clicked and has no links
    expect(press("ArrowRight", "n")).toEqual([1, 0]);
  });

  it("does nothing without nodes", () => {
    const { cursor, target, press } = setup();
    target.first.mockReturnValue(-1);
    cursor.enter();
    expect(press("ArrowLeft", "n", "Enter", " ")).toEqual([-1, -1, -1, -1]);
    expect(target.show).not.toHaveBeenCalled();
    expect(target.click).not.toHaveBeenCalled();
  });

  it("keeps its node when the graph changes and starts anew when it was removed", () => {
    const { cursor, target, press } = setup();
    cursor.place(3);
    cursor.remap(Int32Array.from([0, -1, 1, 2, 3]));
    expect(cursor.index).toBe(2);
    cursor.remap(Int32Array.from([0, 1, -1, 2]));
    expect(cursor.index).toBe(-1);
    target.first.mockReturnValue(0);
    expect(press("ArrowRight", "ArrowRight")).toEqual([0, 1]);
  });

  it("follows links from where it is when the node they came from was removed", () => {
    const { cursor, target, press } = setup();
    cursor.place(1);
    press("n", "n"); // on 3, one of the links of 1
    cursor.remap(Int32Array.from([0, -1, 1, 2, 3]));
    press("n");
    expect(target.neighbors).toHaveBeenLastCalledWith(2);
  });
});

describe("the other keys", () => {
  it("click like the mouse does, once per press", () => {
    const { cursor, target } = setup();
    cursor.enter();
    cursor.press(key("Enter"));
    cursor.press(key(" ", { shiftKey: true }));
    cursor.press(key("Enter", { altKey: true }));
    expect(cursor.press(key("Enter", { repeat: true }))).toBe(true);
    expect(target.click.mock.calls).toEqual([
      [1, "replace"],
      [1, "add"],
      [1, "remove"],
    ]);
  });

  it("move, zoom and fit the view", () => {
    const { cursor, target } = setup();
    cursor.press(key("ArrowRight", { shiftKey: true }));
    cursor.press(key("ArrowUp", { shiftKey: true }));
    for (const k of ["+", "=", "-", "0"]) cursor.press(key(k));
    expect(target.look.mock.calls).toEqual([
      [PAN_STEP, 0],
      [0, -PAN_STEP],
    ]);
    expect(target.zoom.mock.calls).toEqual([[ZOOM_STEP], [ZOOM_STEP], [1 / ZOOM_STEP]]);
    expect(target.fit).toHaveBeenCalledTimes(1);
    expect(cursor.index).toBe(-1);
  });

  it("leave Escape to the page when nothing is selected", () => {
    const { cursor, target } = setup();
    expect(cursor.press(key("Escape"))).toBe(true);
    target.clearSelection.mockReturnValue(false);
    expect(cursor.press(key("Escape"))).toBe(false);
  });

  it("are left to the browser when they are not for the graph", () => {
    const { cursor, target } = setup();
    cursor.enter();
    target.show.mockClear();
    for (const k of ["Tab", "a", "F5", "toString", "PageDown"]) expect(cursor.press(key(k))).toBe(false);
    expect(cursor.press(key("n", { ctrlKey: true }))).toBe(false);
    expect(cursor.press(key("0", { metaKey: true }))).toBe(false);
    expect(cursor.press(key("ArrowLeft", { altKey: true }))).toBe(false); // back
    expect(target.show).not.toHaveBeenCalled();
    expect(target.fit).not.toHaveBeenCalled();
  });
});

describe("the options", () => {
  it("are on, off or texts", () => {
    expect(resolveKeyboard(undefined)).toBe(DEFAULT_KEYBOARD);
    expect(resolveKeyboard(true)).toBe(DEFAULT_KEYBOARD);
    expect(resolveKeyboard(false)).toBeUndefined();
    expect(resolveKeyboard({ label: "Graf" })).toEqual({ ...DEFAULT_KEYBOARD, label: "Graf" });
  });

  it.each([null, "on", { label: 1 }, { describe: "x" }, { labels: "x" }])("refuse %j", (bad) => {
    expect(() => resolveKeyboard(bad as never)).toThrow(RangeError);
  });

  it("describe a node in words", () => {
    expect(DEFAULT_KEYBOARD.describe({ index: 4, label: undefined, neighbors: 1, selected: false })).toBe("Node 4, linked to 1 node");
    expect(DEFAULT_KEYBOARD.describe({ index: 4, label: "Ada", neighbors: 2, selected: true })).toBe("Ada, linked to 2 nodes, selected");
  });
});
