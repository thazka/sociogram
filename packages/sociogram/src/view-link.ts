// How an element finds the view it works on: given as `view`, or named by
// `for`, and followed when the view element becomes ready.

import type { SociogramView } from "./view.js";

export class ViewLink {
  #given: SociogramView | undefined;
  #heard: SociogramView | undefined;
  #unlisten: Array<() => void> = [];
  /** Where the view element named by `for` is waited for. */
  #root: Node | undefined;
  readonly #host: HTMLElement;
  readonly #listen: (view: SociogramView) => Array<() => void>;
  readonly #changed: () => void;
  // It may not be in the page yet: `ready` does not bubble, so it is caught on the way down.
  readonly #ready = (e: Event): void => {
    if ((e.target as Element).id === this.#host.getAttribute("for")) this.connect();
  };

  constructor(host: HTMLElement, listen: (view: SociogramView) => Array<() => void>, changed: () => void) {
    this.#host = host;
    this.#listen = listen;
    this.#changed = changed;
  }

  /** The view asked for, ready or not. */
  get view(): SociogramView | undefined {
    const id = this.#host.getAttribute("for");
    if (this.#given !== undefined || id === null) return this.#given;
    const root = this.#host.getRootNode() as Document | ShadowRoot;
    return (root.getElementById?.(id) as { view?: SociogramView } | null)?.view;
  }

  set view(view: SociogramView | undefined) {
    this.#given = view;
    if (this.#host.isConnected) this.connect();
  }

  /** Whether `view` is another one than the one set. */
  differs(view: SociogramView | undefined): boolean {
    return view !== this.#given;
  }

  /** The view listened to, if it can be asked anything. */
  get live(): SociogramView | undefined {
    return this.#heard === undefined || this.#heard.destroyed ? undefined : this.#heard;
  }

  /** Listen to the view there is now, and tell the element. */
  connect(): void {
    const root = this.#host.getAttribute("for") === null || this.#given !== undefined ? undefined : this.#host.getRootNode();
    const found = this.view;
    const view = found === undefined || found.destroyed ? undefined : found;
    if (view !== this.#heard || root !== this.#root) {
      this.forget();
      this.#root = root;
      root?.addEventListener("ready", this.#ready, true);
      this.#heard = view;
      if (view !== undefined) this.#unlisten = this.#listen(view);
    }
    this.#changed();
  }

  forget(): void {
    for (const undo of this.#unlisten.splice(0)) undo();
    this.#heard = undefined;
    this.#root?.removeEventListener("ready", this.#ready, true);
    this.#root = undefined;
  }
}

/** A framework may have assigned properties before the class was registered. */
export function upgradeProperties(element: HTMLElement, names: readonly string[]): void {
  for (const name of names) {
    if (!Object.hasOwn(element, name)) continue;
    const own = element as unknown as Record<string, unknown>;
    const value = own[name];
    delete own[name];
    own[name] = value;
  }
}
