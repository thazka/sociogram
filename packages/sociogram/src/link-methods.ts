// Hovering, focusing and clicking links, in their own base class so the view
// file stays small. Finding the link under the pointer scans all links, so it
// runs only after the pointer has rested for a moment, and at most a few times
// a second while the picture moves under a resting pointer.

import { toIndices } from "./indices.js";
import { linkClickCode } from "./link-click.js";
import { DEFAULT_LINK_HOVER, linkHoverToArray, mergeLinkHover, splitLinkOptions } from "./link-options.js";
import type { LinkOptions, ResolvedLinkHover, ResolvedLinkOptions } from "./link-options.js";
import type { SelectLinkOnClick } from "./pointer.js";
import { StyleMethods } from "./style-methods.js";
import type { LinkEvent, SociogramEvents } from "./types.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

export type LinkEventName = "linkHover" | "linkClick" | "linkContextMenu";

/** How long the pointer rests before the link under it is looked for. */
export const LINK_HOVER_DELAY_MS = 50;
/** The least time between two searches while things move under a resting pointer. */
export const LINK_REPICK_MS = 80;
/** A search slower than this (milliseconds) makes the engine build grids over the links. */
export const SLOW_SEARCH_MS = 12;
/** Grids that do not make a search at least this much faster than the scan are given up. */
export const GRID_MIN_GAIN = 0.7;

export abstract class LinkMethods extends StyleMethods {
  #hover: ResolvedLinkHover = DEFAULT_LINK_HOVER;
  #hovered = -1;
  #pointer: { x: number; y: number } | undefined;
  #movedAt = 0;
  #pickedAt = Number.NEGATIVE_INFINITY;
  #pending = false;
  #cursorSet = false;
  /** Whether the engine searches with grids now. */
  #indexOn = false;
  /** Scanning every link took this long: grids are worth trying. 0 before it was slow. */
  #scanMs = 0;
  /** Searches done since the grids were switched on. */
  #gridSearches = 0;
  /** The grids were no faster than scanning on this data. */
  #gridGaveUp = false;

  protected abstract emitLink<K extends LinkEventName>(name: K, ...args: Parameters<SociogramEvents[K]>): void;

  /** The look of links and how they react to the pointer; see {@link LinkOptions}. */
  override setLinkOptions(options: LinkOptions): void {
    const { look, hover } = splitLinkOptions(options);
    const next = mergeLinkHover(this.#hover, hover); // may throw: nothing has changed yet
    super.setLinkOptions(look); // may throw: the hover options are not applied then
    this.#hover = next;
    this.cameraEngine().set_link_emphasis(linkHoverToArray(next));
    if (!next.hover) this.#setHovered(this.cameraEngine(), -1);
  }

  /** The nodes linked to a node, in either direction: each once, in node order. */
  getNeighbors(index: number): Uint32Array {
    const engine = this.cameraEngine();
    if (!Number.isInteger(index) || index < 0 || index >= engine.node_count()) {
      throw new RangeError(`node ${String(index)} does not exist (${engine.node_count()} nodes)`);
    }
    return engine.neighbors(index);
  }

  override getLinkOptions(): ResolvedLinkOptions {
    return { ...super.getLinkOptions(), ...this.#hover };
  }

  /** Draw this link wider (see `focusWidthIncrease`); `null` for none. Throws `RangeError` for an unknown link. */
  setFocusedLink(index: number | null): void {
    const engine = this.cameraEngine();
    if (index !== null && (!Number.isInteger(index) || index < 0 || index >= engine.edge_count())) {
      throw new RangeError(`link ${String(index)} does not exist (${engine.edge_count()} links)`);
    }
    engine.set_focused_link(index ?? -1);
  }

  getFocusedLink(): number | null {
    const index = this.cameraEngine().focused_link();
    return index < 0 ? null : index;
  }

  /**
   * Grey out every link not listed, whatever is selected; an empty list greys
   * all of them and `null` draws them normally again. Nodes are not touched.
   * Throws `RangeError`, changing nothing, for an unknown link.
   */
  setHighlightedLinks(indices: ArrayLike<number> | null): void {
    const engine = this.cameraEngine();
    if (indices === null) engine.clear_link_highlight();
    else engine.set_link_highlight(toIndices(indices, engine.edge_count(), "link"));
  }

  /** What clicking a link selects; see `selectLinkOnClick`. */
  setSelectLinkOnClick(mode: SelectLinkOnClick): void {
    this.cameraEngine().set_link_click_selection(linkClickCode(mode));
  }

  /** The pointer moved (canvas pixels), or the picture under it did. */
  protected linkPointerMoved(pointer: { x: number; y: number } | undefined, now: number): void {
    this.#pointer = pointer;
    this.#movedAt = now;
    this.#pending = pointer !== undefined;
  }

  protected linkPointerLeft(): void {
    this.#pointer = undefined;
    this.#pending = false;
    this.#setHovered(this.cameraEngine(), -1);
  }

  /** New data: the links of the old graph are gone. */
  protected linkDataReplaced(): void {
    this.#indexOn = false; // the engine drops its grids with the old data
    this.#scanMs = 0;
    this.#gridSearches = 0;
    this.#gridGaveUp = false;
    this.#pending = this.#pointer !== undefined;
    this.#movedAt = Number.NEGATIVE_INFINITY;
    if (this.#hovered >= 0) {
      this.#hovered = -1;
      this.#clearCursor();
      this.emitLink("linkHover", null);
    }
  }

  /**
   * Look for the link under a resting pointer. `snapshotUpdated`: node
   * positions arrived, so the link may have moved. A node under the pointer or
   * a drag in progress leaves no link hovered.
   */
  protected updateLinkHover(
    engine: Sociogram,
    now: number,
    snapshotUpdated: boolean,
    nodeHovered: number,
    busy: boolean,
    clock: () => number = () => performance.now(),
  ): void {
    const pointer = this.#pointer;
    if (pointer === undefined || busy) return;
    if (snapshotUpdated) this.#pending = true;
    if (nodeHovered >= 0 || !this.#hover.hover) {
      this.#setHovered(engine, -1);
      return;
    }
    if (!this.#pending || now - this.#movedAt < LINK_HOVER_DELAY_MS || now - this.#pickedAt < LINK_REPICK_MS) return;
    this.#pending = false;
    this.#pickedAt = now;
    // Grids pay off on positions that stay put: not while the layout moves the nodes.
    this.#useGrids(engine, this.#scanMs > 0 && !this.#gridGaveUp && engine.is_settled());
    const started = clock();
    const link = engine.pick_link(pointer.x, pointer.y);
    this.#learnFromSearch(engine, clock() - started);
    this.#setHovered(engine, link);
  }

  #useGrids(engine: Sociogram, on: boolean): void {
    if (on === this.#indexOn) return;
    this.#indexOn = on;
    this.#gridSearches = 0;
    engine.set_link_index(on);
  }

  /** Scanning slow: try grids. Grids not clearly faster: give them up for this data. */
  #learnFromSearch(engine: Sociogram, ms: number): void {
    if (!this.#indexOn) {
      if (this.#scanMs === 0 && ms > SLOW_SEARCH_MS) this.#scanMs = ms;
      return;
    }
    // The first search with grids builds them (slow), the second is the first fair one.
    if (++this.#gridSearches === 2 && ms > this.#scanMs * GRID_MIN_GAIN) {
      this.#gridGaveUp = true;
      this.#useGrids(engine, false);
    }
  }

  /** A click on a link, found by the pointer machine. */
  protected linkClicked(index: number, clientX: number, clientY: number): void {
    this.emitLink("linkClick", this.#event(this.cameraEngine(), index, clientX, clientY));
  }

  /** A right click: sends the event and returns true when it was on a link and not on a node. */
  protected linkContext(e: MouseEvent, canvasPixels: { x: number; y: number }): boolean {
    const engine = this.cameraEngine();
    if (engine.pick(canvasPixels.x, canvasPixels.y) >= 0) return false;
    const index = engine.pick_link(canvasPixels.x, canvasPixels.y);
    if (index < 0) return false;
    this.emitLink("linkContextMenu", this.#event(engine, index, e.clientX, e.clientY));
    return true;
  }

  #event(engine: Sociogram, index: number, clientX: number, clientY: number): LinkEvent {
    const [source, target] = engine.link_ends(index);
    return { index, source: source as number, target: target as number, clientX, clientY };
  }

  #setHovered(engine: Sociogram, index: number): void {
    if (index === this.#hovered) return;
    this.#hovered = index;
    engine.set_hovered_link(index);
    const cursor = this.#hover.hoverCursor;
    if (index >= 0 && cursor !== "auto") {
      this.labelCanvas().style.cursor = cursor;
      this.#cursorSet = true;
    } else {
      this.#clearCursor();
    }
    this.emitLink("linkHover", index >= 0 ? index : null);
  }

  #clearCursor(): void {
    // The cursor of a hovered node is the view's business: only undo our own.
    if (this.#cursorSet) this.labelCanvas().style.cursor = "";
    this.#cursorSet = false;
  }
}
