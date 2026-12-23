// The look of the legend elements: a small card each. The colours follow the
// page's `color-scheme`; override them with the variables, or style the parts
// with `::part()`.

export const LEGEND_STYLE = `
:host { display: block; box-sizing: border-box; min-width: 180px; padding: var(--sociogram-legend-padding, 12px);
  font: 13px/1.4 system-ui, sans-serif; font-variant-numeric: tabular-nums;
  color: var(--sociogram-legend-color, CanvasText); background: var(--sociogram-legend-background, Canvas);
  border: 1px solid var(--sociogram-legend-border, color-mix(in srgb, CanvasText 14%, Canvas));
  border-radius: var(--sociogram-legend-radius, 10px); box-shadow: var(--sociogram-legend-shadow, 0 1px 3px rgb(0 0 0 / 0.12)); }
:host([hidden]), [hidden] { display: none !important; }
.title { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.6; margin-bottom: 8px; }
.empty { opacity: 0.55; }
button { font: inherit; color: inherit; background: transparent; border: 0; margin: 0; padding: 4px 6px; border-radius: 6px; cursor: pointer; }
button:disabled { cursor: default; }
button:focus-visible { outline: 2px solid var(--sociogram-legend-accent, Highlight); outline-offset: -2px; }
button:not(:disabled):hover { background: var(--sociogram-legend-hover, color-mix(in srgb, CanvasText 7%, transparent)); }
button[aria-pressed="true"] { background: var(--sociogram-legend-active, color-mix(in srgb, var(--sociogram-legend-accent, Highlight) 20%, transparent)); }
.list { list-style: none; margin: 0 -6px; padding: 0; display: flex; flex-direction: column; gap: 1px; }
.item { display: flex; box-sizing: border-box; align-items: center; gap: 8px; width: 100%; text-align: left; overflow-wrap: anywhere; }
div.item { padding: 4px 6px; }
.swatch { flex: none; width: 10px; height: 10px; border-radius: 50%; }
.name { flex: 1; min-width: 0; }
.count { font-size: 12px; opacity: 0.55; }
.right .item { flex-direction: row-reverse; text-align: right; }
.more { margin: 4px 0 0 -6px; font-size: 12px; opacity: 0.7; }
.bar { height: var(--sociogram-legend-bar-height, 8px); border-radius: 99px; }
.ends { display: flex; justify-content: space-between; align-items: flex-start; margin: 4px -6px 0; }
.end { display: flex; flex-direction: column; align-items: flex-start; }
.end.max { align-items: flex-end; }
.sub { font-size: 11px; opacity: 0.55; }
.shapes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }
.step { display: grid; grid-template-rows: 1fr auto auto; justify-items: center; align-content: end; row-gap: 6px; }
div.step { padding: 4px 6px; }
.shape { align-self: end; background: var(--sociogram-legend-shape, color-mix(in srgb, CanvasText 40%, transparent)); }
.circle { border-radius: 50%; }
.line { width: 100%; max-width: 40px; border-radius: 99px; }
`;
