import { describe, expect, it, vi } from "vitest";
import { CameraMethods } from "../src/camera.js";
import { MAX_SCREENSHOT_SIDE, screenshotScale } from "../src/screenshot.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

// A camera on a fake engine: no browser, no GPU. The ratio is 2 (a 2x display),
// so CSS pixels and buffer pixels differ and a missing conversion shows.
function setup(nodeCount = 5, cam: number[] = [10, 20, 4]) {
  const engine = {
    node_count: () => nodeCount,
    fit_view: vi.fn(),
    fit_view_nodes: vi.fn(),
    fit_view_points: vi.fn(),
    zoom_to_node: vi.fn(),
    set_zoom: vi.fn(),
    camera: vi.fn(() => cam),
    world_to_screen: vi.fn((x: number, y: number) => [x * 4 + 100, y * 4 + 50]),
    screen_to_world: vi.fn((x: number, y: number) => [x / 4, y / 4]),
  };
  class Probe extends CameraMethods {
    protected cameraEngine(): Sociogram {
      return engine as unknown as Sociogram;
    }
    protected cameraRatio(): number {
      return 2;
    }
    change() {
      return this.nextCameraChange();
    }
  }
  return { engine, camera: new Probe() };
}

describe("fitting", () => {
  it("animates for 250 ms and leaves 10% by default", () => {
    const { engine, camera } = setup();
    camera.fitView();
    expect(engine.fit_view).toHaveBeenCalledWith(250, 0.1);
    camera.fitView({ duration: 0, padding: 0 });
    expect(engine.fit_view).toHaveBeenLastCalledWith(0, 0);
  });

  it("rejects a bad duration or padding before the engine is touched", () => {
    const { engine, camera } = setup();
    for (const options of [
      { duration: -1 },
      { duration: Number.NaN },
      { duration: Infinity },
      { duration: 60_001 },
      { padding: -0.01 },
      { padding: 0.5 },
      { padding: Number.NaN },
    ]) {
      expect(() => camera.fitView(options), JSON.stringify(options)).toThrow(RangeError);
    }
    expect(engine.fit_view).not.toHaveBeenCalled();
  });

  it("fits nodes: validates the list, then passes it on", () => {
    const { engine, camera } = setup(5);
    camera.fitViewToNodes([1, 3], { duration: 100 });
    expect(Array.from(engine.fit_view_nodes.mock.calls[0]?.[0] as Uint32Array)).toEqual([1, 3]);
    expect(engine.fit_view_nodes.mock.calls[0]?.slice(1)).toEqual([100, 0.1]);
    for (const bad of [[], [5], [-1], [1.5], [Number.NaN]]) {
      expect(() => camera.fitViewToNodes(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(engine.fit_view_nodes).toHaveBeenCalledTimes(1);
  });

  it("fits points: needs finite pairs", () => {
    const { engine, camera } = setup();
    camera.fitViewToPoints([0, 0, 10, 5], { duration: 0 });
    expect(Array.from(engine.fit_view_points.mock.calls[0]?.[0] as Float32Array)).toEqual([0, 0, 10, 5]);
    for (const bad of [[], [1], [1, 2, 3], [0, Number.NaN], [Infinity, 0]]) {
      expect(() => camera.fitViewToPoints(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(engine.fit_view_points).toHaveBeenCalledTimes(1);
  });
});

describe("zoom", () => {
  it("converts CSS pixels to buffer pixels on the way in and out", () => {
    const { engine, camera } = setup();
    camera.setZoom(3, { duration: 0 });
    expect(engine.set_zoom).toHaveBeenCalledWith(6, 0);
    expect(camera.getZoom()).toBe(2); // buffer zoom 4 on a 2x display
  });

  it("zooms to a node, keeping the zoom unless one is given", () => {
    const { engine, camera } = setup(5);
    camera.zoomToNode(2);
    expect(engine.zoom_to_node).toHaveBeenCalledWith(2, 250, -1);
    camera.zoomToNode(4, { duration: 0, zoom: 5 });
    expect(engine.zoom_to_node).toHaveBeenLastCalledWith(4, 0, 10);
  });

  it("rejects bad zoom values and unknown nodes", () => {
    const { engine, camera } = setup(5);
    for (const zoom of [0, -1, Number.NaN, Infinity]) {
      expect(() => camera.setZoom(zoom), String(zoom)).toThrow(RangeError);
      expect(() => camera.zoomToNode(0, { zoom }), String(zoom)).toThrow(RangeError);
    }
    expect(() => camera.zoomToNode(5)).toThrow(RangeError);
    expect(() => camera.zoomToNode(-1)).toThrow(RangeError);
    expect(() => camera.zoomToNode(0, { duration: -5 })).toThrow(RangeError);
    expect(engine.set_zoom).not.toHaveBeenCalled();
    expect(engine.zoom_to_node).not.toHaveBeenCalled();
  });
});

describe("conversion", () => {
  it("uses CSS pixels relative to the canvas", () => {
    const { camera } = setup();
    expect(camera.worldToScreen(1, 2)).toEqual({ x: 52, y: 29 }); // buffer (104, 58) / 2
    expect(camera.screenToWorld(40, 20)).toEqual({ x: 20, y: 10 }); // buffer (80, 40) / 4
    expect(camera.worldToScreenRadius(3)).toBe(6); // 3 world units at CSS zoom 2
  });

  it("rejects numbers that are not finite", () => {
    const { camera } = setup();
    expect(() => camera.worldToScreen(Number.NaN, 0)).toThrow(RangeError);
    expect(() => camera.screenToWorld(0, Infinity)).toThrow(RangeError);
    expect(() => camera.worldToScreenRadius(Number.NaN)).toThrow(RangeError);
  });
});

describe("camera changes", () => {
  it("reports the start and then only real changes", () => {
    const cam = [10, 20, 4];
    const { camera } = setup(5, cam);
    expect(camera.change()).toEqual({ x: 10, y: 20, zoom: 2 });
    expect(camera.change()).toBeUndefined();
    cam[0] = 11;
    expect(camera.change()).toEqual({ x: 11, y: 20, zoom: 2 });
    cam[2] = 8;
    expect(camera.change()).toEqual({ x: 11, y: 20, zoom: 4 });
    expect(camera.change()).toBeUndefined();
  });

  it("reports nothing without a camera", () => {
    const { camera } = setup(5, []);
    expect(camera.change()).toBeUndefined();
  });
});

describe("screenshot scale", () => {
  it("is 1 by default and passes sensible scales through", () => {
    expect(screenshotScale(undefined, 600, 400)).toBe(1);
    expect(screenshotScale({}, 600, 400)).toBe(1);
    expect(screenshotScale({ scale: 2 }, 600, 400)).toBe(2);
    expect(screenshotScale({ scale: 0.5 }, 600, 400)).toBe(0.5);
  });

  it("rejects scales that are not positive numbers", () => {
    for (const scale of [0, -1, Number.NaN, Infinity]) {
      expect(() => screenshotScale({ scale }, 600, 400), String(scale)).toThrow(RangeError);
    }
  });

  it("rejects pictures that would be too large or empty", () => {
    expect(screenshotScale({ scale: MAX_SCREENSHOT_SIDE / 600 }, 600, 400)).toBeGreaterThan(1);
    expect(() => screenshotScale({ scale: MAX_SCREENSHOT_SIDE / 600 + 0.1 }, 600, 400)).toThrow(RangeError);
    expect(() => screenshotScale({ scale: 0.001 }, 600, 400)).toThrow(RangeError);
  });
});
