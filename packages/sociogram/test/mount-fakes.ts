import { vi } from "vitest";
import type { MountDeps } from "../src/mount.js";
import type { GraphData, SociogramView } from "../src/view.js";

// Fakes for the mount helper tests: no browser, no GPU. The helper only needs a
// canvas it can remove and a view with a handful of methods.

type Listener = (...args: never[]) => void;

export function fakeView() {
  const listeners = new Map<string, Set<Listener>>();
  const view = {
    setData: vi.fn<(d: GraphData) => void>(),
    setLinkFade: vi.fn<(m: unknown) => void>(),
    destroy: vi.fn<() => void>(),
    whenIdle: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    setDragNodes: vi.fn<(on: boolean) => void>(),
    setPinnedNodes: vi.fn<(indices: ArrayLike<number>) => void>(),
    setSelectionTool: vi.fn<(tool: string) => void>(),
    pauseSimulation: vi.fn<() => void>(),
    resumeSimulation: vi.fn<() => void>(),
    setLayoutSettings: vi.fn<(s: unknown) => void>(),
    setSimulationEnabled: vi.fn<(on: boolean) => void>(),
    setDimensions: vi.fn<(dimensions: number, options?: object) => void>(),
    setSpaceOptions: vi.fn<(options: object) => void>(),
    on: vi.fn((event: string, fn: Listener) => {
      let set = listeners.get(event);
      if (set === undefined) listeners.set(event, (set = new Set()));
      set.add(fn);
      return () => void set.delete(fn);
    }),
  };
  return {
    view,
    asView: view as unknown as SociogramView,
    emit(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) (fn as (...a: unknown[]) => void)(...args);
    },
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
  };
}

export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function setup() {
  const canvas = { remove: vi.fn() } as unknown as HTMLCanvasElement;
  const pending = deferred<SociogramView>();
  const create = vi.fn<MountDeps["create"]>(() => pending.promise);
  const deps: MountDeps = { create, createCanvas: () => canvas };
  const container = {} as HTMLElement;
  return { canvas, pending, create, deps, container };
}

export const flush = () => new Promise<void>((r) => setTimeout(r, 0));

export const graph = (n = 2): GraphData => ({ nodeCount: n, edges: [0, 1] });
