// `sociogram/search`: the search box `<sociogram-search>`. Separate from the
// rest, so it is bundled only when imported, and safe to import on a server.
//
//   import { defineSociogramSearch } from "sociogram/search";
//   defineSociogramSearch();                         // once, in the browser
//
//   searchBox.view = view;                           // a SociogramView
//   // or, in HTML: <sociogram-search for="id-of-a-sociogram-view">
//
// Events (all `CustomEvent`): `results` (detail: `{ value, rows, totalCount }`),
// `select` (detail: `{ index, row, neighbors }`), `enter` (detail: `{ value, rows }`),
// `selectall` (detail: `{ indices }`), `clear` (detail: null) and `searcherror`
// (detail: the error).
//
// Texts of the data are only ever put into the page as text, never as HTML.

import type { SearchOptions, SearchResult } from "./search.js";
import { resultColumns, resultItem, titleOf } from "./search-option.js";
import { DEFAULTS, type SearchBoxSettings, type SearchSelectDetail, type SociogramSearchElement } from "./search-settings.js";
import { sameSetting } from "./search-settings.js";
import { SEARCH_STYLE } from "./search-style.js";
import type { SociogramView } from "./view.js";

export type { SearchBoxSettings, SearchResultsDetail, SearchSelectDetail, SociogramSearchElement } from "./search-settings.js";

declare global {
  interface HTMLElementTagNameMap {
    /** Registered by `defineSociogramSearch()` under its default tag name. */
    "sociogram-search": SociogramSearchElement;
  }
}

/** Space kept free between the list and the edge of the window, in pixels. */
const EDGE = 8;
/** The list is never lower than this, even without room: the page may scroll. */
const MIN_LIST_HEIGHT = 80;

let boxes = 0;

/** Register the element (once; later calls return the existing class). Browser only. */
export function defineSociogramSearch(tagName = "sociogram-search"): CustomElementConstructor {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") {
    throw new Error("defineSociogramSearch must be called in a browser");
  }
  const existing = customElements.get(tagName);
  if (existing !== undefined) return existing;

  class SearchElement extends HTMLElement {
    #settings: SearchBoxSettings = { ...DEFAULTS };
    #view: SociogramView | undefined;
    #input!: HTMLInputElement;
    #clearButton!: HTMLButtonElement;
    #panel!: HTMLDivElement;
    #list!: HTMLUListElement;
    #empty!: HTMLDivElement;
    #footer!: HTMLDivElement;
    #count!: HTMLSpanElement;
    #status!: HTMLDivElement;
    #id = `sociogram-search-${++boxes}`;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #running: AbortController | undefined;
    /** What the list shows: the query, the answer and the data it is about. */
    #shown: { value: string; result: SearchResult; view: SociogramView; version: number } | undefined;
    #active = -1;

    constructor() {
      super();
      this.#build();
    }

    static get observedAttributes(): string[] {
      return ["placeholder", "disabled"];
    }

    attributeChangedCallback(name: string, _old: string | null, value: string | null): void {
      if (name === "placeholder") this.#set("placeholder", value ?? DEFAULTS.placeholder);
      else this.#set("disabled", value !== null);
    }

    connectedCallback(): void {
      // A framework may have assigned properties before the class was registered.
      for (const name of ["view", "value", ...Object.keys(DEFAULTS)]) {
        if (!Object.hasOwn(this, name)) continue;
        const own = this as unknown as Record<string, unknown>;
        const value = own[name];
        delete own[name];
        own[name] = value;
      }
    }

    disconnectedCallback(): void {
      this.#stop();
      this.close();
    }

    get view(): SociogramView | undefined {
      const id = this.getAttribute("for");
      if (this.#view !== undefined || id === null) return this.#view;
      const root = this.getRootNode() as Document | ShadowRoot;
      return (root.getElementById?.(id) as { view?: SociogramView } | null)?.view;
    }
    set view(view: SociogramView | undefined) {
      if (view === this.#view) return;
      this.#view = view;
      this.#stop();
      this.close();
      this.#shown = undefined;
    }

    get value(): string {
      return this.#input.value;
    }
    set value(value: string) {
      if (String(value) === this.#input.value) return;
      this.#input.value = String(value);
      this.#clearButton.hidden = this.#input.value === "";
      this.#stop();
      this.close();
      this.#shown = undefined;
    }

    #set<K extends keyof SearchBoxSettings>(name: K, value: SearchBoxSettings[K]): void {
      // `null` means something only for `noResultsText`.
      const next = value === undefined || (value === null && name !== "noResultsText") ? DEFAULTS[name] : value;
      // Frameworks assign the same settings again and again: that changes nothing.
      if (sameSetting(this.#settings[name], next)) return;
      this.#settings[name] = next;
      this.#input.placeholder = this.#settings.placeholder;
      this.#input.disabled = this.#settings.disabled;
      this.#clearButton.disabled = this.#settings.disabled;
      this.#panel.classList.toggle("up", this.#settings.openUpwards);
      if (this.#settings.disabled) this.close();
      // What is listed was made with other settings: make it again.
      this.#shown = undefined;
      if (!this.#panel.hidden) {
        this.close();
        void this.#search();
      }
    }

    static {
      for (const name of Object.keys(DEFAULTS) as (keyof SearchBoxSettings)[]) {
        Object.defineProperty(SearchElement.prototype, name, {
          get(this: SearchElement) {
            return this.#settings[name];
          },
          set(this: SearchElement, value) {
            this.#set(name, value);
          },
          enumerable: true,
          configurable: true,
        });
      }
    }

    override focus(options?: FocusOptions): void {
      this.#input.focus(options);
    }

    override blur(): void {
      this.#input.blur();
    }

    clear(): void {
      this.value = "";
    }

    close(): void {
      this.#panel.hidden = true;
      window.visualViewport?.removeEventListener("resize", this.#fit);
      this.#input.setAttribute("aria-expanded", "false");
      this.#input.removeAttribute("aria-activedescendant");
      this.#active = -1;
    }

    #build(): void {
      const root = this.attachShadow({ mode: "open" });
      const make = <K extends keyof HTMLElementTagNameMap>(tag: K, part: string, parent: Node): HTMLElementTagNameMap[K] => {
        const element = document.createElement(tag);
        element.setAttribute("part", part);
        element.className = part;
        parent.appendChild(element);
        return element;
      };
      const style = document.createElement("style");
      style.textContent = SEARCH_STYLE;
      root.append(style);
      const field = make("div", "field", root);
      const input = make("input", "input", field);
      this.#input = input;
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = DEFAULTS.placeholder;
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-label", "Search the graph");
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-controls", this.#id);
      input.setAttribute("aria-expanded", "false");
      this.#clearButton = make("button", "clear", field);
      this.#clearButton.type = "button";
      this.#clearButton.textContent = "×";
      this.#clearButton.setAttribute("aria-label", "Clear the search");
      this.#clearButton.hidden = true;
      this.#panel = make("div", "panel", root);
      this.#panel.hidden = true;
      this.#list = make("ul", "list", this.#panel);
      this.#list.id = this.#id;
      this.#list.setAttribute("role", "listbox");
      this.#empty = make("div", "empty", this.#panel);
      this.#footer = make("div", "footer", this.#panel);
      this.#count = make("span", "count", this.#footer);
      const all = make("button", "select-all", this.#footer);
      all.type = "button";
      all.textContent = "Select all results";
      this.#status = make("div", "status", root);
      this.#status.setAttribute("aria-live", "polite");

      input.addEventListener("input", (e) => {
        e.stopPropagation(); // the box's own events are about results, not keys
        this.#typed();
      });
      input.addEventListener("keydown", (e) => this.#key(e));
      input.addEventListener("focus", () => this.#reopen());
      this.#clearButton.addEventListener("click", () => {
        this.clear();
        input.focus();
        this.#emit("clear", null);
      });
      // Clicks in the list must not take the focus from the input.
      this.#panel.addEventListener("mousedown", (e) => e.preventDefault());
      all.addEventListener("click", () => void this.#selectAll());
      root.addEventListener("focusout", (e) => {
        const next = (e as FocusEvent).relatedTarget;
        if (!(next instanceof Node) || !root.contains(next)) this.close();
      });
    }

    #emit(type: string, detail: unknown): void {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    #stop(): void {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#running?.abort();
      this.#running = undefined;
    }

    /** The view, if it can be asked anything. */
    #live(): SociogramView | undefined {
      const view = this.view;
      return view === undefined || view.destroyed ? undefined : view;
    }

    #typed(): void {
      this.#stop(); // what is listed stays usable until the new answer replaces it
      this.#clearButton.hidden = this.value === "";
      if (!this.#searchable()) return this.close();
      this.#timer = setTimeout(() => void this.#search(), this.#settings.debounceTime);
    }

    #searchable(): boolean {
      const value = this.value.trim();
      return value !== "" && Array.from(value).length >= this.#settings.minSearchLength;
    }

    #options(): SearchOptions {
      const { fields, match, caseSensitive } = this.#settings;
      return { ...(fields === undefined ? {} : { fields }), match, caseSensitive };
    }

    async #search(): Promise<void> {
      this.#stop();
      const view = this.#live();
      if (view === undefined || !this.isConnected || !this.#searchable()) return;
      const running = new AbortController();
      this.#running = running;
      const value = this.value;
      const version = view.dataVersion;
      const columns = resultColumns(this.#settings.resultFields);
      try {
        const result = await view.searchNodes(value, {
          ...this.#options(),
          ...(columns === undefined ? {} : { returnFields: columns.map(([name]) => name) }),
          limit: this.#settings.limit,
          signal: running.signal,
        });
        if (running.signal.aborted) return;
        this.#shown = { value, result, view, version };
        this.#render();
        this.#emit("results", { value, ...result });
      } catch (error) {
        if (running.signal.aborted) return;
        // Given up because the data changed: ask again. A destroyed view is left alone.
        if ((error as Error).name === "AbortError") {
          if (!view.destroyed) this.#timer = setTimeout(() => void this.#search(), this.#settings.debounceTime);
          return;
        }
        this.close();
        this.#emit("searcherror", error);
      }
    }

    #render(): void {
      const shown = this.#shown;
      if (shown === undefined) return;
      const { rows, totalCount } = shown.result;
      this.#active = -1;
      this.#input.removeAttribute("aria-activedescendant");
      this.#list.replaceChildren(
        ...rows.map((row, i) => {
          const item = resultItem(row, shown.value, `${this.#id}-${i}`, this.#settings);
          item.addEventListener("click", () => this.#pick(i));
          return item;
        }),
      );
      const { noResultsText, showFooter } = this.#settings;
      this.#empty.textContent = noResultsText;
      this.#empty.hidden = rows.length > 0 || noResultsText === null;
      this.#footer.hidden = !showFooter || rows.length === 0;
      this.#count.textContent = `${totalCount} result${totalCount === 1 ? "" : "s"}`;
      this.#status.textContent = rows.length === 0 ? (noResultsText ?? "") : this.#count.textContent;
      if (rows.length === 0 && noResultsText === null) return this.close();
      // Only for someone at the box: results must not pop up after they left.
      if (this.shadowRoot?.activeElement !== this.#input) return;
      this.#open();
      this.#fit();
      this.#list.scrollTop = 0;
    }

    /** As high as `maxVisibleItems` results, but no higher than the style allows or fits in the window. */
    #fit = (): void => {
      const { maxVisibleItems, openUpwards } = this.#settings;
      const items = this.#list.children;
      const wanted = items.length > maxVisibleItems ? (items[0] as HTMLElement).offsetHeight * maxVisibleItems : Infinity;
      // What can be seen: less than the window with an on-screen keyboard.
      const seen = window.visualViewport;
      const top = seen?.offsetTop ?? 0;
      const bottom = top + (seen?.height ?? window.innerHeight);
      const panel = this.#panel.getBoundingClientRect();
      const around = panel.height - this.#list.getBoundingClientRect().height; // footer and borders
      const room = (openUpwards ? panel.bottom - top : bottom - panel.top) - around - EDGE;
      const height = Math.min(wanted, Math.max(room, MIN_LIST_HEIGHT));
      this.#list.style.maxHeight = `min(${height}px, var(--sociogram-search-max-height, 420px))`;
    };

    #open(): void {
      this.#panel.hidden = false;
      window.visualViewport?.addEventListener("resize", this.#fit);
      this.#input.setAttribute("aria-expanded", "true");
    }

    #reopen(): void {
      if (this.#shown !== undefined && this.#shown.value === this.value) {
        this.#render();
      } else if (this.#searchable() && this.#timer === undefined) {
        void this.#search();
      }
    }

    #move(step: number): void {
      const items = this.#list.children;
      if (items.length === 0) return;
      items[this.#active]?.setAttribute("aria-selected", "false");
      this.#active = this.#active < 0 && step < 0 ? items.length - 1 : (this.#active + step + items.length) % items.length;
      const item = items[this.#active] as HTMLElement;
      item.setAttribute("aria-selected", "true");
      this.#input.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({ block: "nearest" });
    }

    #key(e: KeyboardEvent): void {
      if (e.isComposing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (this.#panel.hidden) this.#reopen();
        else this.#move(e.key === "ArrowDown" ? 1 : -1);
      } else if (e.key === "Escape") {
        if (!this.#panel.hidden) {
          e.stopPropagation();
          this.close();
        } else if (this.value !== "") {
          e.stopPropagation();
          this.clear();
          this.#emit("clear", null);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        void this.#enter();
      }
    }

    async #enter(): Promise<void> {
      const value = this.value;
      // Enter before the pause is over: search now.
      if (this.#shown?.value !== value) await this.#search();
      if (this.#shown?.value !== value || this.value !== value) return;
      const at = this.#active;
      this.#emit("enter", { value, rows: this.#shown.result.rows });
      if (at >= 0 && !this.#panel.hidden) this.#pick(at);
    }

    /** The answer being listed, if its node indices still hold; otherwise ask again. */
    #current(): { value: string; result: SearchResult; view: SociogramView } | undefined {
      const shown = this.#shown;
      if (shown === undefined || shown.view !== this.#live()) return undefined;
      if (shown.view.dataVersion === shown.version) return shown;
      this.#shown = undefined;
      void this.#search();
      return undefined;
    }

    #pick(at: number): void {
      if (this.#settings.disabled) return;
      const shown = this.#current();
      const row = shown?.result.rows[at];
      if (shown === undefined || row === undefined) return;
      this.#stop(); // a search still waiting would open the list again
      const { view } = shown;
      const { zoom, duration, focusOnSelect, selectNeighbors } = this.#settings;
      this.#input.value = titleOf(row, resultColumns(this.#settings.resultFields));
      this.#clearButton.hidden = false;
      this.#shown = undefined;
      this.close();
      try {
        const neighbors = selectNeighbors ? view.getNeighbors(row.index) : new Uint32Array(0);
        if (selectNeighbors) view.setSelection([row.index, ...neighbors]);
        if (zoom > 0) {
          if (neighbors.length > 0) view.fitViewToNodes([row.index, ...neighbors], { duration });
          else view.zoomToNode(row.index, { zoom, duration });
        }
        view.setFocusedNode(focusOnSelect ? row.index : null);
        this.#emit("select", { index: row.index, row, neighbors } satisfies SearchSelectDetail);
      } catch (error) {
        this.#emit("searcherror", error);
      }
    }

    async #selectAll(): Promise<void> {
      const shown = this.#current();
      if (shown === undefined || this.#settings.disabled) return;
      this.#stop();
      const running = new AbortController();
      this.#running = running;
      try {
        const indices = await shown.view.findNodes(shown.value, { ...this.#options(), signal: running.signal });
        if (running.signal.aborted) return;
        shown.view.setSelection(indices);
        if (this.#settings.zoom > 0 && indices.length > 0) shown.view.fitViewToNodes(indices, { duration: this.#settings.duration });
        this.close();
        this.#emit("selectall", { indices });
      } catch (error) {
        if (!running.signal.aborted && (error as Error).name !== "AbortError") this.#emit("searcherror", error);
      }
    }
  }

  customElements.define(tagName, SearchElement);
  return SearchElement;
}
