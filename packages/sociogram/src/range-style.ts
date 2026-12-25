// The look of `<sociogram-histogram>` and `<sociogram-timeline>`: a card like
// the legends, wearing the variables `--<tag>-...`. The colours
// follow the page's `color-scheme`; override them with the variables, or style
// the parts with `::part()`.

export const rangeStyle = (tag: string): string => `
:host { display: block; box-sizing: border-box; min-width: 180px; padding: var(--${tag}-padding, 12px);
  font: 13px/1.4 system-ui, sans-serif; font-variant-numeric: tabular-nums;
  color: var(--${tag}-color, CanvasText); background: var(--${tag}-background, Canvas);
  border: 1px solid var(--${tag}-border, color-mix(in srgb, CanvasText 14%, Canvas));
  border-radius: var(--${tag}-radius, 10px); box-shadow: var(--${tag}-shadow, 0 1px 3px rgb(0 0 0 / 0.12)); }
:host([hidden]), [hidden] { display: none !important; }
.title { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.6; margin-bottom: 8px; }
.head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; min-height: 17px; margin-bottom: 8px; }
.head .title { margin: 0; }
.head .readout { margin-left: auto; font-size: 12px; opacity: 0.8; }
.empty { opacity: 0.55; }
.row { display: flex; gap: 12px; }
.plot { flex: 1; min-width: 0; }
.chart { position: relative; height: var(--${tag}-height, 64px); touch-action: none; user-select: none; outline: none; }
.chart.selectable { cursor: crosshair; }
.chart:focus-visible { outline: 2px solid var(--${tag}-accent, Highlight); outline-offset: 4px; }
.bars { display: flex; height: 100%; align-items: stretch; }
.slot { position: relative; flex: 1 1 0; min-width: 0; }
.bar, .lit { position: absolute; bottom: 0; left: 0; right: 0; margin: 0 auto; }
.bar { background: var(--${tag}-bar, color-mix(in srgb, var(--${tag}-accent, #5b8def) 85%, transparent)); }
.bars.dimmed .bar { background: var(--${tag}-dim, color-mix(in srgb, CanvasText 18%, transparent)); }
.lit { background: var(--${tag}-lit, var(--${tag}-accent, #5b8def)); }
.brush { position: absolute; top: -3px; bottom: -1px; box-sizing: border-box; border-radius: 3px; pointer-events: none;
  border: 1px solid var(--${tag}-accent, #5b8def); background: color-mix(in srgb, var(--${tag}-accent, #5b8def) 14%, transparent); }
.axis { display: flex; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: 12px; opacity: 0.7; }
.readout { font-weight: 600; text-align: center; }
.axis.ticks { display: block; position: relative; height: 18px; overflow: hidden; margin-top: 3px; }
.tick { position: absolute; top: 0; padding: 2px 0 0 5px; white-space: nowrap; border-left: 1px solid color-mix(in srgb, CanvasText 45%, transparent); }
.play { flex: none; align-self: flex-start; box-sizing: border-box; width: 34px; height: 34px; padding: 0; display: grid; place-items: center; cursor: pointer;
  margin-top: calc((var(--${tag}-height, 64px) - 34px) / 2); border-radius: 50%; color: inherit; background: none;
  border: 1px solid color-mix(in srgb, CanvasText 22%, transparent); }
.play:hover { background: color-mix(in srgb, CanvasText 8%, transparent); }
.play:focus-visible { outline: 2px solid var(--${tag}-accent, Highlight); outline-offset: 2px; }
.play svg { width: 14px; height: 14px; fill: currentColor; display: block; }
`;
