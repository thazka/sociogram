import { afterEach, describe, expect, it, vi } from "vitest";
import { adaptEngine } from "../src/pointer-engine.js";
import { SpaceMethods } from "../src/space-methods.js";
import type { SpaceOptions } from "../src/space-methods.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

const RAD = Math.PI / 180;

// A view on a fake engine: no browser, no GPU. The ratio is 2 (a 2x display).
function setup({ onGpu = true, inSpace = true, calm = false } = {}) {
  vi.stubGlobal("matchMedia", () => ({ matches: calm }));
  let look = [1, Math.fround(0.7), Math.fround(45 * RAD)];
  const calls: string[] = [];
  const engine = {
    on_gpu: () => onGpu,
    dimensions: vi.fn(() => (inSpace ? 3 : 2)),
    set_dimensions: vi.fn(() => calls.push("dimensions")),
    camera: vi.fn(() => (inSpace ? [1, 2, 4, 3, 30 * RAD, -60 * RAD] : [1, 2, 4])),
    set_orbit: vi.fn(),
    start_view: vi.fn(),
    space_look: () => look,
    set_space_look: vi.fn((spheres: boolean, fade: number, fov: number) => {
      look = [spheres ? 1 : 0, Math.fround(fade), Math.fround(fov)];
    }),
    world_to_screen: vi.fn((): number[] => []),
    screen_to_world: vi.fn(() => [1, 2, 3]),
  };
  class Probe extends SpaceMethods {
    protected cancelGesture(): void {
      calls.push("cancel");
    }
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
  return { engine, calls, view: new Probe() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("dimensions", () => {
  it("change with an animation, after a drag in progress was ended", () => {
    const { view, engine, calls } = setup();
    view.setDimensions(2);
    expect(engine.set_dimensions).toHaveBeenCalledWith(2, 800);
    expect(calls).toEqual(["cancel", "dimensions"]);
    view.setDimensions(3, { duration: 0 });
    expect(engine.set_dimensions).toHaveBeenLastCalledWith(3, 0);
    expect(view.dimensions).toBe(3);
  });

  it("change at once for users who want less motion, unless the page says how long", () => {
    const { view, engine } = setup({ calm: true });
    view.setDimensions(3);
    expect(engine.set_dimensions).toHaveBeenLastCalledWith(3, 0);
    view.setDimensions(2, { duration: 100 });
    expect(engine.set_dimensions).toHaveBeenLastCalledWith(2, 100);
  });

  it("stay 2 without WebGPU, which the console says", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { view, engine } = setup({ onGpu: false, inSpace: false });
    view.setDimensions(3);
    expect(engine.set_dimensions).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(view.dimensions).toBe(2);
    view.setDimensions(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("refuse anything else", () => {
    const { view, engine } = setup();
    for (const bad of [1, 4, "3", Number.NaN]) expect(() => view.setDimensions(bad as 2), String(bad)).toThrow(RangeError);
    expect(() => view.setDimensions(3, { duration: -1 })).toThrow(RangeError);
    expect(engine.set_dimensions).not.toHaveBeenCalled();
  });
});

describe("the camera in space", () => {
  it("speaks degrees", () => {
    const { view, engine } = setup();
    expect(view.getOrbit()?.yaw).toBeCloseTo(30);
    expect(view.getOrbit()?.pitch).toBeCloseTo(-60);
    view.setOrbit({ yaw: 90 }, { duration: 0 });
    const [yaw, pitch, ms] = engine.set_orbit.mock.calls[0] as unknown as number[];
    expect(yaw).toBeCloseTo(Math.PI / 2);
    expect(pitch).toBeCloseTo(-Math.PI / 3); // left out: stays
    expect(ms).toBe(0);
    for (const bad of [{ pitch: 91 }, { yaw: Number.NaN }, { pitch: Infinity }]) {
      expect(() => view.setOrbit(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(engine.set_orbit).toHaveBeenCalledTimes(1);
  });

  it("gives the short way round, however often it was turned", () => {
    const { view, engine } = setup();
    engine.camera.mockReturnValue([1, 2, 4, 3, -330 * RAD, 0]);
    expect(view.getOrbit()?.yaw).toBeCloseTo(30);
    expect(view.change()?.yaw).toBeCloseTo(30);
    engine.camera.mockReturnValue([1, 2, 4, 3, 190 * RAD, 0]);
    expect(view.getOrbit()?.yaw).toBeCloseTo(-170);
  });

  it("reports all of it when it moved, and only then", () => {
    const { view, engine } = setup();
    const change = view.change();
    expect(change).toMatchObject({ x: 1, y: 2, zoom: 2, z: 3 });
    expect(change?.yaw).toBeCloseTo(30);
    expect(view.change()).toBeUndefined();
    engine.camera.mockReturnValue([1, 2, 4, 3, 31 * RAD, -60 * RAD]);
    expect(view.change()?.yaw).toBeCloseTo(31);
  });

  it("has no angles in the plane", () => {
    const { view } = setup({ inSpace: false });
    expect(view.getOrbit()).toBeUndefined();
    expect(view.change()).toEqual({ x: 1, y: 2, zoom: 2 });
  });

  it("converts points with a third coordinate; one behind it is nowhere", () => {
    const { view, engine } = setup();
    expect(view.screenToWorld(5, 6)).toEqual({ x: 1, y: 2, z: 3 });
    expect(view.worldToScreen(1, 2, 3)).toEqual({ x: Number.NaN, y: Number.NaN });
    expect(engine.world_to_screen).toHaveBeenCalledWith(1, 2, 3);
  });

  it("goes back to the start", () => {
    const { view, engine } = setup();
    view.resetView({ duration: 10, padding: 0.2 });
    expect(engine.start_view).toHaveBeenCalledWith(10, 0.2);
  });
});

describe("the look of space", () => {
  it("changes only what is given and reads back as it was set", () => {
    const { view } = setup();
    expect(view.getSpaceOptions()).toEqual({ shading: "sphere", depthFade: 0.7, fieldOfView: 45 });
    view.setSpaceOptions({ fieldOfView: 60 });
    view.setSpaceOptions({ shading: "flat", depthFade: 0.25 });
    expect(view.getSpaceOptions()).toEqual({ shading: "flat", depthFade: 0.25, fieldOfView: 60 });
  });

  it("refuses bad values and unknown names, changing nothing", () => {
    const { view, engine } = setup();
    const bad: unknown[] = [null, { shading: "round" }, { depthFade: 1.1 }, { depthFade: Number.NaN }, { fieldOfView: 5 }, { fieldOfView: 121 }, { fov: 45 }];
    for (const patch of bad) {
      expect(() => view.setSpaceOptions(patch as SpaceOptions), JSON.stringify(patch)).toThrow(RangeError);
    }
    expect(engine.set_space_look).not.toHaveBeenCalled();
  });
});

describe("letting go of a turn", () => {
  it("does not turn on for users who want less motion", () => {
    for (const calm of [false, true]) {
      setup({ calm });
      const spin = vi.fn();
      adaptEngine({ spin } as unknown as Sociogram).spin(1, 2);
      expect(spin).toHaveBeenCalledTimes(calm ? 0 : 1);
    }
  });
});
