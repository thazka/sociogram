"use client";

// React wrappers of the legends:
// `import { SociogramSizeLegend } from "sociogram/react/legend"`.
//
// Each component renders one div and puts its element in it once in the
// browser, so server rendering (Next.js) touches nothing of the DOM, and React
// 18 and 19 behave the same.

import { createElement, useEffect, useRef } from "react";
import type { CSSProperties, FunctionComponent } from "react";
import { defineSociogramRangeColorLegend, defineSociogramSizeLegend, defineSociogramTypeColorLegend } from "./legend-element.js";
import { RANGE_DEFAULTS, SIZE_DEFAULTS, TYPE_DEFAULTS } from "./legend-settings.js";
import type { LegendClickDetail, LegendElement, LegendHoverDetail, LegendSelectDetail, RangeColorLegendSettings, SizeLegendSettings, TypeLegendSettings } from "./legend-settings.js";
import type { SociogramView } from "./view.js";

export type { LegendClickDetail, LegendHoverDetail, LegendItem, LegendSelectDetail } from "./legend-settings.js";

export interface LegendProps {
  /** The view to describe, as given by `onReady` of `<Sociogram>`. */
  view?: SociogramView | undefined;
  hidden?: boolean;
  onClick?: (detail: LegendClickDetail) => void;
  onHover?: (detail: LegendHoverDetail) => void;
  onSelect?: (detail: LegendSelectDetail) => void;
  className?: string;
  style?: CSSProperties;
}

export interface ScaleLegendProps extends LegendProps {
  onMinClick?: (detail: LegendClickDetail) => void;
  onMaxClick?: (detail: LegendClickDetail) => void;
}

export type SociogramTypeColorLegendProps = Partial<TypeLegendSettings> & LegendProps & { onShowMoreClick?: (detail: { expanded: boolean }) => void };
export type SociogramRangeColorLegendProps = Partial<RangeColorLegendSettings> & ScaleLegendProps;
export type SociogramSizeLegendProps = Partial<SizeLegendSettings> & ScaleLegendProps;

const EVENTS = [
  ["legendclick", "onClick"],
  ["legendhover", "onHover"],
  ["select", "onSelect"],
  ["minclick", "onMinClick"],
  ["maxclick", "onMaxClick"],
  ["showmoreclick", "onShowMoreClick"],
] as const;

function legend<P extends LegendProps>(name: string, tag: string, define: () => unknown, defaults: object): FunctionComponent<P> {
  const Legend: FunctionComponent<P> = (props) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const elementRef = useRef<LegendElement | null>(null);
    // The latest props, read when something happens, so new closures change nothing.
    const latest = useRef(props);
    latest.current = props;

    const apply = (element: LegendElement) => {
      const given = latest.current as unknown as Record<string, unknown>;
      const out = element as unknown as Record<string, unknown>;
      // The element ignores what has not changed.
      for (const key of Object.keys(defaults)) out[key] = given[key];
      element.hidden = latest.current.hidden === true;
      element.view = latest.current.view;
    };

    useEffect(() => {
      const host = hostRef.current;
      if (host === null) return;
      define();
      const element = document.createElement(tag) as LegendElement;
      for (const [type, prop] of EVENTS) {
        element.addEventListener(type, (e) => (latest.current as unknown as Record<string, ((detail: unknown) => void) | undefined>)[prop]?.((e as CustomEvent).detail));
      }
      apply(element);
      host.appendChild(element);
      elementRef.current = element;
      return () => {
        element.remove(); // lets its selection go
        elementRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (elementRef.current !== null) apply(elementRef.current);
    });

    return createElement("div", { ref: hostRef, className: props.className, style: props.style });
  };
  Legend.displayName = name;
  return Legend;
}

export const SociogramTypeColorLegend = legend<SociogramTypeColorLegendProps>("SociogramTypeColorLegend", "sociogram-type-color-legend", defineSociogramTypeColorLegend, TYPE_DEFAULTS);
export const SociogramRangeColorLegend = legend<SociogramRangeColorLegendProps>("SociogramRangeColorLegend", "sociogram-range-color-legend", defineSociogramRangeColorLegend, RANGE_DEFAULTS);
export const SociogramSizeLegend = legend<SociogramSizeLegendProps>("SociogramSizeLegend", "sociogram-size-legend", defineSociogramSizeLegend, SIZE_DEFAULTS);
