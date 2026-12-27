// Browser checks for the legend elements, used with a real mouse, against the
// colours the graph is really drawn with. Run by smoke2.mjs, which owns the
// page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const EVIL = "<img src=x onerror=window.__xss=1>";

export async function legendChecks(page, check, sleep) {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  page.on("pageerror", onError);
  await page.mouse.move(3, 3);
  await page.evaluate(`(async () => {
    const { defineSociogramLegends } = await import("/packages/sociogram/dist/legend-element.js");
    defineSociogramLegends();
    const v = window.__view;
    v.setSimulationEnabled(false);
    v.setDimUnselected(false);
    // Nodes 0 and 1 are linked twice.
    window.__data = { nodeCount: 6, edges: [0, 1, 1, 0, 2, 3, 4, 5], positions: new Float32Array([-200, -100, 0, -100, 200, -100, -200, 100, 0, 100, 200, 100]),
      nodeColors: { values: ["red", "blue", "red", "${EVIL}", "blue", "red"] },
      nodeSizes: { values: [1, 2, 3, 4, 5, 100], range: [6, 16] },
      linkColors: { strategy: "count" }, linkWidths: { strategy: "count", range: [2, 8] } };
    v.setData(window.__data);
    v.fitView({ duration: 0 });
    const holder = document.createElement("div");
    holder.id = "legends";
    holder.style.cssText = "position:fixed;left:4px;top:4px;width:230px;z-index:5;background:Canvas";
    document.body.appendChild(holder);
    window.__legends = {};
    window.__events = [];
    for (const [key, tag] of [["type", "type-color"], ["range", "range-color"], ["size", "size"]]) {
      const legend = document.createElement("sociogram-" + tag + "-legend");
      legend.view = v;
      legend.label = key;
      for (const name of ["legendclick", "legendhover", "minclick", "maxclick", "showmoreclick", "select"]) {
        legend.addEventListener(name, (e) => window.__events.push([key, name, e.detail]));
      }
      holder.appendChild(legend);
      window.__legends[key] = legend;
    }
  })()`);
  await sleep(200);

  const read = (key) => page.evaluate(`(() => {
    const root = window.__legends.${key}.shadowRoot;
    const all = (s) => [...root.querySelectorAll(s)];
    return { title: root.querySelector(".title")?.textContent ?? null, empty: root.querySelector(".empty")?.textContent ?? null,
      names: all(".name").map((e) => e.textContent), counts: all(".count").map((e) => +e.textContent),
      swatches: all(".swatch").map((e) => getComputedStyle(e).backgroundColor), values: all(".end .value").map((e) => e.textContent),
      subs: all(".sub").map((e) => e.textContent), shapes: all(".circle, .line").map((e) => [e.offsetWidth, e.offsetHeight]), mid: root.querySelector("div.step .value")?.textContent ?? null,
      bar: root.querySelector(".bar")?.style.background ?? null, pressed: all("button[aria-pressed=true]").map((e) => e.dataset.pick),
      more: root.querySelector(".more")?.textContent ?? null, images: all("img").length };
  })()`);
  const click = async (key, selector, i = 0) => {
    const p = await page.evaluate(`(() => { const r = window.__legends.${key}.shadowRoot.querySelectorAll('${selector}')[${i}].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse.click(p.x, p.y);
    await sleep(150);
  };
  const selection = () => page.evaluate("[...window.__view.getSelection()]");
  // As text: Firefox leaves out an object that is there for the second time.
  const events = async () => JSON.parse(await page.evaluate(`JSON.stringify(window.__events.filter(([, n]) => n !== "legendhover").map(([k, n, d]) => [k, n, d.pick ?? null, d.nodes ? [...d.nodes] : null]))`));
  const reset = () => page.evaluate("window.__events.length = 0; window.__view.clearSelection()");
  // The colour the graph draws each node with, at its centre.
  const drawn = () => page.evaluate(`(async () => {
    const v = window.__view;
    const bitmap = await createImageBitmap(await v.screenshot({ labels: false }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = canvas.getContext("2d");
    g.drawImage(bitmap, 0, 0);
    const box = document.querySelector("canvas").getBoundingClientRect();
    return Array.from({ length: 6 }, (_, i) => {
      const p = v.nodeScreenPosition(i);
      return [...g.getImageData(Math.round((p.x - box.left) * bitmap.width / box.width), Math.round((p.y - box.top) * bitmap.height / box.height), 1, 1).data.slice(0, 3)];
    });
  })()`);
  const near = (css, rgb) => (css.match(/\d+/g) ?? []).slice(0, 3).every((c, i) => Math.abs(+c - rgb[i]) <= 6);

  const types = await read("type");
  const pixels = await drawn();
  check("the type legend lists the categories with counts, in the colours the nodes are drawn with",
    eq(types.names, ["red", "blue", EVIL]) && eq(types.counts, [3, 2, 1]) && types.title === "type" && types.images === 0 &&
      [0, 1, 3].every((node, i) => near(types.swatches[i], pixels[node])), JSON.stringify([types, pixels]));

  await reset();
  await click("type", ".item", 1);
  const picked = [await selection(), (await read("type")).pressed, await events()];
  await click("type", ".item", 1);
  const cleared = [await selection(), (await read("type")).pressed];
  check("a click on a category selects its nodes, a second click clears",
    eq(picked[0], [1, 4]) && eq(picked[1], ["category:blue"]) && eq(picked[2], [["type", "legendclick", { category: "blue" }, null], ["type", "select", { category: "blue" }, [1, 4]]]) &&
      eq(cleared, [[], []]), JSON.stringify([picked, cleared]));
  await click("type", ".item", 0);
  await page.evaluate("window.__view.setSelection([2])");
  check("a selection made elsewhere unpresses the legend", eq((await read("type")).pressed, []), JSON.stringify(await read("type")));

  await reset();
  await page.evaluate("window.__legends.type.maxDisplayedItems = 2; window.__legends.type.sortBy = 'label'; window.__legends.type.sortOrder = 'desc'");
  await sleep(100);
  const short = await read("type");
  await click("type", ".more");
  const long = await read("type");
  await click("type", ".item", 2);
  const last = await selection();
  await click("type", ".more");
  const collapsed = [await selection(), (await read("type")).names.length];
  check("show more lists the rest, and collapsing drops the legend's selection",
    eq(short.names, ["red", "blue"]) && short.more === "Show 1 more" && eq(long.names, ["red", "blue", EVIL]) && long.more === "Show less" && eq(last, [3]) && eq(collapsed, [[], 2]),
    JSON.stringify([short, long, last, collapsed]));

  // A hover listener that hands in a new function each time, as a host that renders on hover does.
  await page.evaluate(`window.__events.length = 0; window.__hovers = 0;
    window.__legends.type.addEventListener("legendhover", () => { window.__hovers++; window.__legends.type.labelFormatter = (v) => String(v); });`);
  const spot = await page.evaluate(`(() => { const r = window.__legends.type.shadowRoot.querySelector(".item").getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; })()`);
  await page.mouse.move(spot.x, spot.y);
  await sleep(300);
  const hovers = await page.evaluate("window.__hovers");
  check("hovering tells once, even when the listener changes a function setting", hovers === 1, String(hovers));
  await page.mouse.move(3, 3);

  const sizes = await read("size");
  check("the size legend shows the ratio of the node sizes and the values they stand for",
    eq(sizes.shapes, [[12, 12], [22, 22], [32, 32]]) && eq(sizes.values, ["1", "100"]) && sizes.mid === "13.2", JSON.stringify(sizes));
  await reset();
  await click("size", ".end.max");
  const biggest = [await selection(), (await events()).map((e) => e[1])];
  check("a click on the largest value selects the nodes there", eq(biggest, [[5], ["legendclick", "maxclick", "select"]]), JSON.stringify(biggest));

  // Colours from numbers make a gradient.
  await page.evaluate(`window.__view.setNodeColors({ strategy: "continuous", values: [1, 2, 3, 4, 5, 100], palette: ["#ff0000", "#0000ff"], quantileExtent: [0, 0.8] })`);
  await sleep(200);
  const range = await read("range");
  const gradient = await drawn();
  check("the range legend shows the ends of the scale, cut at the quantiles the colouring uses",
    eq(range.values, ["1", "5"]) && /rgb\(255, 0, 0\).*rgb\(0, 0, 255\)/.test(range.bar) && near("255,0,0", gradient[0]) && near("0,0,255", gradient[4]) && near("0,0,255", gradient[5]),
    JSON.stringify([range, gradient]));
  await reset();
  await click("range", ".end.max");
  check("values beyond the cut count as the end", eq(await selection(), [4, 5]), JSON.stringify(await selection()));
  await page.evaluate(`Object.assign(window.__legends.range, { useDiscreteColors: true, steps: 3, showSublabels: true, extentLabels: ["low", "high"] })`);
  await sleep(100);
  const blocks = await read("range");
  check("discrete colours, sublabels and given extent labels", eq(blocks.values, ["low", "high"]) && eq(blocks.subs, ["min", "max"]) && (blocks.bar.match(/%/g) ?? []).length >= 6 && blocks.bar.includes("color-mix"), JSON.stringify(blocks));

  await page.evaluate(`window.__legends.range.useLinksData = true; window.__legends.range.extentLabels = undefined; window.__legends.size.useLinksData = true`);
  await sleep(100);
  const linkRange = await read("range");
  const linkSizes = await read("size");
  await reset();
  await click("range", ".end.max");
  const ends = await selection();
  check("link legends show the link scales and select the nodes at the ends of the links",
    eq(linkRange.values, ["1", "2"]) && eq(linkSizes.values, ["1", "2"]) && eq(linkSizes.shapes.map((s) => s[1]), [2, 5, 8]) && eq(ends, [0, 1]), JSON.stringify([linkRange, linkSizes, ends]));

  // The graph changes: node 0 goes. A per-item scale stays as the nodes are coloured.
  await page.evaluate(`window.__legends.range.useLinksData = false; window.__legends.size.useLinksData = false;
    window.__legends.type.maxDisplayedItems = 15; window.__legends.type.sortBy = undefined;
    window.__styles = 0; window.__view.on("styleChange", () => window.__styles++);
    window.__view.updateData({ removeNodes: [0] })`);
  await sleep(200);
  const moved = [await read("range"), await read("size"), await page.evaluate("window.__styles")];
  await reset();
  await click("size", ".end.max");
  check("after a change of the graph the legends keep the scale the nodes are drawn with, and move the items",
    eq(moved[0].values, ["1", "5"]) && eq(moved[1].values, ["1", "100"]) && moved[2] === 1 && eq(await selection(), [4]), JSON.stringify([moved, await selection()]));

  await page.evaluate(`window.__view.setData({ nodeCount: 2, edges: [0, 1] })`);
  await sleep(200);
  const none = [await read("type"), await read("range"), await read("size")];
  check("without a style the legends say there is no data", none.every((l) => l.empty === "No data"), JSON.stringify(none));

  // Removing a legend lets go of its own selection, unless told to keep it.
  await page.evaluate(`window.__view.setData(window.__data); window.__view.fitView({ duration: 0 })`);
  await sleep(200);
  await reset();
  await click("type", ".item", 0);
  await page.evaluate(`window.__legends.type.remove()`);
  await sleep(100);
  const dropped = await selection();
  await page.evaluate(`document.getElementById("legends").prepend(window.__legends.type); window.__legends.type.preserveSelectionOnUnmount = true`);
  await sleep(150);
  await click("type", ".item", 0);
  await page.evaluate(`window.__legends.type.remove()`);
  await sleep(100);
  const kept = await selection();
  check("removing a legend clears its selection, unless it is to be preserved", eq(dropped, []) && eq(kept, [0, 2, 5]), JSON.stringify([dropped, kept]));

  // `for` names a view element that is not ready yet.
  const late = await page.evaluate(`(async () => {
    const { defineSociogramElement } = await import("/packages/sociogram/dist/element.js");
    defineSociogramElement();
    const legend = document.createElement("sociogram-type-color-legend");
    legend.setAttribute("for", "late-view");
    document.body.appendChild(legend);
    const graph = document.createElement("sociogram-view");
    graph.id = "late-view";
    graph.style.cssText = "position:fixed;right:0;bottom:0;width:200px;height:150px";
    graph.data = { nodeCount: 2, edges: [0, 1], nodeColors: { values: ["x", "y"] } };
    const ready = new Promise((resolve) => graph.addEventListener("ready", resolve, { once: true }));
    document.body.appendChild(graph);
    await ready;
    await new Promise((r) => setTimeout(r, 200));
    const names = [...legend.shadowRoot.querySelectorAll(".name")].map((e) => e.textContent);
    legend.remove();
    graph.remove();
    return names;
  })()`);
  check("a legend given `for` follows the view element once it is ready", eq(late, ["x", "y"]), JSON.stringify(late));

  // A click on a node, not on a legend, with the default `clickSelection`.
  await reset();
  const node = await page.evaluate("window.__view.nodeScreenPosition(2)");
  await page.mouse.click(node.x, node.y);
  await sleep(150);
  check("by default a click on a node selects it and the nodes linked to it", eq(await selection(), [2, 3]), JSON.stringify(await selection()));

  await page.evaluate(`window.__view.clearSelection(); window.__view.setDimUnselected(true); document.getElementById("legends").remove(); delete window.__legends`);
  await sleep(100);
  check("the legends throw nothing, and run no markup from the data", errors.length === 0 && !(await page.evaluate("window.__xss === 1")), errors.join("; "));
  page.off("pageerror", onError);
}
