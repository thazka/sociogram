// `getLegend` and the `styleChange` event, in their own base class under the
// style methods. The scale of a style is asked from the engine when first
// needed; before a change of the graph it is kept, because the items that stay
// keep their colours and sizes.

import { carry } from "./carry.js";
import { legendData, parseScale, pickedItems } from "./legend-data.js";
import type { LegendChannel, LegendData, LegendPick, Scale, ScaleKind } from "./legend-data.js";
import { SearchMethods } from "./search-methods.js";
import type { ColorCall, SizeCall } from "./style-spec.js";
import type { SociogramEvents } from "./types.js";

const CHANNELS: readonly LegendChannel[] = ["nodeColor", "nodeSize", "linkColor", "linkWidth"];

interface Record {
  call: ColorCall | SizeCall;
  /** The spec has a value or callback per item, so it is not applied again after a change. */
  perItem: boolean;
  /** `null` until asked for. */
  scale: Scale | undefined | null;
}

const isColor = (call: ColorCall | SizeCall): call is ColorCall => "palette" in call;

/** What the engine's strategy codes look like in a legend (see `style-spec.ts`). */
function kindOf(channel: LegendChannel, call: ColorCall | SizeCall): ScaleKind | undefined {
  // Sizes: 0 single and 1 direct have no scale.
  if (channel === "nodeSize" || channel === "linkWidth") return call.mode < 2 ? undefined : "size";
  const names = (call as ColorCall).names;
  if (call.mode === 1) return names === undefined ? undefined : "map";
  if (call.mode === 2) return "categories";
  if (call.mode === 3) return "buckets";
  if (channel === "nodeColor" && call.mode === 7) return "direction";
  return call.mode === 0 ? undefined : "range";
}

export abstract class LegendMethods extends SearchMethods {
  readonly #records = new Map<LegendChannel, Record>();
  #pending = false;

  /** Deliver an event. */
  protected abstract notify<K extends keyof SociogramEvents>(event: K, ...args: Parameters<SociogramEvents[K]>): void;

  /**
   * What the legend of one style shows now. `{ type: "none" }` without a style,
   * for a single colour or size and for colours given directly.
   */
  getLegend(channel: LegendChannel): LegendData {
    return legendData(this.#scale(channel));
  }

  /**
   * The nodes a part of a legend stands for: of one category, or at one end of
   * the scale. For link legends, the nodes at either end of the matching links.
   */
  getLegendNodes(channel: LegendChannel, pick: LegendPick): Uint32Array {
    const items = pickedItems(this.#scale(channel), pick);
    return channel.startsWith("link") ? this.cameraEngine().nodes_of_links(Uint32Array.from(items)) : Uint32Array.from(items);
  }

  /** Note the style just applied (`undefined`: back to the data's look). */
  protected recordStyle(channel: LegendChannel, call: ColorCall | SizeCall | undefined, spec: object | undefined): void {
    if (call === undefined || spec === undefined) {
      this.#records.delete(channel);
    } else {
      const given = spec as { values?: unknown; fn?: unknown };
      this.#records.set(channel, { call, perItem: given.values !== undefined || given.fn !== undefined, scale: null });
    }
    this.styleChanged();
  }

  protected forgetStyles(): void {
    this.#records.clear();
    this.styleChanged();
  }

  /** The graph is about to change: work out the scales that must outlive it. */
  protected keepScales(): void {
    for (const [channel, record] of this.#records) {
      if (record.perItem) this.#scale(channel);
    }
  }

  /** The graph changed: move the kept items along; added ones have no value. */
  protected carryScales(nodeMap: Int32Array, nodes: number, linkMap: Int32Array, links: number, rebuilt: boolean): void {
    for (const [channel, record] of this.#records) {
      if (!record.perItem) continue; // applied again from its spec
      if (rebuilt) {
        this.#records.delete(channel);
      } else if (record.scale) {
        const [map, count] = channel.startsWith("link") ? [linkMap, links] : [nodeMap, nodes];
        record.scale = { ...record.scale, items: Float32Array.from(carry(record.scale.items, map, count, Number.NaN)) };
      }
    }
    this.styleChanged();
  }

  /** One event after a run of changes. */
  protected styleChanged(): void {
    if (this.#pending) return;
    this.#pending = true;
    queueMicrotask(() => {
      this.#pending = false;
      if (!this.destroyed) this.notify("styleChange");
    });
  }

  #scale(channel: LegendChannel): Scale | undefined {
    const code = CHANNELS.indexOf(channel);
    if (code < 0) throw new RangeError(`unknown legend channel "${String(channel)}"`);
    const engine = this.cameraEngine();
    const record = this.#records.get(channel);
    if (record === undefined) return undefined;
    if (record.scale !== null) return record.scale;
    const { call } = record;
    const kind = kindOf(channel, call);
    let scale: Scale | undefined;
    if (isColor(call) && kind === "map") {
      // A `map` colours by name: the host side already knows all of it.
      scale = { kind, domain: [0, 0, 0], outputs: call.palette, items: call.values, names: call.names, unknown: call.unknown };
    } else if (kind !== undefined) {
      const colors = isColor(call);
      const found = parseScale(
        engine.legend(
          code,
          call.mode,
          call.values,
          colors ? call.palette : new Float32Array(0),
          colors ? Number.NaN : call.min,
          colors ? Number.NaN : call.max,
          call.low ?? Number.NaN,
          call.high ?? Number.NaN,
        ),
      );
      scale = found && { kind, ...found, names: colors ? call.names : undefined, unknown: colors ? call.unknown : new Float32Array(0) };
    }
    record.scale = scale;
    return scale;
  }
}
