// The colour and size methods of `SociogramView`, in their own base class so the
// view file stays small. The numeric work is in the engine; `style-spec.ts`
// turns what the host gives into the numbers it takes.

import { LabelMethods } from "./label-methods.js";
import { linkOptionsFromArray, linkOptionsToArray, mergeLinkOptions } from "./link-options.js";
import type { LinkOptions, ResolvedLinkOptions } from "./link-options.js";
import { planLinkArrows, planLinkColors, planLinkStyles, planLinkWidths, planNodeColors, planNodeSizes } from "./style-spec.js";
import type { LinkArrowSpec, LinkColorSpec, LinkStyleSpec, LinkWidthSpec, NodeColorSpec, NodeSizeSpec, StyleSpecs } from "./style-spec.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

export abstract class StyleMethods extends LabelMethods {
  /**
   * Colour the nodes by a strategy (see {@link NodeColorSpec}); `undefined` goes
   * back to the colours of the data. Throws `RangeError`, changing nothing, for
   * bad input.
   */
  setNodeColors(spec: NodeColorSpec | undefined): void {
    const engine = this.cameraEngine();
    if (spec === undefined) return engine.reset_node_colors();
    const c = planNodeColors(spec, { count: engine.node_count(), hasLinks: engine.edge_count() > 0 });
    engine.style_node_colors(c.mode, c.values, c.direct, c.palette, c.unknown, c.default);
  }

  /** Size the nodes by a strategy (see {@link NodeSizeSpec}); `undefined` goes back to the sizes of the data. */
  setNodeSizes(spec: NodeSizeSpec | undefined): void {
    const engine = this.cameraEngine();
    if (spec === undefined) return engine.reset_node_sizes();
    const c = planNodeSizes(spec, { count: engine.node_count(), hasLinks: engine.edge_count() > 0 });
    engine.style_node_sizes(c.mode, c.values, c.min, c.max, c.default);
  }

  /** Colour the links by a strategy (see {@link LinkColorSpec}); `undefined` goes back to the default colour. */
  setLinkColors(spec: LinkColorSpec | undefined): void {
    const engine = this.cameraEngine();
    if (spec === undefined) return engine.reset_link_colors();
    const c = planLinkColors(spec, { count: engine.edge_count(), hasLinks: engine.edge_count() > 0 });
    engine.style_link_colors(c.mode, c.values, c.direct, c.palette, c.unknown, c.default);
  }

  /** Set the link widths by a strategy (see {@link LinkWidthSpec}); `undefined` goes back to the default width. */
  setLinkWidths(spec: LinkWidthSpec | undefined): void {
    const engine = this.cameraEngine();
    if (spec === undefined) return engine.reset_link_widths();
    const c = planLinkWidths(spec, { count: engine.edge_count(), hasLinks: engine.edge_count() > 0 });
    engine.style_link_widths(c.mode, c.values, c.min, c.max, c.default);
  }

  /** Solid, dashed or dotted per link; `undefined` makes every link solid. */
  setLinkStyles(spec: LinkStyleSpec | undefined): void {
    const engine = this.cameraEngine();
    engine.set_link_patterns(spec === undefined ? new Uint8Array(0) : planLinkStyles(spec, { count: engine.edge_count(), hasLinks: true }));
  }

  /** Arrows pointing at the target, per link; `undefined` removes them all. */
  setLinkArrows(spec: LinkArrowSpec | undefined): void {
    const engine = this.cameraEngine();
    engine.set_link_arrows(spec === undefined ? new Uint8Array(0) : planLinkArrows(spec, { count: engine.edge_count(), hasLinks: true }));
  }

  /** Change some of the look shared by all links. Throws `RangeError`, changing nothing, on bad input. */
  setLinkOptions(options: LinkOptions): void {
    const engine = this.cameraEngine();
    engine.set_link_look(linkOptionsToArray(mergeLinkOptions(linkOptionsFromArray(engine.link_look()), options)));
  }

  getLinkOptions(): ResolvedLinkOptions {
    return linkOptionsFromArray(this.cameraEngine().link_look());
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
    return (engine) => {
      if (strokes) engine.set_link_patterns(strokes);
      if (arrows) engine.set_link_arrows(arrows);
      if (colors) engine.style_node_colors(colors.mode, colors.values, colors.direct, colors.palette, colors.unknown, colors.default);
      if (sizes) engine.style_node_sizes(sizes.mode, sizes.values, sizes.min, sizes.max, sizes.default);
      if (linkColors) {
        engine.style_link_colors(linkColors.mode, linkColors.values, linkColors.direct, linkColors.palette, linkColors.unknown, linkColors.default);
      }
      if (widths) engine.style_link_widths(widths.mode, widths.values, widths.min, widths.max, widths.default);
    };
  }
}
