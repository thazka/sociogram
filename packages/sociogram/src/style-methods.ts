// The colour and size methods of `SociogramView`, in their own base class so the
// view file stays small. The numeric work is in the engine; `style-spec.ts`
// turns what the host gives into the numbers it takes.

import { carry } from "./carry.js";
import { FilterMethods } from "./filter-methods.js";
import { browserRasterize, loadImages, planNodeImages } from "./node-images.js";
import type { ImageLoad, ImagePlan, NodeImageSpec } from "./node-images.js";
import { planNodeShapes } from "./node-shapes.js";
import type { NodeShapeSpec } from "./node-shapes.js";
import { linkOptionsFromArray, linkOptionsToArray, mergeLinkOptions } from "./link-options.js";
import type { LinkLookOptions, ResolvedLinkLook } from "./link-options.js";
import { planLinkArrows, planLinkColors, planLinkStyles, planLinkWidths, planNodeColors, planNodeSizes } from "./style-spec.js";
import type { ColorCall, LinkArrowSpec, LinkColorSpec, LinkStyleSpec, LinkWidthSpec, NodeColorSpec, NodeSizeSpec, SizeCall, StyleSpecs } from "./style-spec.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** A spec without anything per item applies to a graph of any size. */
const fitsAny = (spec: object): boolean => !("values" in spec && spec.values !== undefined) && !("fn" in spec && spec.fn !== undefined);

function sendNodeColors(engine: Sociogram, c: ColorCall): void {
  engine.style_node_colors(c.mode, c.values, c.direct, c.palette, c.unknown, c.default, c.low ?? Number.NaN, c.high ?? Number.NaN);
}

function sendNodeSizes(engine: Sociogram, c: SizeCall): void {
  engine.style_node_sizes(c.mode, c.values, c.min, c.max, c.default, c.low ?? Number.NaN, c.high ?? Number.NaN);
}

export abstract class StyleMethods extends FilterMethods {
  #shapes: Uint8Array | undefined;
  #images: NodeImageSpec | undefined;
  #loading: ImageLoad | undefined;
  /** The last spec of every style, to apply the ones that fit any graph again after a change. */
  #specs: StyleSpecs = {};

  /** The engine, or `undefined` once the view is destroyed. */
  protected abstract styleEngine(): Sociogram | undefined;
  /** A picture could not be loaded. */
  protected abstract imageFailed(url: string, error: Error): void;

  /** Shape per node (see {@link NodeShapeSpec}); `undefined` makes every node a circle. */
  setNodeShapes(spec: NodeShapeSpec | undefined): void {
    const engine = this.cameraEngine();
    const shapes = spec === undefined ? undefined : planNodeShapes(spec, engine.node_count());
    engine.set_node_shapes(shapes ?? new Uint8Array(0));
    this.#shapes = shapes;
    this.#specs.nodeShapes = spec;
    // Whether a picture is cropped or contained depends on the node types.
    if (this.#images !== undefined && (this.#images.fit ?? "auto") === "auto") this.setNodeImages(this.#images);
  }

  /** Pictures on nodes (see {@link NodeImageSpec}); `undefined` removes them. */
  setNodeImages(spec: NodeImageSpec | undefined): void {
    const engine = this.cameraEngine();
    const plan = spec === undefined ? undefined : planNodeImages(spec, engine.node_count(), this.#shapes);
    this.#startImages(engine, spec, plan);
  }

  /** Resolve when every picture asked for so far has arrived or failed. */
  async whenImagesLoaded(): Promise<void> {
    await this.#loading?.done;
  }

  /** Stop all downloads; the view is going away. */
  protected destroyImages(): void {
    this.#loading?.cancel();
    this.#loading = undefined;
  }

  #startImages(engine: Sociogram, spec: NodeImageSpec | undefined, plan: ImagePlan | undefined): void {
    const generation =
      plan === undefined
        ? engine.set_node_images(new Int32Array(0), new Float32Array(0), 0, 0.16, true, true)
        : engine.set_node_images(plan.slots, plan.radii, plan.items.length, plan.ring, plan.badge, plan.hideShape);
    this.destroyImages();
    this.#images = spec;
    if (plan === undefined) return;
    if (plan.skipped > 0) console.warn(`sociogram: ${plan.skipped} nodes have no picture, too many different ones`);
    this.#loading = loadImages(
      plan.items,
      browserRasterize,
      (slot, pixels) => void this.styleEngine()?.add_image(generation, slot, pixels),
      (url, error) => this.imageFailed(url, error),
    );
  }
  /**
   * Colour the nodes by a strategy (see {@link NodeColorSpec}); `undefined` goes
   * back to the colours of the data. Throws `RangeError`, changing nothing, for
   * bad input.
   */
  setNodeColors(spec: NodeColorSpec | undefined): void {
    const engine = this.cameraEngine();
    let call: ColorCall | undefined;
    if (spec === undefined) {
      engine.reset_node_colors();
    } else {
      call = planNodeColors(spec, { count: engine.node_count(), hasLinks: engine.edge_count() > 0 });
      sendNodeColors(engine, call);
    }
    this.#specs.nodeColors = spec;
    this.recordStyle("nodeColor", call, spec);
  }

  /** Size the nodes by a strategy (see {@link NodeSizeSpec}); `undefined` goes back to the sizes of the data. */
  setNodeSizes(spec: NodeSizeSpec | undefined): void {
    const engine = this.cameraEngine();
    let call: SizeCall | undefined;
    if (spec === undefined) {
      engine.reset_node_sizes();
    } else {
      call = planNodeSizes(spec, { count: engine.node_count(), hasLinks: engine.edge_count() > 0 });
      sendNodeSizes(engine, call);
    }
    this.#specs.nodeSizes = spec;
    this.recordStyle("nodeSize", call, spec);
  }

  /** Colour the links by a strategy (see {@link LinkColorSpec}); `undefined` goes back to the default colour. */
  setLinkColors(spec: LinkColorSpec | undefined): void {
    const engine = this.cameraEngine();
    let call: ColorCall | undefined;
    if (spec === undefined) {
      engine.reset_link_colors();
    } else {
      call = planLinkColors(spec, { count: engine.edge_count(), hasLinks: engine.edge_count() > 0 });
      engine.style_link_colors(call.mode, call.values, call.direct, call.palette, call.unknown, call.default);
    }
    this.#specs.linkColors = spec;
    this.recordStyle("linkColor", call, spec);
  }

  /** Set the link widths by a strategy (see {@link LinkWidthSpec}); `undefined` goes back to the default width. */
  setLinkWidths(spec: LinkWidthSpec | undefined): void {
    const engine = this.cameraEngine();
    let call: SizeCall | undefined;
    if (spec === undefined) {
      engine.reset_link_widths();
    } else {
      call = planLinkWidths(spec, { count: engine.edge_count(), hasLinks: engine.edge_count() > 0 });
      engine.style_link_widths(call.mode, call.values, call.min, call.max, call.default);
    }
    this.#specs.linkWidths = spec;
    this.recordStyle("linkWidth", call, spec);
  }

  /** Solid, dashed or dotted per link; `undefined` makes every link solid. */
  setLinkStyles(spec: LinkStyleSpec | undefined): void {
    const engine = this.cameraEngine();
    engine.set_link_patterns(spec === undefined ? new Uint8Array(0) : planLinkStyles(spec, { count: engine.edge_count(), hasLinks: true }));
    this.#specs.linkStyles = spec;
  }

  /** Arrows pointing at the target, per link; `undefined` removes them all. */
  setLinkArrows(spec: LinkArrowSpec | undefined): void {
    const engine = this.cameraEngine();
    engine.set_link_arrows(spec === undefined ? new Uint8Array(0) : planLinkArrows(spec, { count: engine.edge_count(), hasLinks: true }));
    this.#specs.linkArrows = spec;
  }

  /** Change some of the look shared by all links. Throws `RangeError`, changing nothing, on bad input. */
  setLinkOptions(options: LinkLookOptions): void {
    const engine = this.cameraEngine();
    engine.set_link_look(linkOptionsToArray(mergeLinkOptions(linkOptionsFromArray(engine.link_look()), options)));
  }

  getLinkOptions(): ResolvedLinkLook {
    return linkOptionsFromArray(this.cameraEngine().link_look());
  }

  /**
   * The graph changed; the engine has already moved the look of every kept item.
   * Styles given without a value or callback per item are applied again, so
   * added items get them too and counts like degrees are worked out anew.
   * `rebuilt`: the graph was empty before or is now, so the engine has no styles.
   */
  protected restyle(engine: Sociogram, nodeMap: Int32Array, rebuilt: boolean): void {
    const specs = this.#specs;
    const count = engine.node_count();
    if (rebuilt) {
      this.destroyImages();
      this.#images = undefined;
    }
    const images = this.#images;
    if (images !== undefined) {
      this.#images = { ...images };
      if (images.values !== undefined) this.#images.values = carry(images.values, nodeMap, count, null);
      if (images.sizes !== undefined) this.#images.sizes = carry(images.sizes, nodeMap, count, null);
    }
    if (specs.nodeShapes !== undefined && fitsAny(specs.nodeShapes)) {
      this.#shapes = planNodeShapes(specs.nodeShapes, count);
      engine.set_node_shapes(this.#shapes);
    } else if (this.#shapes !== undefined) {
      this.#shapes = Uint8Array.from(carry(this.#shapes, nodeMap, count, 0));
    }
    if (specs.nodeColors !== undefined && fitsAny(specs.nodeColors)) this.setNodeColors(specs.nodeColors);
    if (specs.nodeSizes !== undefined && fitsAny(specs.nodeSizes)) this.setNodeSizes(specs.nodeSizes);
    if (specs.linkColors !== undefined && fitsAny(specs.linkColors)) this.setLinkColors(specs.linkColors);
    if (specs.linkWidths !== undefined && fitsAny(specs.linkWidths)) this.setLinkWidths(specs.linkWidths);
    if (specs.linkStyles !== undefined && fitsAny(specs.linkStyles)) this.setLinkStyles(specs.linkStyles);
    if (specs.linkArrows !== undefined && fitsAny(specs.linkArrows)) this.setLinkArrows(specs.linkArrows);
  }

  /**
   * Check the styles that come with new data before it is set, and return what
   * applies them afterwards. `nodeCount` and `linkCount` are those of the new data.
   */
  protected planStyles(specs: StyleSpecs, nodeCount: number, linkCount: number): (engine: Sociogram) => void {
    const nodes = { count: nodeCount, hasLinks: linkCount > 0 };
    const links = { count: linkCount, hasLinks: linkCount > 0 };
    const colors = specs.nodeColors === undefined ? undefined : planNodeColors(specs.nodeColors, nodes);
    const sizes = specs.nodeSizes === undefined ? undefined : planNodeSizes(specs.nodeSizes, nodes);
    const linkColors = specs.linkColors === undefined ? undefined : planLinkColors(specs.linkColors, links);
    const widths = specs.linkWidths === undefined ? undefined : planLinkWidths(specs.linkWidths, links);
    const strokes = specs.linkStyles === undefined ? undefined : planLinkStyles(specs.linkStyles, links);
    const arrows = specs.linkArrows === undefined ? undefined : planLinkArrows(specs.linkArrows, links);
    const shapes = specs.nodeShapes === undefined ? undefined : planNodeShapes(specs.nodeShapes, nodeCount);
    const images = specs.nodeImages === undefined ? undefined : planNodeImages(specs.nodeImages, nodeCount, shapes);
    return (engine) => {
      // New data: shapes and pictures of the old graph are gone.
      this.destroyImages();
      this.#images = undefined;
      this.#shapes = shapes;
      this.#specs = { ...specs };
      if (shapes) engine.set_node_shapes(shapes);
      if (images) this.#startImages(engine, specs.nodeImages, images);
      if (strokes) engine.set_link_patterns(strokes);
      if (arrows) engine.set_link_arrows(arrows);
      if (colors) sendNodeColors(engine, colors);
      if (sizes) sendNodeSizes(engine, sizes);
      if (linkColors) {
        engine.style_link_colors(linkColors.mode, linkColors.values, linkColors.direct, linkColors.palette, linkColors.unknown, linkColors.default);
      }
      if (widths) engine.style_link_widths(widths.mode, widths.values, widths.min, widths.max, widths.default);
      this.forgetStyles();
      this.recordStyle("nodeColor", colors, specs.nodeColors);
      this.recordStyle("nodeSize", sizes, specs.nodeSizes);
      this.recordStyle("linkColor", linkColors, specs.linkColors);
      this.recordStyle("linkWidth", widths, specs.linkWidths);
    };
  }
}
