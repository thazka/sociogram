import { describe, expect, it, vi } from "vitest";
import { EventHub } from "../src/event-hub.js";
import { DEFAULT_LINK_HOVER, linkHoverToArray, mergeLinkHover, splitLinkOptions } from "../src/link-options.js";
import { GRID_MIN_GAIN, LINK_HOVER_DELAY_MS, LINK_REPICK_MS, LinkMethods, SLOW_SEARCH_MS } from "../src/link-methods.js";
import type { LinkEventName } from "../src/link-methods.js";
import type { SociogramEvents } from "../src/types.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

function setup(links = 10) {
  const engine = {
    edge_count: () => links,
    pick: vi.fn(() => -1),
    pick_link: vi.fn(() => -1),
    set_link_index: vi.fn(),
    is_settled: vi.fn(() => true),
    link_ends: vi.fn((i: number) => [i, i + 1]),
    set_hovered_link: vi.fn(),
    set_focused_link: vi.fn(),
    focused_link: vi.fn(() => -1),
    set_link_emphasis: vi.fn(),
    set_link_look: vi.fn(),
    link_look: vi.fn(() => Float32Array.from([0, 0, 0.8, 0.5, 1, 1, 1, 0, 8, 4, 0])),
  };
  const canvas = { style: { cursor: "" } };
  const events: Array<[string, unknown]> = [];
  class Probe extends LinkMethods {
    protected cancelGesture(): void {}
    get destroyed(): boolean {
      return false;
    }
    protected cameraEngine(): Sociogram {
      return engine as unknown as Sociogram;
    }
    protected cameraRatio(): number {
      return 1;
    }
    protected labelCanvas(): HTMLCanvasElement {
      return canvas as unknown as HTMLCanvasElement;
    }
    protected styleEngine(): Sociogram {
      return engine as unknown as Sociogram;
    }
    protected notify(): void {}
    setSelection(): void {}
    clearSelection(): void {}
    protected imageFailed(): void {}
    protected emitLink<K extends LinkEventName>(name: K, ...args: Parameters<SociogramEvents[K]>): void {
      events.push([name, args[0]]);
    }
    // The protected methods the view calls, made reachable for the tests.
    move(x: number, y: number, now: number) {
      this.linkPointerMoved({ x, y }, now);
    }
    leave() {
      this.linkPointerLeft();
    }
    update(now: number, opts: { snapshot?: boolean; node?: number; busy?: boolean; clock?: () => number } = {}) {
      this.updateLinkHover(engine as unknown as Sociogram, now, opts.snapshot ?? false, opts.node ?? -1, opts.busy ?? false, opts.clock);
    }
    click(i: number) {
      this.linkClicked(i, 11, 22);
    }
    context(e: { clientX: number; clientY: number }, x: number, y: number) {
      return this.linkContext(e as MouseEvent, { x, y });
    }
    replaced() {
      this.linkDataReplaced();
    }
  }
  return { view: new Probe(), engine, canvas, events };
}

describe("finding the link under a resting pointer", () => {
  it("waits for the pointer to rest, then looks once", () => {
    const { view, engine, events } = setup();
    engine.pick_link.mockReturnValue(4);
    view.move(30, 40, 1000);
    view.update(1000 + LINK_HOVER_DELAY_MS - 1);
    expect(engine.pick_link).not.toHaveBeenCalled();
    view.update(1000 + LINK_HOVER_DELAY_MS);
    expect(engine.pick_link).toHaveBeenCalledWith(30, 40);
    expect(engine.set_hovered_link).toHaveBeenCalledWith(4);
    expect(events).toEqual([["linkHover", 4]]);
    view.update(2000);
    view.update(3000);
    expect(engine.pick_link).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
  });

  it("starts the wait again with every move", () => {
    const { view, engine } = setup();
    view.move(1, 1, 1000);
    view.update(1040);
    view.move(2, 2, 1045);
    view.update(1090);
    expect(engine.pick_link).not.toHaveBeenCalled();
    view.update(1095);
    expect(engine.pick_link).toHaveBeenCalledWith(2, 2);
  });

  it("reports nothing twice and says null when the link is left", () => {
    const { view, engine, events } = setup();
    engine.pick_link.mockReturnValueOnce(4).mockReturnValueOnce(4).mockReturnValueOnce(-1);
    for (const [i, t] of [1000, 1100, 1200].entries()) {
      view.move(i, i, t);
      view.update(t + LINK_HOVER_DELAY_MS);
    }
    expect(events).toEqual([["linkHover", 4], ["linkHover", null]]);
    expect(engine.set_hovered_link.mock.calls.map((c) => c[0])).toEqual([4, -1]);
  });

  it("looks again when positions arrive, but not more often than a few times a second", () => {
    const { view, engine } = setup();
    view.move(5, 5, 1000);
    view.update(1100);
    expect(engine.pick_link).toHaveBeenCalledTimes(1);
    view.update(1110, { snapshot: true });
    expect(engine.pick_link).toHaveBeenCalledTimes(1);
    view.update(1100 + LINK_REPICK_MS, { snapshot: true });
    expect(engine.pick_link).toHaveBeenCalledTimes(2);
  });

  it("never looks while a node is hovered, and clears what was hovered", () => {
    const { view, engine, events } = setup();
    engine.pick_link.mockReturnValue(4);
    view.move(5, 5, 1000);
    view.update(1100);
    view.update(1200, { node: 3, snapshot: true });
    expect(engine.pick_link).toHaveBeenCalledTimes(1);
    expect(events).toEqual([["linkHover", 4], ["linkHover", null]]);
  });

  it("does nothing during a drag, without a pointer, or when switched off", () => {
    const { view, engine } = setup();
    view.update(5000);
    view.move(5, 5, 1000);
    view.update(1100, { busy: true });
    expect(engine.pick_link).not.toHaveBeenCalled();
    view.setLinkOptions({ hover: false });
    view.move(6, 6, 2000);
    view.update(2100);
    expect(engine.pick_link).not.toHaveBeenCalled();
  });

  it("clears the hover when the pointer leaves or the data is replaced", () => {
    const { view, engine, events } = setup();
    engine.pick_link.mockReturnValue(4);
    view.move(5, 5, 1000);
    view.update(1100);
    view.leave();
    expect(events.at(-1)).toEqual(["linkHover", null]);
    engine.pick_link.mockReturnValue(2);
    view.move(5, 5, 2000);
    view.update(2100);
    view.replaced();
    expect(events.at(-1)).toEqual(["linkHover", null]);
    expect(events).toHaveLength(4);
    // The pointer is still there: the new graph is searched as soon as the
    // minimum time since the last search has passed, without waiting for a move.
    view.update(2101);
    expect(engine.pick_link).toHaveBeenCalledTimes(2);
    view.update(2100 + LINK_REPICK_MS);
    expect(engine.pick_link).toHaveBeenCalledTimes(3);
  });

  describe("grids over the links", () => {
    /** A view whose searches take the given times, in order, and the pointer rests for each. */
    function searches(durations: number[], settled = true) {
      const t = setup();
      t.engine.is_settled.mockReturnValue(settled);
      let now = 0;
      let step = 0;
      const run = (): void => {
        const ms = durations[step++] ?? durations.at(-1) ?? 0;
        t.view.move(step, step, (step + 1) * 1000);
        // The clock reads once before the search and once after: it moves by `ms` between them.
        let reads = 0;
        t.view.update((step + 1) * 1000 + 100, { clock: () => (reads++ === 0 ? now : (now += ms)) });
      };
      return { ...t, run };
    }

    it("are tried after a slow search, once", () => {
      const { run, engine } = searches([SLOW_SEARCH_MS + 8, 400, 2, 2]);
      run();
      expect(engine.set_link_index).not.toHaveBeenCalled(); // the scan itself is what was slow
      run(); // builds the grids: slow, and not judged
      expect(engine.set_link_index.mock.calls).toEqual([[true]]);
      run(); // the first fair one with grids: fast
      run();
      expect(engine.set_link_index).toHaveBeenCalledTimes(1);
    });

    it("are never asked for while searches are quick", () => {
      const { run, engine } = searches([2, 3, 11]);
      for (let i = 0; i < 6; i++) run();
      expect(engine.set_link_index).not.toHaveBeenCalled();
    });

    it("are given up when they are not clearly faster, and stay off for this data", () => {
      const slow = SLOW_SEARCH_MS * 10;
      const { run, engine, view } = searches([slow, 900, slow * GRID_MIN_GAIN + 5, slow, slow]);
      run();
      run();
      run(); // as slow as scanning
      expect(engine.set_link_index.mock.calls).toEqual([[true], [false]]);
      run();
      run();
      expect(engine.set_link_index).toHaveBeenCalledTimes(2);
      view.replaced(); // new data gets a fresh chance
      run();
      expect(engine.set_link_index).toHaveBeenCalledTimes(2);
    });

    it("are switched off while the layout moves the nodes and back on when it rests", () => {
      const t = searches([SLOW_SEARCH_MS + 8, 400, 2, 2, 2, 2]);
      t.run();
      t.run();
      expect(t.engine.set_link_index.mock.calls).toEqual([[true]]);
      t.engine.is_settled.mockReturnValue(false);
      t.run();
      expect(t.engine.set_link_index.mock.calls).toEqual([[true], [false]]);
      t.engine.is_settled.mockReturnValue(true);
      t.run();
      expect(t.engine.set_link_index.mock.calls).toEqual([[true], [false], [true]]);
    });
  });

  it("changes the cursor over a link only when asked to, and puts it back", () => {
    const { view, engine, canvas } = setup();
    engine.pick_link.mockReturnValue(1);
    view.move(5, 5, 1000);
    view.update(1100);
    expect(canvas.style.cursor).toBe("");
    view.setLinkOptions({ hoverCursor: "crosshair" });
    engine.pick_link.mockReturnValue(2);
    view.move(6, 6, 2000);
    view.update(2100);
    expect(canvas.style.cursor).toBe("crosshair");
    engine.pick_link.mockReturnValue(-1);
    view.move(7, 7, 3000);
    view.update(3100);
    expect(canvas.style.cursor).toBe("");
    // A cursor the view set for a node is not touched.
    canvas.style.cursor = "pointer";
    view.leave();
    expect(canvas.style.cursor).toBe("pointer");
  });
});

describe("clicks and focus", () => {
  it("reports a click with the nodes the link joins and the pointer position", () => {
    const { view, events } = setup();
    view.click(3);
    expect(events).toEqual([["linkClick", { index: 3, source: 3, target: 4, clientX: 11, clientY: 22 }]]);
  });

  it("reports a right click on a link, not on a node", () => {
    const { view, engine, events } = setup();
    expect(view.context({ clientX: 1, clientY: 2 }, 5, 6)).toBe(false);
    engine.pick_link.mockReturnValue(7);
    expect(view.context({ clientX: 1, clientY: 2 }, 5, 6)).toBe(true);
    expect(events).toEqual([["linkContextMenu", { index: 7, source: 7, target: 8, clientX: 1, clientY: 2 }]]);
    engine.pick.mockReturnValue(2);
    expect(view.context({ clientX: 1, clientY: 2 }, 5, 6)).toBe(false);
    expect(events).toHaveLength(1);
  });

  it("focuses a link and checks the index first", () => {
    const { view, engine } = setup(10);
    view.setFocusedLink(9);
    expect(engine.set_focused_link).toHaveBeenLastCalledWith(9);
    view.setFocusedLink(null);
    expect(engine.set_focused_link).toHaveBeenLastCalledWith(-1);
    for (const bad of [-1, 10, 1.5, Number.NaN, Infinity]) {
      expect(() => view.setFocusedLink(bad), String(bad)).toThrow(RangeError);
    }
    expect(engine.set_focused_link).toHaveBeenCalledTimes(2);
    expect(view.getFocusedLink()).toBeNull();
    engine.focused_link.mockReturnValue(4);
    expect(view.getFocusedLink()).toBe(4);
  });
});

describe("link options about hovering", () => {
  it("are split from the look and have the documented defaults", () => {
    expect(DEFAULT_LINK_HOVER).toEqual({ hover: true, hoverColor: null, hoverWidthIncrease: 5, focusWidthIncrease: 5, hoverCursor: "auto" });
    const { look, hover } = splitLinkOptions({ curved: true, hover: false, hoverColor: "#f00", opacity: 0.5 });
    expect(look).toEqual({ curved: true, opacity: 0.5 });
    expect(hover).toEqual({ hover: false, hoverColor: "#f00" });
  });

  it("go to the engine as numbers", () => {
    expect(Array.from(linkHoverToArray(DEFAULT_LINK_HOVER)).map((v) => (Number.isNaN(v) ? "none" : v))).toEqual(["none", "none", "none", "none", 5, 5]);
    const red = mergeLinkHover(DEFAULT_LINK_HOVER, { hoverColor: "#ff0000", hoverWidthIncrease: 8 });
    expect(Array.from(linkHoverToArray(red))).toEqual([1, 0, 0, 1, 8, 5]);
  });

  it("are read back with the look", () => {
    const { view, engine } = setup();
    view.setLinkOptions({ hoverColor: "#00ff00", curved: true });
    const options = view.getLinkOptions();
    expect(options.hoverColor).toBe("#00ff00");
    expect(options.hover).toBe(true);
    expect(options.curveWeight).toBeCloseTo(0.8);
    expect(engine.set_link_emphasis).toHaveBeenLastCalledWith(Float32Array.from([0, 1, 0, 1, 5, 5]));
    expect(engine.set_link_look).toHaveBeenCalledTimes(1);
  });

  it("change nothing at all when any part is bad", () => {
    const { view, engine } = setup();
    const bad: unknown[] = [
      { hover: "yes" },
      { hoverColor: "nope(1)" },
      { hoverColor: 5 },
      { hoverWidthIncrease: -1 },
      { hoverWidthIncrease: 101 },
      { focusWidthIncrease: Number.NaN },
      { hoverCursor: 5 },
      { hoverCursor: "x".repeat(65) },
      { hover: false, opacity: 2 }, // a good hover part with a bad look
      { hoverColor: "#f00", nope: 1 },
      null,
    ];
    for (const options of bad) expect(() => view.setLinkOptions(options as never), JSON.stringify(options)).toThrow(RangeError);
    expect(engine.set_link_look).not.toHaveBeenCalled();
    expect(engine.set_link_emphasis).not.toHaveBeenCalled();
    expect(view.getLinkOptions().hover).toBe(true);
  });
});

describe("EventHub", () => {
  type Events = { a: (n: number) => void; b: () => void };

  it("calls listeners, reports whether anyone listens and removes them", () => {
    const hub = new EventHub<Events>();
    const seen: number[] = [];
    expect(hub.has("a")).toBe(false);
    const off = hub.on("a", (n) => seen.push(n));
    expect(hub.has("a")).toBe(true);
    hub.emit("a", 1);
    off();
    hub.emit("a", 2);
    expect(seen).toEqual([1]);
    expect(hub.has("a")).toBe(false);
  });

  it("goes on after a listener that throws, and lets one remove itself", () => {
    const hub = new EventHub<Events>();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: string[] = [];
    hub.on("b", () => {
      throw new Error("boom");
    });
    const off = hub.on("b", () => {
      seen.push("second");
      off();
    });
    hub.on("b", () => seen.push("third"));
    hub.emit("b");
    hub.emit("b");
    expect(seen).toEqual(["second", "third", "third"]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it("forgets everything on clear", () => {
    const hub = new EventHub<Events>();
    const fn = vi.fn();
    hub.on("b", fn);
    hub.clear();
    hub.emit("b");
    expect(fn).not.toHaveBeenCalled();
    expect(hub.has("b")).toBe(false);
  });
});
