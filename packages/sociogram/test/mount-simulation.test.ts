import { describe, expect, it, vi } from "vitest";
import { mountSociogram } from "../src/mount.js";
import { fakeView, flush, graph, setup } from "./mount-fakes.js";

describe("simulation props", () => {
  it("applies enabled and settings before data, and pause last", async () => {
    const { deps, container, pending } = setup();
    const settings = { linkDistance: 60 };
    const data = graph();
    mountSociogram(container, { initial: { data, simulationEnabled: false, layoutSettings: settings, paused: true } }, deps);
    const f = fakeView();
    const order: string[] = [];
    f.view.setSimulationEnabled.mockImplementation(() => void order.push("enabled"));
    f.view.setData.mockImplementation(() => void order.push("data"));
    f.view.setLayoutSettings.mockImplementation(() => void order.push("settings"));
    f.view.pauseSimulation.mockImplementation(() => void order.push("pause"));
    pending.resolve(f.asView);
    await flush();
    expect(order).toEqual(["enabled", "settings", "data", "pause"]);
  });

  it("does not call resume for an initial paused=false, and resumes when pause is lifted", async () => {
    const { deps, container, pending } = setup();
    const m = mountSociogram(container, { initial: { paused: false } }, deps);
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    expect(f.view.pauseSimulation).not.toHaveBeenCalled();
    expect(f.view.resumeSimulation).not.toHaveBeenCalled();
    m.update({ paused: true });
    m.update({ paused: false });
    expect(f.view.pauseSimulation).toHaveBeenCalledTimes(1);
    expect(f.view.resumeSimulation).toHaveBeenCalledTimes(1);
  });

  it("pauses again after new data, and applies the same settings object once", async () => {
    const { deps, container, pending } = setup();
    const settings = { gravity: 1 };
    const m = mountSociogram(container, { initial: { paused: true, layoutSettings: settings } }, deps);
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    m.update({ data: graph(), layoutSettings: settings });
    expect(f.view.pauseSimulation).toHaveBeenCalledTimes(2);
    expect(f.view.setLayoutSettings).toHaveBeenCalledTimes(1);
  });

  it("pauses again after the settings or the on/off switch change while paused is true", async () => {
    const { deps, container, pending } = setup();
    const m = mountSociogram(container, { initial: { paused: true } }, deps);
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    expect(f.view.pauseSimulation).toHaveBeenCalledTimes(1);
    m.update({ layoutSettings: { gravity: 1 } });
    expect(f.view.pauseSimulation).toHaveBeenCalledTimes(2);
    m.update({ simulationEnabled: true });
    expect(f.view.pauseSimulation).toHaveBeenCalledTimes(3);
    expect(f.view.resumeSimulation).not.toHaveBeenCalled();
  });

  it("adds and removes the tick subscription when the callback appears and disappears", async () => {
    const { deps, container, pending } = setup();
    let tick: (() => void) | undefined;
    const m = mountSociogram(
      container,
      { callbacks: () => (tick === undefined ? {} : { onSimulationTick: tick }) },
      deps,
    );
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    expect(f.listenerCount("simulationTick")).toBe(0);
    tick = () => undefined;
    m.update({});
    m.update({});
    expect(f.listenerCount("simulationTick")).toBe(1);
    tick = undefined;
    m.update({});
    expect(f.listenerCount("simulationTick")).toBe(0);
  });

  it("stops applying props when a host callback destroys the mount in the middle", async () => {
    const { deps, container, pending } = setup();
    const m = mountSociogram(container, {}, deps);
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    f.view.setData.mockImplementation(() => m.destroy());
    m.update({ data: graph(), paused: true });
    expect(f.view.pauseSimulation).not.toHaveBeenCalled();
  });

  it("reports rejected settings as a data error", async () => {
    const { deps, container, pending } = setup();
    const onError = vi.fn();
    mountSociogram(container, { initial: { layoutSettings: { friction: 2 } }, callbacks: () => ({ onError }) }, deps);
    const f = fakeView();
    f.view.setLayoutSettings.mockImplementation(() => {
      throw new RangeError("bad friction");
    });
    pending.resolve(f.asView);
    await flush();
    expect(onError.mock.calls[0]?.[1]).toBe("data");
  });

  it("subscribes to ticks only when the host has a tick callback", async () => {
    const { deps, container, pending } = setup();
    mountSociogram(container, { callbacks: () => ({}) }, deps);
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    expect(f.listenerCount("simulationTick")).toBe(0);
    expect(f.listenerCount("simulationEnd")).toBe(1);
  });

  it("forwards the five events and stops after destroy", async () => {
    const { deps, container, pending } = setup();
    const calls: string[] = [];
    const m = mountSociogram(
      container,
      {
        callbacks: () => ({
          onSimulationStart: () => calls.push("start"),
          onSimulationPause: () => calls.push("pause"),
          onSimulationResume: () => calls.push("resume"),
          onSimulationEnd: () => calls.push("end"),
          onSimulationTick: (e) => calls.push(`tick ${e.energy}`),
        }),
      },
      deps,
    );
    const f = fakeView();
    pending.resolve(f.asView);
    await flush();
    for (const name of ["simulationStart", "simulationPause", "simulationResume", "simulationEnd"]) f.emit(name);
    f.emit("simulationTick", { energy: 0.5 });
    expect(calls).toEqual(["start", "pause", "resume", "end", "tick 0.5"]);
    m.destroy();
    expect(f.listenerCount("simulationTick")).toBe(0);
  });
});
