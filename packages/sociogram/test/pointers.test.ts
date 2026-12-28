import { describe, expect, it, vi } from "vitest";
import { PointerMachine, TOUCH_SLOP } from "../src/pointer.js";
import type { PointerConfig, PointerEngine, PointerInput } from "../src/pointer.js";
import { Pointers } from "../src/pointers.js";
import { wheelHandler } from "../src/wheel.js";

const mouse = (x: number, y: number): PointerInput => ({ x: x * 2, y: y * 2, clientX: x, clientY: y, shiftKey: false, altKey: false, touch: false, time: 0 });
const finger = (x: number, y: number): PointerInput => ({ ...mouse(x, y), touch: true });

/** A camera that works as the engine's does: what is under a canvas position. */
function setup(config: Partial<PointerConfig> = {}) {
  const camera = { zoom: 1, x: 0, y: 0 }; // canvas = world * zoom + offset
  const engine = {
    pick: vi.fn(() => -1),
    pickLink: vi.fn(() => -1),
    beginDrag: vi.fn(() => 7),
    dragTo: vi.fn(),
    endDrag: vi.fn(),
    panBy: vi.fn((dx: number, dy: number) => {
      camera.x += dx;
      camera.y += dy;
    }),
    zoomAt: vi.fn((factor: number, x: number, y: number) => {
      camera.x = x - (x - camera.x) * factor;
      camera.y = y - (y - camera.y) * factor;
      camera.zoom *= factor;
    }),
    inSpace: vi.fn(() => false),
    turnBy: vi.fn(),
    spin: vi.fn(),
    selectRect: vi.fn(),
    selectPolygon: vi.fn(),
    selectAt: vi.fn((): "none" | "node" | "link" | "ignored" => "none"),
    clearSelection: vi.fn(),
    hasSelection: vi.fn(() => true),
    toWorld: (x: number, y: number) => [(x - camera.x) / camera.zoom, (y - camera.y) / camera.zoom] as const,
  } satisfies PointerEngine;
  const overlay = { rectangle: vi.fn(), polygon: vi.fn(), hide: vi.fn() };
  const hooks = { dragStart: vi.fn(), drag: vi.fn(), dragEnd: vi.fn(), click: vi.fn(), linkClick: vi.fn(), selectionChanged: vi.fn() };
  const cfg: PointerConfig = { dragNodes: true, tool: "none", clickSelection: "node", linkClicks: false, ...config };
  const machine = new PointerMachine({ engine, overlay, hooks, config: () => cfg, scale: () => 2 });
  return { camera, engine, overlay, hooks, machine, pointers: new Pointers(machine) };
}
const under = ({ engine }: ReturnType<typeof setup>, e: PointerInput) => engine.toWorld(e.x, e.y);

describe("two fingers", () => {
  it("zoom and pan so that what is under them stays under them", () => {
    const t = setup();
    const [a, b] = [finger(100, 100), finger(200, 100)];
    t.pointers.down(1, a);
    t.pointers.down(2, b);
    expect(t.machine.busy).toBe(true);
    const [ofA, ofB] = [under(t, a), under(t, b)];
    // Three times as far apart, and further down.
    const [a2, b2] = [finger(50, 180), finger(350, 180)];
    t.pointers.move(1, a2);
    t.pointers.move(2, b2);
    expect(t.camera.zoom).toBeCloseTo(3);
    under(t, a2).forEach((n, i) => expect(n).toBeCloseTo(ofA[i] as number));
    under(t, b2).forEach((n, i) => expect(n).toBeCloseTo(ofB[i] as number));
    // Together again: as before.
    t.pointers.move(1, a);
    t.pointers.move(2, b);
    expect(t.camera).toEqual({ zoom: expect.closeTo(1), x: expect.closeTo(0), y: expect.closeTo(0) });
  });

  it("pan without zooming when they move together", () => {
    const t = setup();
    t.pointers.down(1, finger(100, 100));
    t.pointers.down(2, finger(200, 100));
    t.pointers.move(1, finger(130, 120));
    t.pointers.move(2, finger(230, 120));
    expect(t.camera).toEqual({ zoom: expect.closeTo(1), x: expect.closeTo(60), y: expect.closeTo(40) });
  });

  it.each([1, 2])("leave one that pans on without a jump when finger %i is lifted, and is no click", (first) => {
    const t = setup();
    const [a, b] = [finger(100, 100), finger(200, 100)];
    t.pointers.down(1, a);
    t.pointers.down(2, b);
    const [left, stays] = first === 1 ? [a, b] : [b, a];
    t.pointers.up(first, left);
    t.pointers.lost(first); // the browser reports the end of the capture afterwards
    expect(t.camera).toEqual({ zoom: 1, x: 0, y: 0 });
    t.pointers.move(3 - first, finger(stays.clientX + 5, stays.clientY));
    expect(t.camera).toEqual({ zoom: 1, x: 10, y: 0 });
    t.pointers.up(3 - first, finger(stays.clientX + 5, stays.clientY));
    expect(t.machine.busy).toBe(false);
    expect(t.engine.selectAt).not.toHaveBeenCalled();
    expect(t.engine.clearSelection).not.toHaveBeenCalled();
  });

  it("put down the node that one of them was dragging", () => {
    const t = setup();
    t.engine.pick.mockReturnValue(7);
    t.pointers.down(1, finger(100, 100));
    t.pointers.move(1, finger(150, 100));
    expect(t.engine.dragTo).toHaveBeenCalledTimes(1);
    t.pointers.down(2, finger(250, 100));
    expect(t.engine.endDrag).toHaveBeenCalledTimes(1);
    expect(t.hooks.dragEnd).toHaveBeenCalledWith(7, 300, 200);
    t.pointers.move(1, finger(100, 100));
    expect(t.engine.dragTo).toHaveBeenCalledTimes(1);
    expect(t.camera.zoom).toBeCloseTo(1.5);
  });

  it("drop the area that one of them was drawing", () => {
    const t = setup({ tool: "rectangle" });
    t.pointers.down(1, finger(100, 100));
    t.pointers.move(1, finger(150, 150));
    t.pointers.down(2, finger(250, 100));
    expect(t.overlay.hide).toHaveBeenCalled();
    t.pointers.up(2, finger(250, 100));
    t.pointers.up(1, finger(150, 150));
    expect(t.engine.selectRect).not.toHaveBeenCalled();
    expect(t.hooks.selectionChanged).not.toHaveBeenCalled();
  });

  it("go on with a third that was waiting, without a jump", () => {
    const t = setup();
    t.pointers.down(1, finger(100, 100));
    t.pointers.down(2, finger(200, 100));
    t.pointers.down(3, finger(300, 300));
    t.pointers.move(3, finger(400, 400));
    t.pointers.up(1, finger(100, 100));
    expect(t.camera).toEqual({ zoom: 1, x: 0, y: 0 });
    t.pointers.move(3, finger(600, 700));
    expect(t.camera.zoom).toBeCloseTo(Math.hypot(400, 600) / Math.hypot(200, 300));
  });

  it("cannot zoom without end when they meet", () => {
    const t = setup();
    t.pointers.down(1, finger(100, 100));
    t.pointers.down(2, finger(200, 100));
    t.pointers.move(2, finger(100, 100));
    expect(t.camera.zoom).toBeCloseTo(0.1);
    t.pointers.move(2, finger(200, 100));
    expect(t.camera.zoom).toBeCloseTo(1);
  });

  it("start anew after something else stopped them, and are forgotten when the window is left", () => {
    const t = setup();
    t.pointers.down(1, finger(100, 100));
    t.pointers.down(2, finger(200, 100));
    t.machine.cancel(); // the view does this for a new selection tool
    t.pointers.move(2, finger(300, 100));
    expect(t.camera.zoom).toBe(1);
    t.pointers.clear();
    t.pointers.move(2, finger(400, 100));
    expect(t.camera.zoom).toBe(1);
    expect(t.machine.busy).toBe(false);
  });
});

describe("one pointer", () => {
  it("a tap may tremble, does not shift the graph, and is a click", () => {
    const t = setup();
    t.pointers.down(1, finger(100, 100));
    for (let i = 0; i < 20; i++) t.pointers.move(1, finger(100 + (i % 2) * (TOUCH_SLOP - 1), 100));
    t.pointers.up(1, finger(100, 100));
    expect(t.engine.panBy).not.toHaveBeenCalled();
    expect(t.engine.selectAt).toHaveBeenCalledTimes(1);
  });

  it("a finger that goes further pans", () => {
    const t = setup();
    t.pointers.down(1, finger(100, 100));
    t.pointers.move(1, finger(100 + TOUCH_SLOP, 100));
    t.pointers.up(1, finger(100, 100)); // back where it began is no click either
    expect(t.engine.panBy).toHaveBeenCalledTimes(1);
    expect(t.engine.selectAt).not.toHaveBeenCalled();
  });

  it("a finger does not disturb a mouse that is down, nor the other way round", () => {
    const t = setup();
    expect(t.pointers.down(1, mouse(100, 100))).toBe(true);
    expect(t.pointers.down(2, finger(200, 100))).toBe(false);
    t.pointers.move(2, finger(300, 100));
    t.pointers.up(2, finger(300, 100));
    expect(t.machine.busy).toBe(true);
    expect(t.engine.panBy).not.toHaveBeenCalled();
    t.pointers.up(1, mouse(100, 100));
    expect(t.engine.selectAt).toHaveBeenCalledTimes(1); // still a click
    t.pointers.down(3, finger(100, 100));
    expect(t.pointers.down(1, mouse(200, 100))).toBe(false);
    expect(t.engine.zoomAt).not.toHaveBeenCalled();
  });
});

describe("the wheel", () => {
  const factor = (deltaY: number, more: Partial<WheelEvent> = {}): number => {
    const zoom = vi.fn();
    wheelHandler(() => ({ zoom_at: zoom }) as never, () => ({ x: 0, y: 0 }), () => {})({ deltaY, deltaMode: 0, preventDefault() {}, ...more } as WheelEvent);
    return zoom.mock.calls[0]?.[0] as number;
  };

  it("zooms as far as two fingers on a touchpad move apart", () => {
    // Browsers send this as a wheel with Ctrl, 100 for a factor of e.
    expect(factor(-10, { ctrlKey: true })).toBeCloseTo(Math.exp(0.1));
    expect(factor(-100)).toBeCloseTo(Math.exp(0.15));
    // A real wheel with Ctrl goes in far larger steps.
    expect(factor(-120, { ctrlKey: true })).toBeLessThan(1.3);
    expect(factor(3, { ctrlKey: true, deltaMode: 1 })).toBeGreaterThan(0.77);
  });
});
