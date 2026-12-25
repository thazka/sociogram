// Server rendering must never touch the browser: no window, no navigator, no
// HTMLElement, no WebAssembly engine. These run in plain Node, where all of
// those are absent, which is exactly the environment of Next.js and Nuxt on the
// server.

import { existsSync } from "node:fs";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createSSRApp, h } from "vue";
import { renderToString as renderVue } from "vue/server-renderer";
import { describe, expect, it } from "vitest";

describe("server rendering", () => {
  it("runs in an environment without a browser", () => {
    expect(typeof window).toBe("undefined");
    expect(typeof navigator === "undefined" || !("gpu" in navigator)).toBe(true);
    expect(typeof HTMLElement).toBe("undefined");
  });

  it("renders the React component to markup without touching the browser", async () => {
    const { Sociogram } = await import("../src/react.js");
    const html = renderToString(
      createElement(Sociogram, {
        data: { nodeCount: 2, edges: [0, 1] },
        className: "graph",
        style: { height: 300 },
        fallback: createElement("p", null, "no WebGPU"),
      }),
    );
    expect(html).toContain('class="graph"');
    expect(html).toContain("height:300px");
    expect(html).not.toContain("<canvas"); // the canvas only exists in the browser
    expect(html).not.toContain("no WebGPU"); // the fallback appears only after a failed create
  });

  it("renders the Vue component to markup without touching the browser", async () => {
    const { Sociogram } = await import("../src/vue.js");
    const app = createSSRApp({
      render: () => h(Sociogram, { data: { nodeCount: 2, edges: [0, 1] }, class: "graph" }),
    });
    const html = await renderVue(app);
    expect(html).toContain("<div");
    expect(html).not.toContain("<canvas");
  });

  it("imports the Web Component module on the server", async () => {
    const mod = await import("../src/element.js");
    expect(typeof mod.defineSociogramElement).toBe("function");
  });

  it("imports the search box on the server, and refuses to register it there", async () => {
    const { defineSociogramSearch } = await import("../src/search-element.js");
    expect(() => defineSociogramSearch()).toThrow(/browser/);
  });

  it("renders the React and Vue search boxes to an empty div", async () => {
    const react = await import("../src/react-search.js");
    expect(renderToString(createElement(react.SociogramSearch, { className: "find" }))).toBe('<div class="find"></div>');
    const vue = await import("../src/vue-search.js");
    const app = createSSRApp({ render: () => h(vue.SociogramSearch, { class: "find" }) });
    expect(await renderVue(app)).toBe('<div class="find"></div>');
  });

  it("imports the legends on the server, and renders their wrappers to empty divs", async () => {
    const { defineSociogramLegends } = await import("../src/legend-element.js");
    expect(() => defineSociogramLegends()).toThrow(/browser/);
    const react = await import("../src/react-legend.js");
    const vue = await import("../src/vue-legend.js");
    for (const name of ["SociogramTypeColorLegend", "SociogramRangeColorLegend", "SociogramSizeLegend"] as const) {
      expect(renderToString(createElement(react[name], { className: "key" }))).toBe('<div class="key"></div>');
      const app = createSSRApp({ render: () => h(vue[name], { class: "key" }) });
      expect(await renderVue(app)).toBe('<div class="key"></div>');
    }
  });

  it("imports the histogram on the server, and renders its wrappers to empty divs", async () => {
    const { defineSociogramHistogram } = await import("../src/histogram-element.js");
    expect(() => defineSociogramHistogram()).toThrow(/browser/);
    const react = await import("../src/react-histogram.js");
    expect(renderToString(createElement(react.SociogramHistogram, { className: "bars" }))).toBe('<div class="bars"></div>');
    const vue = await import("../src/vue-histogram.js");
    const app = createSSRApp({ render: () => h(vue.SociogramHistogram, { class: "bars" }) });
    expect(await renderVue(app)).toBe('<div class="bars"></div>');
  });

  it("imports the timeline on the server, and renders its wrappers to empty divs", async () => {
    const { defineSociogramTimeline } = await import("../src/timeline-element.js");
    expect(() => defineSociogramTimeline()).toThrow(/browser/);
    const react = await import("../src/react-timeline.js");
    expect(renderToString(createElement(react.SociogramTimeline, { className: "time" }))).toBe('<div class="time"></div>');
    const vue = await import("../src/vue-timeline.js");
    const app = createSSRApp({ render: () => h(vue.SociogramTimeline, { class: "time" }) });
    expect(await renderVue(app)).toBe('<div class="time"></div>');
  });

  it("imports the loaders on the server", async () => {
    expect(typeof (await import("../src/loaders/index.js")).loadGraph).toBe("function");
    expect(typeof (await import("../src/loaders/json.js")).loadJsonGraph).toBe("function");
    expect(typeof (await import("../src/loaders/excel.js")).loadExcelGraph).toBe("function");
    expect(typeof (await import("../src/loaders/parquet.js")).loadParquetGraph).toBe("function");
    expect(typeof (await import("../src/loaders/arrow.js")).loadArrowGraph).toBe("function");
  });

  it("refuses to register the element outside a browser, with a clear message", async () => {
    const { defineSociogramElement } = await import("../src/element.js");
    expect(() => defineSociogramElement()).toThrow(/browser/);
  });

  // The entry point re-exports the engine, whose glue is generated by `npm run build:wasm`.
  it.skipIf(!existsSync(new URL("../src/wasm/sociogram_web.js", import.meta.url)))(
    "imports the package entry point on the server (needs `npm run build:wasm`)",
    async () => {
      const mod = await import("../src/index.js");
      expect(typeof mod.mountSociogram).toBe("function");
      expect(typeof mod.SociogramView).toBe("function");
    },
  );
});
