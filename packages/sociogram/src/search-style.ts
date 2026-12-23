// The look of `<sociogram-search>`. The colours follow the page's `color-scheme`;
// override them with the variables, or style the parts with `::part()`.

export const SEARCH_STYLE = `
:host { display: block; position: relative; font: 14px/1.4 system-ui, sans-serif; color: var(--sociogram-search-color, CanvasText); }
[hidden] { display: none !important; }
.field, .panel { background: var(--sociogram-search-background, Canvas); border: 1px solid var(--sociogram-search-border, color-mix(in srgb, CanvasText 25%, Canvas)); border-radius: var(--sociogram-search-radius, 6px); }
.field { display: flex; align-items: center; }
.field:focus-within { outline: 2px solid var(--sociogram-search-accent, Highlight); outline-offset: -1px; }
.input { flex: 1; min-width: 0; border: 0; outline: 0; padding: 8px 10px; background: transparent; color: inherit; font: inherit; }
button { font: inherit; color: inherit; background: transparent; border: 0; cursor: pointer; padding: 4px 10px; }
.panel { position: absolute; left: 0; right: 0; top: calc(100% + 4px); z-index: var(--sociogram-search-z-index, 10); overflow: hidden; }
.panel.up { top: auto; bottom: calc(100% + 4px); }
.list { list-style: none; margin: 0; padding: 0; overflow-y: auto; max-height: 360px; }
.option { padding: 6px 10px; cursor: pointer; overflow-wrap: anywhere; }
.option:hover, .option[aria-selected="true"] { background: var(--sociogram-search-hover, color-mix(in srgb, var(--sociogram-search-accent, Highlight) 22%, transparent)); }
.title { opacity: 0.65; }
mark { background: var(--sociogram-search-match-background, transparent); color: var(--sociogram-search-match-color, inherit); font-weight: 700; }
.empty { padding: 8px 10px; opacity: 0.65; }
.footer { display: flex; justify-content: space-between; align-items: center; padding: 4px 0 4px 10px; border-top: 1px solid var(--sociogram-search-border, color-mix(in srgb, CanvasText 25%, Canvas)); }
.status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;
