// The bodies of the three legends.

import type { LegendContext } from "./legend-base.js";
import type { LegendPick } from "./legend-data.js";
import type { LegendItem, RangeColorLegendSettings, ScaleLegendSettings, SizeLegendSettings, TypeLegendSettings } from "./legend-settings.js";

/** The rows of a type legend: the data's (or the given ones), sorted. */
function rowsOf({ settings, data }: LegendContext<TypeLegendSettings>): LegendItem[] | undefined {
  let rows: LegendItem[];
  if (settings.overrideItems !== undefined) rows = [...settings.overrideItems];
  else if (data.type === "categories") rows = [...data.categories];
  else return undefined;
  const { sortBy } = settings;
  if (sortBy !== undefined) {
    const order = settings.sortOrder ?? (sortBy === "count" ? "desc" : "asc");
    const sign = order === "asc" ? 1 : -1;
    rows.sort((a, b) => sign * (sortBy === "count" ? (a.count ?? 0) - (b.count ?? 0) : a.label.localeCompare(b.label, undefined, { numeric: true })));
  }
  return rows;
}

export function renderTypeLegend(context: LegendContext<TypeLegendSettings>): Node | undefined {
  const { settings, data, element, format } = context;
  const rows = rowsOf(context);
  if (rows === undefined) return undefined;
  const root = element("div", settings.alignRight ? "body right" : "body");
  const list = element("ul", "list", root);
  const row = (target: HTMLElement, item: LegendItem): void => {
    element("span", "swatch", target).style.background = item.color;
    element("span", "name", target).textContent = format(item.label);
    if (item.count !== undefined) element("span", "count", target).textContent = String(item.count);
  };
  const limit = Math.max(1, settings.maxDisplayedItems);
  for (const item of settings.expanded ? rows : rows.slice(0, limit)) {
    const button = context.button("item", { category: item.key ?? item.label });
    row(button, item);
    element("li", "entry", list).appendChild(button);
  }
  if (!settings.hideUnknown && data.type === "categories" && data.unknown.count > 0) {
    // Nothing to pick: these items have no category.
    const unknown = element("div", "item", element("li", "entry", list));
    row(unknown, { label: "Unknown", ...data.unknown });
  }
  if (rows.length > limit) {
    const more = context.control("more", "more", () => {
      const expanded = !settings.expanded;
      if (!expanded && settings.resetSelectionOnCollapse) context.release();
      context.set("expanded", expanded);
      context.emit("showmoreclick", { expanded });
    });
    more.textContent = settings.expanded ? "Show less" : `Show ${rows.length - limit} more`;
    more.setAttribute("aria-expanded", String(settings.expanded));
    root.appendChild(more);
  }
  return root;
}

/** The two clickable values under a scale. */
function ends<S extends ScaleLegendSettings>(context: LegendContext<S>, texts: [string, string]): HTMLElement {
  const { settings, element } = context;
  const row = element("div", "ends");
  const add = (end: "min" | "max", text: string, sub: string): void => {
    const pick: LegendPick = { end };
    const button = context.button(`end ${end}`, pick);
    element("span", "value", button).textContent = text;
    if (settings.showSublabels) element("span", "sub", button).textContent = sub;
    row.appendChild(button);
  };
  add("min", settings.extentLabels?.[0] ?? texts[0], settings.minSubLabel);
  add("max", settings.extentLabels?.[1] ?? texts[1], settings.maxSubLabel);
  return row;
}

/** The colour at `t` (0..1) of a gradient, mixed by the browser. */
function colorAt(colors: readonly string[], t: number): string {
  const at = t * (colors.length - 1);
  const i = Math.min(Math.floor(at), colors.length - 1);
  const share = at - i;
  const from = colors[i] as string;
  return share === 0 ? from : `color-mix(in srgb, ${from} ${Math.round((1 - share) * 100)}%, ${colors[i + 1]})`;
}

export function renderRangeLegend(context: LegendContext<RangeColorLegendSettings>): Node | undefined {
  const { settings, data, element, format } = context;
  if (data.type !== "range") return undefined;
  const given = settings.overrideColors;
  const colors = given !== undefined && given.length > 0 ? given : data.colors;
  const steps = Math.max(2, Math.floor(settings.steps));
  const stops = settings.useDiscreteColors
    ? Array.from({ length: steps }, (_, i) => `${colorAt(colors, i / (steps - 1))} ${(i * 100) / steps}% ${((i + 1) * 100) / steps}%`)
    : colors.length === 1
      ? [colors[0] as string, colors[0] as string]
      : colors;
  const root = element("div", "body");
  element("div", "bar", root).style.background = `linear-gradient(to right, ${stops.join(", ")})`;
  root.appendChild(ends(context, [format(data.minLabel ?? data.min), format(data.maxLabel ?? data.max)]));
  return root;
}

export function renderSizeLegend(context: LegendContext<SizeLegendSettings>): Node | undefined {
  const { settings, data, element, format } = context;
  if (data.type !== "size") return undefined;
  const [small, large] = data.sizes;
  const links = settings.useLinksData;
  // A node size is a radius, a link width is the whole width.
  const scale = links ? 1 : 2;
  const root = element("div", "body");
  if (settings.hideWhenSizeMoreThan !== undefined && large * scale > settings.hideWhenSizeMoreThan) {
    root.hidden = true;
    return root;
  }
  const [min, max] = settings.overrideExtent ?? [data.min, data.max];
  const mid = settings.overrideExtent === undefined ? data.mid : (min + max) / 2;
  const shapes = element("div", "shapes", root);
  // One column per size: the shape and its value; the two ends can be clicked.
  const column = (end: "min" | "max" | undefined, size: number, text: string, sub: string): void => {
    const step = end === undefined ? element("div", "step") : context.button(`step end ${end}`, { end });
    const shape = element("span", links ? "shape line" : "shape circle", step);
    shape.style.height = `${size * scale}px`;
    if (!links) shape.style.width = `${size * scale}px`;
    element("span", "value", step).textContent = text;
    if (settings.showSublabels && end !== undefined) element("span", "sub", step).textContent = sub;
    shapes.appendChild(step);
  };
  column("min", small, settings.extentLabels?.[0] ?? format(min), settings.minSubLabel);
  column(undefined, (small + large) / 2, format(mid), "");
  column("max", large, settings.extentLabels?.[1] ?? format(max), settings.maxSubLabel);
  return root;
}
