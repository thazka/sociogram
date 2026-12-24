"use client";

// React wrappers of the legends:
// `import { SociogramSizeLegend } from "sociogram/react/legend"`.

import { defineSociogramRangeColorLegend, defineSociogramSizeLegend, defineSociogramTypeColorLegend } from "./legend-element.js";
import { RANGE_DEFAULTS, SIZE_DEFAULTS, TYPE_DEFAULTS } from "./legend-settings.js";
import type { LegendClickDetail, LegendHoverDetail, LegendSelectDetail, RangeColorLegendSettings, SizeLegendSettings, TypeLegendSettings } from "./legend-settings.js";
import { wrap } from "./react-element.js";
import type { ElementProps } from "./react-element.js";

export type { LegendClickDetail, LegendHoverDetail, LegendItem, LegendSelectDetail } from "./legend-settings.js";

export interface LegendProps extends ElementProps {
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
  ["legendclick", "onClick"],
  ["legendhover", "onHover"],
  ["select", "onSelect"],
  ["minclick", "onMinClick"],
  ["maxclick", "onMaxClick"],
  ["showmoreclick", "onShowMoreClick"],
] as const;

const legend = <P extends LegendProps>(name: string, tag: string, define: () => unknown, defaults: object) => wrap<P>({ name, tag, define, defaults, events: EVENTS });

export const SociogramTypeColorLegend = legend<SociogramTypeColorLegendProps>("SociogramTypeColorLegend", "sociogram-type-color-legend", defineSociogramTypeColorLegend, TYPE_DEFAULTS);
export const SociogramRangeColorLegend = legend<SociogramRangeColorLegendProps>("SociogramRangeColorLegend", "sociogram-range-color-legend", defineSociogramRangeColorLegend, RANGE_DEFAULTS);
export const SociogramSizeLegend = legend<SociogramSizeLegendProps>("SociogramSizeLegend", "sociogram-size-legend", defineSociogramSizeLegend, SIZE_DEFAULTS);
