// The look of `<sociogram-histogram>`: a card like the legends. The colours
// follow the page's `color-scheme`; override them with the variables, or style
// the parts with `::part()`.

export const HISTOGRAM_STYLE = `
:host { display: block; box-sizing: border-box; min-width: 180px; padding: var(--sociogram-histogram-padding, 12px);
  font: 13px/1.4 system-ui, sans-serif; font-variant-numeric: tabular-nums;
  color: var(--sociogram-histogram-color, CanvasText); background: var(--sociogram-histogram-background, Canvas);
  border: 1px solid var(--sociogram-histogram-border, color-mix(in srgb, CanvasText 14%, Canvas));
  border-radius: var(--sociogram-histogram-radius, 10px); box-shadow: var(--sociogram-histogram-shadow, 0 1px 3px rgb(0 0 0 / 0.12)); }
:host([hidden]), [hidden] { display: none !important; }
.title { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.6; margin-bottom: 8px; }
.empty { opacity: 0.55; }
.chart { position: relative; height: var(--sociogram-histogram-height, 64px); touch-action: none; user-select: none; outline: none; }
.chart.selectable { cursor: crosshair; }
.chart:focus-visible { outline: 2px solid var(--sociogram-histogram-accent, Highlight); outline-offset: 4px; }
.bars { display: flex; height: 100%; align-items: stretch; }
.slot { position: relative; flex: 1 1 0; min-width: 0; }
.bar, .lit { position: absolute; bottom: 0; left: 0; right: 0; margin: 0 auto; }
.bar { background: var(--sociogram-histogram-bar, color-mix(in srgb, var(--sociogram-histogram-accent, #5b8def) 85%, transparent)); }
.bars.dimmed .bar { background: var(--sociogram-histogram-dim, color-mix(in srgb, CanvasText 18%, transparent)); }
.lit { background: var(--sociogram-histogram-lit, var(--sociogram-histogram-accent, #5b8def)); }
.brush { position: absolute; top: -3px; bottom: -1px; box-sizing: border-box; border-radius: 3px; pointer-events: none;
  border: 1px solid var(--sociogram-histogram-accent, #5b8def); background: color-mix(in srgb, var(--sociogram-histogram-accent, #5b8def) 14%, transparent); }
.axis { display: flex; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: 12px; opacity: 0.7; }
.readout { font-weight: 600; text-align: center; }
`;
