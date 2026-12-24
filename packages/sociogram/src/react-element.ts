"use client";

// What the React wrappers of the elements share: one div that gets the element
// once in the browser, so server rendering (Next.js) touches nothing of the
// DOM, and React 18 and 19 behave the same.

import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { CSSProperties, ForwardRefExoticComponent, PropsWithoutRef, RefAttributes } from "react";
import type { SociogramView } from "./view.js";

export interface ElementProps {
  /** The view to work on, as given by `onReady` of `<Sociogram>`. */
  view?: SociogramView | undefined;
  hidden?: boolean;
  className?: string;
  style?: CSSProperties;
}

export interface Wrapped {
  name: string;
  tag: string;
  define: () => unknown;
  /** The element's settings: each is a prop of the component. */
  defaults: object;
  /** `[event of the element, prop of the component]`. */
  events: readonly (readonly [string, string])[];
  /** Methods of the element the `ref` gives. */
  methods?: readonly string[];
}

export function wrap<P extends ElementProps, H = never>(wrapped: Wrapped): ForwardRefExoticComponent<PropsWithoutRef<P> & RefAttributes<H>> {
  const { name, tag, define, defaults, events, methods = [] } = wrapped;
  const Component = forwardRef<H, P>((props, ref) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const elementRef = useRef<HTMLElement | null>(null);
    // The latest props, read when something happens, so new closures change nothing.
    const latest = useRef(props as P);
    latest.current = props as P;

    const apply = (element: HTMLElement) => {
      const given = latest.current as unknown as Record<string, unknown>;
      const out = element as unknown as Record<string, unknown>;
      // The element ignores what has not changed.
      for (const key of Object.keys(defaults)) out[key] = given[key];
      element.hidden = latest.current.hidden === true;
      out["view"] = latest.current.view;
    };

    useEffect(() => {
      const host = hostRef.current;
      if (host === null) return;
      define();
      const element = document.createElement(tag);
      for (const [type, prop] of events) {
        element.addEventListener(type, (e) => (latest.current as unknown as Record<string, ((detail: unknown) => void) | undefined>)[prop]?.((e as CustomEvent).detail));
      }
      apply(element);
      host.appendChild(element);
      elementRef.current = element;
      return () => {
        element.remove(); // lets go of what it did to the view
        elementRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (elementRef.current !== null) apply(elementRef.current);
    });

    useImperativeHandle(
      ref,
      () => Object.fromEntries(methods.map((method) => [method, (...args: unknown[]) => (elementRef.current as unknown as Record<string, (...a: unknown[]) => unknown> | null)?.[method]?.(...args)])) as H,
      [],
    );

    return createElement("div", { ref: hostRef, className: props.className, style: props.style });
  });
  Component.displayName = name;
  return Component as unknown as ForwardRefExoticComponent<PropsWithoutRef<P> & RefAttributes<H>>;
}
