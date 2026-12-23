// Vue 3 wrappers of the legends:
// `import { SociogramSizeLegend } from "sociogram/vue/legend"`.
//
// Each component renders one div and puts its element in it in `onMounted`, so
// server rendering (Nuxt) touches nothing of the DOM.

import { defineComponent, h, onBeforeUnmount, onMounted, onUpdated, shallowRef, toRaw, watch } from "vue";
import type { DefineComponent } from "vue";
import { defineSociogramRangeColorLegend, defineSociogramSizeLegend, defineSociogramTypeColorLegend } from "./legend-element.js";
import { RANGE_DEFAULTS, SIZE_DEFAULTS, TYPE_DEFAULTS } from "./legend-settings.js";
import type { LegendClickDetail, LegendElement, LegendHoverDetail, LegendSelectDetail, RangeColorLegendSettings, SizeLegendSettings, TypeLegendSettings } from "./legend-settings.js";
import type { SociogramView } from "./view.js";

export type { LegendClickDetail, LegendHoverDetail, LegendItem, LegendSelectDetail } from "./legend-settings.js";

export interface LegendProps {
  /** The view to describe, as given by `@ready`. Keep it in a `shallowRef`. */
  view?: SociogramView | undefined;
  hidden?: boolean;
  onClick?: (detail: LegendClickDetail) => void;
  onHover?: (detail: LegendHoverDetail) => void;
  onSelect?: (detail: LegendSelectDetail) => void;
}

export interface ScaleLegendProps extends LegendProps {
  onMinClick?: (detail: LegendClickDetail) => void;
  onMaxClick?: (detail: LegendClickDetail) => void;
}

export type SociogramTypeColorLegendProps = Partial<TypeLegendSettings> & LegendProps & { onShowMoreClick?: (detail: { expanded: boolean }) => void };
export type SociogramRangeColorLegendProps = Partial<RangeColorLegendSettings> & ScaleLegendProps;
export type SociogramSizeLegendProps = Partial<SizeLegendSettings> & ScaleLegendProps;

const EVENTS = [
  ["legendclick", "click"],
  ["legendhover", "hover"],
  ["select", "select"],
  ["minclick", "minClick"],
  ["maxclick", "maxClick"],
  ["showmoreclick", "showMoreClick"],
] as const;

function legend<P>(name: string, tag: string, define: () => unknown, defaults: object): DefineComponent<P> {
  const keys = Object.keys(defaults);
  const props: Record<string, object> = { view: { type: Object, default: undefined }, hidden: { type: Boolean, default: false } };
  for (const [key, value] of Object.entries(defaults)) {
    // `Boolean` lets a bare attribute mean true; everything else is taken as it is.
    props[key] = { type: typeof value === "boolean" ? Boolean : null, default: undefined };
  }
  return defineComponent({
    name,
    props,
    emits: EVENTS.map(([, emitted]) => emitted),
    setup(given: Record<string, unknown>, { emit }) {
      const host = shallowRef<HTMLElement | null>(null);
      let element: LegendElement | undefined;

      const apply = (): void => {
        if (element === undefined) return;
        const out = element as unknown as Record<string, unknown>;
        for (const key of keys) {
          const value = given[key];
          // Vue's proxies hide an object's private fields and identity.
          out[key] = typeof value === "object" && value !== null ? toRaw(value) : value;
        }
        element.hidden = given["hidden"] === true;
        element.view = given["view"] === undefined ? undefined : toRaw(given["view"] as SociogramView);
      };

      onMounted(() => {
        define();
        element = document.createElement(tag) as LegendElement;
        for (const [type, emitted] of EVENTS) {
          element.addEventListener(type, (e) => emit(emitted, (e as CustomEvent).detail));
        }
        apply();
        host.value?.appendChild(element);
      });
      onBeforeUnmount(() => {
        element?.remove(); // lets its selection go
        element = undefined;
      });
      watch(() => Object.values(given), apply);
      onUpdated(apply);

      return () => h("div", { ref: host });
    },
  }) as unknown as DefineComponent<P>;
}

export const SociogramTypeColorLegend = legend<SociogramTypeColorLegendProps>("SociogramTypeColorLegend", "sociogram-type-color-legend", defineSociogramTypeColorLegend, TYPE_DEFAULTS);
export const SociogramRangeColorLegend = legend<SociogramRangeColorLegendProps>("SociogramRangeColorLegend", "sociogram-range-color-legend", defineSociogramRangeColorLegend, RANGE_DEFAULTS);
export const SociogramSizeLegend = legend<SociogramSizeLegendProps>("SociogramSizeLegend", "sociogram-size-legend", defineSociogramSizeLegend, SIZE_DEFAULTS);
