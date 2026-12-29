import { describe, expect, it, vi } from "vitest";
import type { MountConfig } from "../src/mount.js";
import { mountSociogram } from "../src/mount.js";
import { fakeView, flush, graph, setup } from "./mount-fakes.js";

async function mounted(config: MountConfig, prepare?: (f: ReturnType<typeof fakeView>) => void) {
  const { deps, container, pending, create } = setup();
  const m = mountSociogram(container, config, deps);
  const f = fakeView();
  prepare?.(f);
  pending.resolve(f.asView);
  await flush();
  return { m, f, create };
}

describe("dimensions and space as props", () => {
  it("begins in space without an animation: the look, then the change, then the data", async () => {
    const order: string[] = [];
    const { f } = await mounted({ initial: { data: graph(), dimensions: 3, space: { depthFade: 0.2 } } }, ({ view }) => {
      view.setSpaceOptions.mockImplementation(() => void order.push("space"));
      view.setDimensions.mockImplementation(() => void order.push("dimensions"));
      view.setData.mockImplementation(() => void order.push("data"));
    });
    expect(order).toEqual(["space", "dimensions", "data"]);
    expect(f.view.setDimensions.mock.calls).toEqual([[3, { duration: 0 }]]);
  });

  it("animates a change later, also the first one, and applies each value once", async () => {
    const space = { shading: "flat" } as const;
    const { m, f } = await mounted({});
    expect(f.view.setDimensions).not.toHaveBeenCalled();
    m.update({ dimensions: 3, space });
    m.update({ dimensions: 3, space });
    m.update({ dimensions: undefined, space: undefined });
    m.update({ dimensions: 2 });
    expect(f.view.setDimensions.mock.calls).toEqual([[3, undefined], [2, undefined]]);
    expect(f.view.setSpaceOptions.mock.calls).toEqual([[space]]);
  });

  it("takes the latest value from before the view is ready as the beginning", async () => {
    const { deps, container, pending } = setup();
    const m = mountSociogram(container, { initial: { dimensions: 2 } }, deps);
    m.update({ dimensions: 3 });
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    expect(f.view.setDimensions.mock.calls).toEqual([[3, { duration: 0 }]]);
  });

  it("keeps what it was given when other props change before the view is ready", async () => {
    const { deps, container, pending } = setup();
    const space = { depthFade: 0.2 };
    const m = mountSociogram(container, { initial: { dimensions: 3, space } }, deps);
    m.update({ data: graph(), dimensions: undefined, space: undefined });
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    expect(f.view.setDimensions.mock.calls).toEqual([[3, { duration: 0 }]]);
    expect(f.view.setSpaceOptions.mock.calls).toEqual([[space]]);
  });

  it("reports a bad value once and goes on with the rest", async () => {
    const onError = vi.fn();
    const bad = () => {
      throw new RangeError("bad");
    };
    const { m, f } = await mounted({ initial: { data: graph(), dimensions: 3, space: {} }, callbacks: () => ({ onError }) }, ({ view }) => {
      view.setSpaceOptions.mockImplementation(bad);
      view.setDimensions.mockImplementation(bad);
    });
    m.update({});
    expect(onError.mock.calls.map((c) => c[1])).toEqual(["data", "data"]);
    expect(f.view.setData).toHaveBeenCalledTimes(1);
  });

  it("stops when the host destroys the mount in the middle", async () => {
    for (const name of ["setSpaceOptions", "setDimensions"] as const) {
      const { m, f } = await mounted({});
      f.view[name].mockImplementation(() => m.destroy());
      m.update({ data: graph(), dimensions: 3, space: {} });
      expect(f.view.setData).not.toHaveBeenCalled();
      expect(f.view.setDimensions).toHaveBeenCalledTimes(name === "setDimensions" ? 1 : 0);
    }
  });
});
