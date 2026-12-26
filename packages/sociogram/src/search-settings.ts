// The settings and event details of `<sociogram-search>`.

import type { SearchMatch, SearchResult, SearchRow } from "./search.js";
import type { SociogramView } from "./view.js";

export interface SearchSelectDetail {
  index: number;
  row: SearchRow;
  /** The linked nodes selected with it (empty unless `selectNeighbors`). */
  neighbors: Uint32Array;
}

export interface SearchResultsDetail extends SearchResult {
  value: string;
}

/** The settings of the box. All may be changed at any time. */
export interface SearchBoxSettings {
  /** Columns to search. Default: all of them. */
  fields: readonly string[] | undefined;
  /** Columns each result shows, in order; as `{ column: title }` they get titles. Default: the label. */
  resultFields: readonly string[] | Readonly<Record<string, string>> | undefined;
  match: SearchMatch;
  caseSensitive: boolean;
  placeholder: string;
  /** Fewest characters that start a search. */
  minSearchLength: number;
  /** Milliseconds after the last key before searching. */
  debounceTime: number;
  /** Most results listed. */
  limit: number;
  /** Results visible before the list scrolls; fewer when they are higher than `--sociogram-search-max-height` or the window. */
  maxVisibleItems: number;
  highlightMatch: boolean;
  /** Characters shown on each side of a match; `0` shows everything. */
  truncateLength: number;
  /** Zoom when a result is picked; `0` leaves the camera alone. */
  zoom: number;
  /** Milliseconds of the camera move. */
  duration: number;
  focusOnSelect: boolean;
  /** Also select the nodes linked to the picked one, and show them all. */
  selectNeighbors: boolean;
  /** `null` shows nothing. */
  noResultsText: string | null;
  /** A line below the list with the number of matches and "Select all results". */
  showFooter: boolean;
  openUpwards: boolean;
  disabled: boolean;
  /** Draw a result yourself; a string is shown as text. */
  renderResult: ((row: SearchRow, query: string) => Node | string) | undefined;
}

export interface SociogramSearchElement extends HTMLElement, SearchBoxSettings {
  view: SociogramView | undefined;
  /** What is typed. */
  value: string;
  /** Empty the input and close the list. */
  clear(): void;
  /** Close the list. */
  close(): void;
}

export const DEFAULTS: SearchBoxSettings = {
  fields: undefined,
  resultFields: undefined,
  match: "contains",
  caseSensitive: false,
  placeholder: "Search...",
  minSearchLength: 2,
  debounceTime: 300,
  limit: 50,
  maxVisibleItems: 10,
  highlightMatch: true,
  truncateLength: 50,
  zoom: 3,
  duration: 250,
  focusOnSelect: true,
  selectNeighbors: false,
  noResultsText: "No results found",
  showFooter: false,
  openUpwards: false,
  disabled: false,
  renderResult: undefined,
};

/** Whether a setting is worth applying again: lists and title maps compare by content, in order. */
export function sameSetting(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a);
  const right = Object.entries(b);
  return left.length === right.length && left.every(([key, value], i) => key === right[i]?.[0] && Object.is(value, right[i]?.[1]));
}
