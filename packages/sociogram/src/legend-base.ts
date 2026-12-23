// What the three legend elements share: finding the view, reading its legend
// again when the style changes, selecting on click, and letting go on removal.

import type { LegendChannel, LegendData, LegendPick } from "./legend-data.js";
import { formatValue } from "./legend-data.js";
import type { LegendClickDetail, LegendCommonSettings, LegendHoverDetail, LegendSelectDetail } from "./legend-settings.js";
import { sameSetting } from "./search-settings.js";
import { LEGEND_STYLE } from "./legend-style.js";
import type { SociogramView } from "./view.js";

/** What a legend draws with. */
export interface LegendContext<S> {
  settings: Readonly<S>;
  data: LegendData;
  format(value: number | string): string;
  /** A button for a pick: pressed state, events and selection are handled. */
  button(className: string, pick: LegendPick): HTMLButtonElement;
  /** A button of the legend itself (show more). */
  control(className: string, id: string, run: () => void): HTMLButtonElement;
  element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent?: Node): HTMLElementTagNameMap[K];
  /** Change a setting from inside (show more). */
  set<K extends keyof S>(name: K, value: S[K]): void;
  emit(type: string, detail: unknown): void;
  /** Clear a selection this legend made. */
  release(): void;
}

export interface LegendKind<S extends LegendCommonSettings> {
  defaults: S;
  nodes: LegendChannel;
  links: LegendChannel;
  /** The legend's body, or `undefined` when the data has nothing for it. */
  render(context: LegendContext<S>): Node | undefined;
}

const idOf = (pick: LegendPick): string => ("end" in pick ? `end:${pick.end}` : `category:${pick.category}`);

export function defineLegend<S extends LegendCommonSettings>(tagName: string, kind: LegendKind<S>): CustomElementConstructor {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") {
    throw new Error("legend elements must be defined in a browser");
  }
  const existing = customElements.get(tagName);
  if (existing !== undefined) return existing;
  const names = Object.keys(kind.defaults) as (keyof S & string)[];

  class LegendElementClass extends HTMLElement {
    #settings: S = { ...kind.defaults };
    #view: SociogramView | undefined;
    /** The view listened to, and how to stop. */
    #heard: SociogramView | undefined;
    #unlisten: Array<() => void> = [];
    /** Where the view element named by `for` is waited for. */
    #root: Node | undefined;
    // It may not be in the page yet: `ready` does not bubble, so it is caught on the way down.
    readonly #ready = (e: Event): void => {
      if ((e.target as Element).id === this.getAttribute("for")) this.#connect();
    };
    #body: HTMLDivElement;
    #pending = false;
    /** The pick whose selection is on screen, made by a click here. */
    #active: { pick: LegendPick; view: SociogramView } | undefined;
    #selecting = false;

    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = LEGEND_STYLE;
      this.#body = document.createElement("div");
      this.#body.setAttribute("part", "legend");
      root.append(style, this.#body);
    }

    static get observedAttributes(): string[] {
      return ["for"];
    }

    attributeChangedCallback(): void {
      if (this.isConnected) this.#connect();
    }

    connectedCallback(): void {
      // A framework may have assigned properties before the class was registered.
      for (const name of ["view", ...names]) {
        if (!Object.hasOwn(this, name)) continue;
        const own = this as unknown as Record<string, unknown>;
        const value = own[name];
        delete own[name];
        own[name] = value;
      }
      this.#connect();
    }

    disconnectedCallback(): void {
      // Moving the element disconnects and connects it at once: wait and see.
      queueMicrotask(() => {
        if (this.isConnected) return;
        if (!this.#settings.preserveSelectionOnUnmount) this.#release(false);
        this.#forget();
      });
    }

    get view(): SociogramView | undefined {
      const id = this.getAttribute("for");
      if (this.#view !== undefined || id === null) return this.#view;
      return (this.#find(id) as { view?: SociogramView } | null)?.view;
    }
    set view(view: SociogramView | undefined) {
      if (view === this.#view) return;
      this.#release(false);
      this.#view = view;
      if (this.isConnected) this.#connect();
    }

    refresh(): void {
      this.#connect();
    }

    #find(id: string): Element | null {
      const root = this.getRootNode() as Document | ShadowRoot;
      return root.getElementById?.(id) ?? null;
    }

    #forget(): void {
      for (const undo of this.#unlisten.splice(0)) undo();
      this.#heard = undefined;
      this.#root?.removeEventListener("ready", this.#ready, true);
      this.#root = undefined;
    }

    /** Listen to the view there is now, and draw. */
    #connect(): void {
      const root = this.getAttribute("for") === null || this.#view !== undefined ? undefined : this.getRootNode();
      const found = this.view;
      const view = found === undefined || found.destroyed ? undefined : found;
      if (view !== this.#heard || root !== this.#root) {
        this.#forget();
        this.#root = root;
        root?.addEventListener("ready", this.#ready, true);
        this.#heard = view;
        if (view !== undefined) {
          this.#unlisten = [
            view.on("styleChange", () => this.#schedule()),
            view.on("selectionChange", () => {
              if (this.#selecting || this.#active === undefined) return;
              this.#active = undefined; // the selection is someone else's now
              this.#press();
            }),
          ];
        }
      }
      this.#schedule();
    }

    #schedule(): void {
      if (this.#pending) return;
      this.#pending = true;
      queueMicrotask(() => {
        this.#pending = false;
        if (this.isConnected) this.#render();
      });
    }

    #set<K extends keyof S & string>(name: K, value: S[K]): void {
      // `null` means something only for `noDataMessage`.
      const next = value === undefined || (value === null && name !== "noDataMessage") ? kind.defaults[name] : value;
      if (sameSetting(this.#settings[name], next)) return;
      // The other channel's selection does not carry over.
      if (name === "useLinksData") this.#release(false);
      this.#settings[name] = next;
      if (this.isConnected) this.#schedule();
    }

    static {
      for (const name of names) {
        Object.defineProperty(LegendElementClass.prototype, name, {
          get(this: LegendElementClass) {
            return this.#settings[name];
          },
          set(this: LegendElementClass, value) {
            this.#set(name, value);
          },
          enumerable: true,
          configurable: true,
        });
      }
    }

    get #channel(): LegendChannel {
      return this.#settings.useLinksData ? kind.links : kind.nodes;
    }

    #emit(type: string, detail: unknown): void {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    #render(): void {
      const view = this.#heard;
      const settings = this.#settings;
      const channel = this.#channel;
      const data: LegendData = view === undefined || view.destroyed ? { type: "none" } : view.getLegend(channel);
      const focused = (this.shadowRoot?.activeElement as HTMLElement | null)?.dataset["id"];
      const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent?: Node): HTMLElementTagNameMap[K] => {
        const made = document.createElement(tag);
        made.className = className;
        made.setAttribute("part", className.split(" ")[0] as string);
        parent?.appendChild(made);
        return made;
      };
      const control = (className: string, id: string, run: () => void): HTMLButtonElement => {
        const made = element("button", className);
        made.type = "button";
        made.dataset["id"] = id;
        made.disabled = !settings.enableEvents;
        made.addEventListener("click", run);
        return made;
      };
      const content = kind.render({
        settings,
        data,
        format: (value) => settings.labelFormatter?.(value) ?? (typeof value === "number" ? formatValue(value) : value),
        element,
        control,
        button: (className, pick) => {
          const id = idOf(pick);
          const made = control(className, id, () => this.#click(pick));
          made.dataset["pick"] = id;
          made.setAttribute("aria-pressed", String(this.#activeId() === id));
          made.addEventListener("pointerenter", () => this.#hover(pick));
          made.addEventListener("pointerleave", () => this.#hover(null));
          return made;
        },
        set: (name, value) => this.#set(name as keyof S & string, value as S[keyof S & string]),
        emit: (type, detail) => this.#emit(type, detail),
        release: () => this.#release(true),
      });
      const title = settings.labelResolver?.(channel) ?? settings.label;
      const parts: Node[] = [];
      if (title !== undefined && title !== "") {
        const made = element("div", "title");
        made.textContent = title;
        parts.push(made);
      }
      if (content !== undefined) parts.push(content);
      else if (settings.noDataMessage !== null) {
        const made = element("div", "empty");
        made.textContent = settings.noDataMessage;
        parts.push(made);
      }
      // The same picture stays: replacing it would tell a resting pointer it
      // entered again, and a host that renders on hover would never stop.
      const shown = this.#body.children;
      if (shown.length === parts.length && parts.every((part, i) => part.isEqualNode(shown[i] as Node))) return;
      this.#body.replaceChildren(...parts);
      if (focused !== undefined) {
        Array.from(this.#body.querySelectorAll("button"))
          .find((b) => b.dataset["id"] === focused)
          ?.focus();
      }
    }

    #activeId(): string | undefined {
      return this.#active === undefined ? undefined : idOf(this.#active.pick);
    }

    #press(): void {
      const active = this.#activeId();
      for (const button of this.#body.querySelectorAll<HTMLButtonElement>("button[data-pick]")) {
        button.setAttribute("aria-pressed", String(button.dataset["pick"] === active));
      }
    }

    #hover(pick: LegendPick | null): void {
      if (this.#settings.enableEvents) this.#emit("legendhover", { pick } satisfies LegendHoverDetail);
    }

    #click(pick: LegendPick): void {
      const view = this.#heard;
      if (!this.#settings.enableEvents || view === undefined || view.destroyed) return;
      this.#emit("legendclick", { pick } satisfies LegendClickDetail);
      if ("end" in pick) this.#emit(`${pick.end}click`, { pick } satisfies LegendClickDetail);
      // A listener may have destroyed the view.
      if (!this.#settings.selectOnClick || view.destroyed) return;
      if (this.#active !== undefined && idOf(this.#active.pick) === idOf(pick)) return this.#release(true);
      const nodes = view.getLegendNodes(this.#channel, pick);
      this.#active = { pick, view };
      this.#select(view, nodes);
      this.#press();
      this.#emit("select", { pick, nodes } satisfies LegendSelectDetail);
    }

    #select(view: SociogramView, nodes: Uint32Array): void {
      this.#selecting = true;
      try {
        view.setSelection(nodes);
      } finally {
        this.#selecting = false;
      }
    }

    #release(tell: boolean): void {
      const active = this.#active;
      if (active === undefined) return;
      this.#active = undefined;
      if (!active.view.destroyed) this.#select(active.view, new Uint32Array(0));
      this.#press();
      if (tell) this.#emit("select", { pick: null, nodes: new Uint32Array(0) } satisfies LegendSelectDetail);
    }
  }

  customElements.define(tagName, LegendElementClass);
  return LegendElementClass;
}
