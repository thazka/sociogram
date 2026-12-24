// What the Vue 3 wrappers of the elements share: one div that gets the element
// in `onMounted`, so server rendering (Nuxt) touches nothing of the DOM.

import { defineComponent, h, onBeforeUnmount, onMounted, onUpdated, shallowRef, toRaw, watch } from "vue";
import type { DefineComponent } from "vue";
import type { SociogramView } from "./view.js";

export interface Wrapped {
  name: string;
  tag: string;
  define: () => unknown;
  /** The element's settings: each is a prop of the component. */
  defaults: object;
  /** `[event of the element, event of the component]`. */
  events: readonly (readonly [string, string])[];
  /** Methods of the element a template `ref` gives. */
  methods?: readonly string[];
}

export function wrap<P>(wrapped: Wrapped): DefineComponent<P> {
  const { name, tag, define, defaults, events, methods = [] } = wrapped;
  const keys = Object.keys(defaults);
  const props: Record<string, object> = { view: { type: Object, default: undefined }, hidden: { type: Boolean, default: false } };
  for (const [key, value] of Object.entries(defaults)) {
    // `Boolean` lets a bare attribute mean true; everything else is taken as it is.
    props[key] = { type: typeof value === "boolean" ? Boolean : null, default: undefined };
  }
  return defineComponent({
    name,
    props,
    emits: events.map(([, emitted]) => emitted),
    setup(given: Record<string, unknown>, { emit, expose }) {
      const host = shallowRef<HTMLElement | null>(null);
      let element: HTMLElement | undefined;

      const apply = (): void => {
        if (element === undefined) return;
        const out = element as unknown as Record<string, unknown>;
        for (const key of keys) {
          const value = given[key];
          // Vue's proxies hide an object's private fields and identity.
          out[key] = typeof value === "object" && value !== null ? toRaw(value) : value;
        }
        element.hidden = given["hidden"] === true;
        out["view"] = given["view"] === undefined ? undefined : toRaw(given["view"] as SociogramView);
      };

      onMounted(() => {
        define();
        element = document.createElement(tag);
        for (const [type, emitted] of events) {
          element.addEventListener(type, (e) => emit(emitted, (e as CustomEvent).detail));
        }
        apply();
        host.value?.appendChild(element);
      });
      onBeforeUnmount(() => {
        element?.remove(); // lets go of what it did to the view
        element = undefined;
      });
      watch(() => Object.values(given), apply);
      onUpdated(apply);

      expose(Object.fromEntries(methods.map((method) => [method, (...args: unknown[]) => (element as unknown as Record<string, (...a: unknown[]) => unknown> | undefined)?.[method]?.(...args)])));

      return () => h("div", { ref: host });
    },
  }) as unknown as DefineComponent<P>;
}
