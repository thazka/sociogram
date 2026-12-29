// Decides which labels are on screen and where, and hands them to a surface
// (the DOM layer in the browser, a fake in the tests). The engine ranks the
// nodes; this adds text, measuring and the removal of labels that overlap.

import { carry } from "./carry.js";
import { LabelFades } from "./label-fade.js";
import type { LabelAnnotation, LabelOptions, ResolvedLabelOptions } from "./labels.js";
import { DEFAULT_LABEL_OPTIONS, resolveLabelOptions } from "./labels.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** How labels look, in CSS pixels, read from the page's CSS. */
export interface LabelStyle {
  /** Font style and weight, for example `"italic 600"`, without size and family. */
  prefix: string;
  family: string;
  size: number;
  color: string;
  background: string;
  padX: number;
  padY: number;
  /** Space between a node and its label. */
  offset: number;
  lineHeight: number;
}

/** A label ready to draw: a box in CSS pixels from the top-left of the canvas. */
export interface PlacedLabel {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  dimmed: boolean;
  /** A cluster name: drawn larger and bolder. */
  emphasis?: boolean;
  /** In space: how strong it is, from 0 to 1. */
  strength?: number;
}

export interface LabelSurface {
  style(): LabelStyle;
  /** Width of the text in CSS pixels. */
  measure(text: string, style: LabelStyle): number;
  place(items: readonly PlacedLabel[], style: LabelStyle, dimmedOpacity: number): void;
  destroy(): void;
}

/** The part of the engine the controller uses. */
export type LabelEngine = Pick<Sociogram, "camera" | "label_picks" | "world_to_screen"> & Partial<Pick<Sociogram, "cluster_labels" | "labels_in_space">>;

/** Cluster names are this much larger than node labels. */
export const EMPHASIS = 1.25;

/** The names of the clusters and when to draw them. */
export interface ClusterNames {
  names: readonly string[];
  /** Hide a name when the cluster is smaller than this (radius, CSS pixels). */
  minSize: number;
}

const STYLE_MAX_AGE_MS = 500;
const GAP = 2;

/** How strong a label is drawn; `dimmedOpacity` is for those outside a selection. */
export function opacityOf(label: PlacedLabel, dimmedOpacity: number): number {
  return (label.dimmed ? dimmedOpacity : 1) * (label.strength ?? 1);
}

function overlaps(a: PlacedLabel, b: PlacedLabel): boolean {
  return a.left < b.left + b.width + GAP && b.left < a.left + a.width + GAP && a.top < b.top + b.height + GAP && b.top < a.top + a.height + GAP;
}

/** The look of a cluster name: larger and bold. */
function emphasised(style: LabelStyle): LabelStyle {
  return { ...style, prefix: "normal 700", size: style.size * EMPHASIS, lineHeight: style.lineHeight * EMPHASIS };
}

export class LabelController {
  readonly #surface: LabelSurface;
  readonly #now: () => number;
  #options: ResolvedLabelOptions = DEFAULT_LABEL_OPTIONS;
  #texts: readonly string[] | undefined;
  #annotations: readonly LabelAnnotation[] = [];
  #clusters: ClusterNames | undefined;
  #hovered = -1;
  #focused = -1;
  #dirty = true;
  #camera = "";
  #style: LabelStyle | undefined;
  #styleAt = -Infinity;
  #placed: PlacedLabel[] = [];
  readonly #fades = new LabelFades();

  constructor(surface: LabelSurface, now: () => number = () => performance.now()) {
    this.#surface = surface;
    this.#now = now;
  }

  get options(): ResolvedLabelOptions {
    return this.#options;
  }

  /** Something is to be drawn. */
  get active(): boolean {
    return this.#options.show && (this.#texts !== undefined || this.#annotations.length > 0 || this.#clusters !== undefined);
  }

  /** Throws `RangeError` and changes nothing for a bad value or unknown key. */
  setOptions(patch: LabelOptions | undefined): void {
    this.#options = resolveLabelOptions(this.#options, patch);
    this.invalidate();
  }

  /** The texts of the nodes, if any. */
  get texts(): readonly string[] | undefined {
    return this.#texts;
  }

  setTexts(texts: readonly string[] | undefined): void {
    this.#texts = texts;
    this.#fades.reset();
    this.invalidate();
  }

  /** The graph changed: texts and the focus follow their nodes; `added` are the texts of new ones. */
  remap(nodeMap: Int32Array, count: number, added: readonly string[] | undefined): void {
    if (this.#texts !== undefined || added !== undefined) {
      const texts = carry(this.#texts ?? [], nodeMap, count, "").map((t) => t ?? "");
      if (added !== undefined) texts.splice(count - added.length, added.length, ...added);
      this.#texts = texts;
    }
    this.#focused = this.#focused >= 0 ? (nodeMap[this.#focused] ?? -1) : -1;
    this.#hovered = -1;
    this.#fades.reset();
    this.invalidate();
  }

  /** Name the clusters on screen; `undefined` for none. */
  setClusters(clusters: ClusterNames | undefined): void {
    this.#clusters = clusters;
    this.invalidate();
  }

  setAnnotations(list: readonly LabelAnnotation[]): void {
    this.#annotations = list;
    this.invalidate();
  }

  setHovered(index: number): void {
    if (index !== this.#hovered) {
      this.#hovered = index;
      if (this.#options.showHovered) this.invalidate();
    }
  }

  setFocused(index: number): void {
    if (index !== this.#focused) {
      this.#focused = index;
      if (this.#options.showFocused) this.invalidate();
    }
  }

  /** The next `update` recomputes the labels. */
  invalidate(): void {
    this.#dirty = true;
  }

  /** Read the style from the page again at the next use, not up to half a second later. */
  restyle(): void {
    this.#styleAt = -Infinity;
    this.invalidate();
  }

  /** The next `update` places the labels as they will be in the end, for a picture. */
  settle(): void {
    this.#fades.settle();
    this.invalidate();
  }

  /** The labels as last placed. */
  placed(): readonly PlacedLabel[] {
    return this.#placed;
  }

  /** The style the labels were placed with. */
  currentStyle(): LabelStyle {
    return this.#resolveStyle();
  }

  /**
   * Recompute and place the labels when something changed: the options, the
   * hovered or focused node, the selection, the size, the camera, or the node
   * positions (`snapshotUpdated`). `ratio` is drawing-buffer pixels per CSS pixel.
   */
  update(engine: LabelEngine, ratio: number, snapshotUpdated: boolean): void {
    if (!this.active) {
      if (this.#placed.length > 0) {
        this.#placed = [];
        this.#surface.place([], this.#resolveStyle(), 1);
      }
      this.#camera = "";
      this.#fades.reset();
      return;
    }
    const key = `${engine.camera().join()},${ratio}`;
    if (!this.#dirty && !this.#fades.pending && !snapshotUpdated && key === this.#camera) return;
    this.#dirty = false;
    this.#camera = key;
    const style = this.#resolveStyle();
    const accepted: PlacedLabel[] = [];
    const boxOf = (text: string, x: number, y: number, dimmed: boolean, centred: boolean, emphasis = false): PlacedLabel => {
      const look = emphasis ? emphasised(style) : style;
      const width = this.#surface.measure(text, look) + 2 * style.padX;
      const height = look.lineHeight + 2 * style.padY;
      return {
        text,
        left: x / ratio - width / 2,
        top: centred ? y / ratio - height / 2 : y / ratio + style.offset,
        width,
        height,
        dimmed,
        ...(emphasis && { emphasis }),
      };
    };
    const add = (...what: Parameters<typeof boxOf>): PlacedLabel | undefined => {
      if (what[0] === "") return undefined;
      const label = boxOf(...what);
      if (accepted.some((other) => overlaps(label, other))) return undefined;
      accepted.push(label);
      return label;
    };

    const clusters = this.#clusters;
    const found = clusters === undefined ? undefined : engine.cluster_labels?.();
    if (clusters !== undefined && found !== undefined) {
      // Five numbers each: x, y, cluster, radius and nodes. A name outranks the labels of nodes.
      for (let i = 0; i + 4 < found.length; i += 5) {
        if ((found[i + 3] as number) / ratio < clusters.minSize) continue;
        const name = clusters.names[found[i + 2] as number];
        if (name !== undefined) add(name, found[i] as number, found[i + 1] as number, false, true, true);
      }
    }
    for (const a of this.#annotations) {
      const [x, y] = engine.world_to_screen(a.x, a.y, 0);
      // Behind the camera of a graph in space it has no place.
      if (x !== undefined && y !== undefined) add(a.text, x, y, false, true);
    }
    const texts = this.#texts;
    if (texts !== undefined) {
      const o = this.#options;
      const forced: number[] = [];
      if (o.showHovered && this.#hovered >= 0) forced.push(this.#hovered);
      if (o.showFocused && this.#focused >= 0) forced.push(this.#focused);
      const picks = engine.label_picks(
        Uint32Array.from([...forced, ...o.ids]),
        o.maxLabels,
        o.dynamic,
        o.showSelected ? o.maxSelected : 0,
        o.showUnselected,
      );
      const chosen = new Set<number>();
      for (let i = 0; i + 3 < picks.length; i += 4) chosen.add(picks[i] as number);
      const leaving = this.#fades.others(chosen);
      // Four numbers each: x, y, strength and whether other nodes hide it. None in the plane.
      const seen = engine.labels_in_space?.(Uint32Array.from([...chosen, ...leaving])) ?? [];
      const inSpace = seen.length > 0;
      if (inSpace) this.#fades.begin(this.#now());
      else this.#fades.reset();
      // Those that were asked for are neither hidden nor in the haze.
      const always = new Set(inSpace ? [...forced, ...o.ids] : []);
      const parting: PlacedLabel[] = [];
      const leave = (node: number, x: number, y: number, dimmed: boolean, strength: number): void => {
        const shown = this.#fades.go(node);
        const text = texts[node];
        if (shown > 0 && text !== undefined && !Number.isNaN(x)) {
          parting.push({ ...boxOf(text, x, y, dimmed, false), strength: strength * shown });
        }
      };
      for (let i = 0; i + 3 < picks.length; i += 4) {
        const node = picks[i] as number;
        const [x, y, dimmed] = [picks[i + 1] as number, picks[i + 2] as number, picks[i + 3] === 1];
        const text = texts[node];
        if (text === undefined) continue;
        if (!inSpace) {
          add(text, x, y, dimmed, false);
          continue;
        }
        const strength = always.has(node) ? 1 : (seen[i + 2] as number);
        const hidden = !always.has(node) && seen[i + 3] === 1;
        const label = this.#fades.wants(node, hidden) ? add(text, x, y, dimmed, false) : undefined;
        if (label === undefined) leave(node, x, y, dimmed, strength);
        else label.strength = strength * this.#fades.come(node);
      }
      for (const [k, node] of leaving.entries()) {
        const at = (chosen.size + k) * 4;
        leave(node, seen[at] as number, seen[at + 1] as number, false, seen[at + 2] as number);
      }
      if (inSpace) this.#fades.end();
      accepted.push(...parting);
    }
    this.#placed = accepted;
    this.#surface.place(accepted, style, this.#options.unselectedOpacity);
  }

  /**
   * Draw the labels as last placed onto a 2D canvas that shows the same view
   * `factor` times larger than CSS pixels (drawing-buffer ratio times the
   * screenshot scale).
   */
  drawOnto(ctx: CanvasRenderingContext2D, factor: number): void {
    const style = this.#resolveStyle();
    const solid = style.background !== "rgba(0, 0, 0, 0)" && style.background !== "transparent";
    ctx.font = `${style.prefix} ${style.size * factor}px ${style.family}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const strong = emphasised(style);
    for (const label of this.#placed) {
      const look = label.emphasis === true ? strong : style;
      ctx.font = `${look.prefix} ${look.size * factor}px ${look.family}`;
      ctx.globalAlpha = opacityOf(label, this.#options.unselectedOpacity);
      if (solid) {
        ctx.fillStyle = style.background;
        ctx.fillRect(label.left * factor, label.top * factor, label.width * factor, label.height * factor);
      }
      ctx.fillStyle = style.color;
      ctx.fillText(label.text, (label.left + style.padX) * factor, (label.top + label.height / 2) * factor);
    }
    ctx.globalAlpha = 1;
  }

  destroy(): void {
    this.#placed = [];
    this.#surface.destroy();
  }

  #resolveStyle(): LabelStyle {
    const now = this.#now();
    if (this.#style === undefined || now - this.#styleAt > STYLE_MAX_AGE_MS) {
      this.#style = this.#surface.style();
      this.#styleAt = now;
    }
    return this.#style;
  }
}
