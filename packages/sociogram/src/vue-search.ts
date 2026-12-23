// Vue 3 wrapper of the search box:
// `import { SociogramSearch } from "sociogram/vue/search"`.
//
// The component renders one div and puts a `<sociogram-search>` in it in
// `onMounted`, so server rendering (Nuxt) touches nothing of the DOM.

import { defineComponent, h, onBeforeUnmount, onMounted, onUpdated, shallowRef, toRaw, watch } from "vue";
import type { PropType } from "vue";
import { defineSociogramSearch } from "./search-element.js";
import { DEFAULTS } from "./search-settings.js";
import type { SearchBoxSettings, SearchResultsDetail, SearchSelectDetail, SociogramSearchElement } from "./search-settings.js";
import type { SearchRow } from "./search.js";
import type { SociogramView } from "./view.js";

export type { SearchBoxSettings, SearchResultsDetail, SearchSelectDetail } from "./search-settings.js";

/** What a template `ref` to the component exposes. */
export interface SociogramSearchHandle {
  focus(): void;
  blur(): void;
  clear(): void;
  close(): void;
}

/** A setting, left to the element's default when not given. */
function setting<T>(type: unknown) {
  return { type: type as PropType<T>, default: undefined };
}

export const SociogramSearch = defineComponent({
  name: "SociogramSearch",
  props: {
    /** The view to search, as given by `@ready`. Keep it in a `shallowRef`. */
    view: setting<SociogramView>(Object),
    fields: setting<readonly string[]>(Array),
    resultFields: setting<SearchBoxSettings["resultFields"]>([Array, Object]),
    match: setting<SearchBoxSettings["match"]>(String),
    caseSensitive: setting<boolean>(Boolean),
    placeholder: setting<string>(String),
    minSearchLength: setting<number>(Number),
    debounceTime: setting<number>(Number),
    limit: setting<number>(Number),
    maxVisibleItems: setting<number>(Number),
    highlightMatch: setting<boolean>(Boolean),
    truncateLength: setting<number>(Number),
    zoom: setting<number>(Number),
    duration: setting<number>(Number),
    focusOnSelect: setting<boolean>(Boolean),
    selectNeighbors: setting<boolean>(Boolean),
    noResultsText: setting<string | null>(String),
    showFooter: setting<boolean>(Boolean),
    openUpwards: setting<boolean>(Boolean),
    disabled: setting<boolean>(Boolean),
    renderResult: setting<SearchBoxSettings["renderResult"]>(Function),
  },
  emits: {
    results: (_detail: SearchResultsDetail) => true,
    select: (_detail: SearchSelectDetail) => true,
    enter: (_detail: { value: string; rows: SearchRow[] }) => true,
    selectAll: (_detail: { indices: Uint32Array }) => true,
    clear: () => true,
    searchError: (_error: Error) => true,
  },
  setup(props, { emit, expose }) {
    const host = shallowRef<HTMLElement | null>(null);
    let box: SociogramSearchElement | undefined;

    const apply = (): void => {
      if (box === undefined) return;
      const out = box as unknown as Record<string, unknown>;
      for (const name of Object.keys(DEFAULTS) as (keyof SearchBoxSettings)[]) {
        const value = props[name];
        // Vue's proxies hide an object's private fields and identity.
        out[name] = typeof value === "object" && value !== null ? toRaw(value) : value;
      }
      box.view = props.view === undefined ? undefined : toRaw(props.view);
    };

    onMounted(() => {
      defineSociogramSearch();
      box = document.createElement("sociogram-search");
      const on = (type: string, handler: (detail: never) => void) =>
        box!.addEventListener(type, (e) => handler((e as CustomEvent).detail as never));
      on("results", (detail: SearchResultsDetail) => emit("results", detail));
      on("select", (detail: SearchSelectDetail) => emit("select", detail));
      on("enter", (detail: { value: string; rows: SearchRow[] }) => emit("enter", detail));
      on("selectall", (detail: { indices: Uint32Array }) => emit("selectAll", detail));
      on("clear", () => emit("clear"));
      on("searcherror", (error: Error) => emit("searchError", error));
      apply();
      host.value?.appendChild(box);
    });
    onBeforeUnmount(() => {
      box?.remove(); // gives its search up
      box = undefined;
    });
    watch(() => Object.values(props), apply);
    onUpdated(apply);

    expose({
      focus: (): void => box?.focus(),
      blur: (): void => box?.blur(),
      clear: (): void => box?.clear(),
      close: (): void => box?.close(),
    });

    return () => h("div", { ref: host });
  },
});
