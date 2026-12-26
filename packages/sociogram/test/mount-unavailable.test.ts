import { describe, expect, it, vi } from "vitest";
import { CpuLimitError } from "../src/errors.js";
import { mountSociogram } from "../src/mount.js";
import { fakeView, flush, graph, setup } from "./mount-fakes.js";

const tooLarge = new CpuLimitError({ nodes: 9, links: 9 }, { nodes: 5, links: 5 });

async function mounted(first: () => void) {
  const { deps, container, pending } = setup();
  const onUnavailable = vi.fn();
  const onError = vi.fn();
  const data = graph();
  const m = mountSociogram(container, { initial: { data }, callbacks: () => ({ onUnavailable, onError }) }, deps);
  const f = fakeView();
  f.view.setData.mockImplementationOnce(first);
  pending.resolve(f.asView);
  await flush();
  return { m, f, onUnavailable, onError };
}

const refuse = (e: Error) => () => {
  throw e;
};

describe("onUnavailable", () => {
  it("is called when the view cannot be created", async () => {
    const { deps, container, pending } = setup();
    const onUnavailable = vi.fn();
    mountSociogram(container, { callbacks: () => ({ onUnavailable }) }, deps);
    const error = new Error("no device");
    pending.reject(error);
    await flush();
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("is called for a graph over the limit, and again without an error for one that fits", async () => {
    const { m, f, onUnavailable, onError } = await mounted(refuse(tooLarge));
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(tooLarge);
    expect(onError).toHaveBeenCalledExactlyOnceWith(tooLarge, "data");
    m.update({ dragNodes: false });
    expect(onUnavailable).toHaveBeenCalledTimes(1);

    m.update({ data: graph() });
    expect(f.view.setData).toHaveBeenCalledTimes(2);
    expect(onUnavailable).toHaveBeenCalledTimes(2);
    expect(onUnavailable).toHaveBeenLastCalledWith(undefined);
    m.update({ data: graph() });
    expect(onUnavailable).toHaveBeenCalledTimes(2);
  });

  it("is not called for bad data: the graph before it is still there", async () => {
    const { onUnavailable, onError } = await mounted(refuse(new Error("invalid graph")));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it("is not called when all is well", async () => {
    const { onUnavailable } = await mounted(() => {});
    expect(onUnavailable).not.toHaveBeenCalled();
  });
});
