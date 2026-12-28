import { describe, expect, it, vi } from "vitest";
import { linkClickCode } from "../src/link-click.js";
import { LinkMethods } from "../src/link-methods.js";
import type { Sociogram } from "../src/wasm/sociogram_web.js";

function setup(links = 4) {
  const engine = {
    edge_count: () => links,
    set_link_highlight: vi.fn(),
    clear_link_highlight: vi.fn(),
    set_link_click_selection: vi.fn(),
  };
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
      return {} as HTMLCanvasElement;
    }
    protected styleEngine(): Sociogram {
      return engine as unknown as Sociogram;
    }
    protected notify(): void {}
    setSelection(): void {}
    clearSelection(): void {}
    protected imageFailed(): void {}
    protected emitLink(): void {}
  }
  return { view: new Probe(), engine };
}

describe("highlighting links", () => {
  it("sends the listed links, an empty list included", () => {
    const { view, engine } = setup();
    view.setHighlightedLinks([2, 0]);
    expect(engine.set_link_highlight).toHaveBeenLastCalledWith(Uint32Array.from([2, 0]));
    view.setHighlightedLinks([]);
    expect(engine.set_link_highlight).toHaveBeenLastCalledWith(new Uint32Array(0));
    view.setHighlightedLinks(null);
    expect(engine.clear_link_highlight).toHaveBeenCalledTimes(1);
  });

  it("refuses values that a typed array would silently change", () => {
    const { view, engine } = setup();
    for (const bad of [4, -1, 1.5, Number.NaN]) {
      expect(() => view.setHighlightedLinks([0, bad])).toThrow(/not a valid link index/);
    }
    expect(engine.set_link_highlight).not.toHaveBeenCalled();
  });
});

describe("selectLinkOnClick", () => {
  it("maps each value to its engine code and refuses others", () => {
    const { view, engine } = setup();
    view.setSelectLinkOnClick("single");
    expect(engine.set_link_click_selection).toHaveBeenLastCalledWith(1);
    expect([linkClickCode(true), linkClickCode("single"), linkClickCode(false)]).toEqual([0, 1, 2]);
    expect(() => view.setSelectLinkOnClick("both" as "single")).toThrow(RangeError);
    expect(engine.set_link_click_selection).toHaveBeenCalledTimes(1);
  });
});
