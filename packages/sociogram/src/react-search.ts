"use client";

// React wrapper of the search box:
// `import { SociogramSearch } from "sociogram/react/search"`.
//
// The component renders one div and puts a `<sociogram-search>` in it once in
// the browser, so server rendering (Next.js) touches nothing of the DOM, and
// React 18 and 19 behave the same.

import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { CSSProperties } from "react";
import { defineSociogramSearch } from "./search-element.js";
import { DEFAULTS } from "./search-settings.js";
import type { SearchBoxSettings, SearchResultsDetail, SearchSelectDetail, SociogramSearchElement } from "./search-settings.js";
import type { SearchRow } from "./search.js";
import type { SociogramView } from "./view.js";

export type { SearchBoxSettings, SearchResultsDetail, SearchSelectDetail } from "./search-settings.js";

export interface SociogramSearchProps extends Partial<SearchBoxSettings> {
  /** The view to search, as given by `onReady` of `<Sociogram>`. */
  view?: SociogramView | undefined;
  onResults?: (detail: SearchResultsDetail) => void;
  onSelect?: (detail: SearchSelectDetail) => void;
  onEnter?: (detail: { value: string; rows: SearchRow[] }) => void;
  onSelectAll?: (detail: { indices: Uint32Array }) => void;
  onClear?: () => void;
  onSearchError?: (error: Error) => void;
  className?: string;
  style?: CSSProperties;
}

/** Imperative handle, available through `ref`. */
export interface SociogramSearchHandle {
  focus(): void;
  blur(): void;
  clear(): void;
  close(): void;
}

const EVENTS = [
  ["results", "onResults"],
  ["select", "onSelect"],
  ["enter", "onEnter"],
  ["selectall", "onSelectAll"],
  ["clear", "onClear"],
  ["searcherror", "onSearchError"],
] as const;

export const SociogramSearch = forwardRef<SociogramSearchHandle, SociogramSearchProps>(function SociogramSearch(props, ref) {
  const hostRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<SociogramSearchElement | null>(null);
  // The latest props, read when something happens, so new closures change nothing.
  const latest = useRef(props);
  latest.current = props;
  // One function for the element, whatever function the props hold at the time.
  const render = useRef((row: SearchRow, query: string) => latest.current.renderResult!(row, query));

  const apply = (box: SociogramSearchElement) => {
    const given = latest.current;
    const out = box as unknown as Record<string, unknown>;
    for (const name of Object.keys(DEFAULTS) as (keyof SearchBoxSettings)[]) {
      if (name === "renderResult") box.renderResult = given.renderResult === undefined ? undefined : render.current;
      else out[name] = given[name]; // the element ignores what has not changed
    }
    box.view = given.view;
  };

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    defineSociogramSearch();
    const box = document.createElement("sociogram-search");
    for (const [type, prop] of EVENTS) {
      box.addEventListener(type, (e) => (latest.current[prop] as ((detail: unknown) => void) | undefined)?.((e as CustomEvent).detail));
    }
    apply(box);
    host.appendChild(box);
    boxRef.current = box;
    return () => {
      box.remove(); // gives its search up
      boxRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (boxRef.current !== null) apply(boxRef.current);
  });

  useImperativeHandle(
    ref,
    () => ({
      focus: () => boxRef.current?.focus(),
      blur: () => boxRef.current?.blur(),
      clear: () => boxRef.current?.clear(),
      close: () => boxRef.current?.close(),
    }),
    [],
  );

  return createElement("div", { ref: hostRef, className: props.className, style: props.style });
});
