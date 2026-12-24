// Browser checks for `<sociogram-histogram>`, used with a real mouse and
// keyboard. Run by smoke2.mjs, which owns the page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function histogramChecks(page, check, sleep) {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  page.on("pageerror", onError);
  await page.mouse.move(3, 3);
  await page.evaluate(`(async () => {
    const { defineSociogramHistogram } = await import("/packages/sociogram/dist/histogram-element.js");
    defineSociogramHistogram();
    const v = window.__view;
    v.setSimulationEnabled(false);
    // Ten nodes worth 1 to 10; node 0 has the most links.
    window.__data = { nodeCount: 10, edges: [0, 1, 0, 2, 0, 3, 0, 4, 1, 2], nodeData: { followers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
      positions: Float32Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? (i / 2) * 60 - 270 : 80)) };
    v.setData(window.__data);
    v.fitView({ duration: 0 });
    const holder = document.createElement("div");
    holder.id = "charts";
    holder.style.cssText = "position:fixed;left:4px;top:4px;width:230px;z-index:5";
    document.body.appendChild(holder);
    window.__events = [];
    window.__make = (key, settings) => {
      const el = document.createElement("sociogram-histogram");
      Object.assign(el, { view: v, label: key, ...settings });
      for (const name of ["brush", "selection", "barhover"]) el.addEventListener(name, (e) => window.__events.push([key, name, e.detail]));
      holder.appendChild(el);
      return (window["__" + key] = el);
    };
    window.__make("a", { accessor: "followers" });
  })()`);
  await sleep(200);

  const read = (key) => page.evaluate(`(() => {
    const el = window.__${key};
    const root = el.shadowRoot;
    const q = (s) => root.querySelector(s);
    const bars = [...root.querySelectorAll(".bar")];
    return { bars: bars.map((b) => b.offsetHeight), lit: [...root.querySelectorAll(".lit")].map((b) => (b.hidden ? 0 : b.offsetHeight)),
      low: q(".low").textContent, high: q(".high").textContent, readout: q(".readout").textContent,
      brush: q(".brush").hidden ? null : [parseFloat(q(".brush").style.left), parseFloat(q(".brush").style.width)].map(Math.round),
      empty: q(".empty").hidden ? null : q(".empty").textContent, current: el.getCurrentSelection() ?? null };
  })()`);
  // The point at `at` (0 to 1) along the chart.
  const point = (key, at) => page.evaluate(`(() => { const r = window.__${key}.shadowRoot.querySelector(".chart").getBoundingClientRect(); return { x: r.left + r.width * ${at}, y: r.top + r.height / 2 }; })()`);
  const drag = async (key, from, to) => {
    const a = await point(key, from);
    const b = await point(key, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await sleep(60);
    await page.mouse.up();
    await sleep(100);
  };
  const click = async (key, at) => {
    const p = await point(key, at);
    await page.mouse.click(p.x, p.y);
    await sleep(100);
  };
  const selection = () => page.evaluate("[...window.__view.getSelection()]");
  const filters = () => page.evaluate("window.__view.getFilters().length");
  const events = (name) => page.evaluate(`window.__events.filter((e) => e[1] === "${name}").map((e) => e[2])`);
  const clear = () => page.evaluate("window.__events.length = 0");

  const first = await read("a");
  check("the histogram draws one bar per whole number, between the smallest and largest",
    first.bars.length === 10 && first.bars.every((h) => h === first.bars[0] && h > 30) && first.low === "1" && first.high === "10" && first.brush === null && first.empty === null,
    JSON.stringify(first));

  await clear();
  await drag("a", 0.25, 0.45);
  const dragged = await read("a");
  const done = await events("selection");
  check("dragging across bars selects the nodes in that range",
    eq(await selection(), [2, 3, 4]) && eq(dragged.current, [3, 5]) && eq(dragged.brush, [20, 30]) && dragged.readout.startsWith("3") &&
      eq(done, [{ selection: [3, 5], manual: true }]) && (await events("brush")).length >= 1,
    JSON.stringify([await selection(), dragged, done]));
  check("the selected part of the bars is lit", dragged.lit.map((h) => (h > 0 ? 1 : 0)).join("") === "0011100000", JSON.stringify(dragged.lit));

  await drag("a", 0.35, 0.65);
  const moved = [(await read("a")).current, await selection()];
  check("dragging the range itself moves it", eq(moved, [[6, 8], [5, 6, 7]]), JSON.stringify(moved));
  await drag("a", 0.8, 0.95);
  const stretched = [(await read("a")).current, await selection()];
  check("dragging an edge stretches the range", eq(stretched, [[6, 10], [5, 6, 7, 8, 9]]), JSON.stringify(stretched));

  await click("a", 0.05);
  const one = [(await read("a")).current, await selection()];
  await click("a", 0.05);
  const none = [(await read("a")).current, await selection(), await filters()];
  check("a click picks one bar, a second click on it lets go", eq(one, [[1, 1], [0]]) && eq(none, [null, [], 0]), JSON.stringify([one, none]));

  await clear();
  const over = await point("a", 0.55);
  await page.mouse.move(over.x, over.y);
  await sleep(100);
  const hovered = [await events("barhover"), (await read("a")).readout];
  check("hovering a bar tells its range and count", eq(hovered, [[{ rangeStart: 6, rangeEnd: 6, count: 1 }], "6: 1"]), JSON.stringify(hovered));
  await page.mouse.move(3, 3);

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await sleep(100);
  const keyed = [(await read("a")).current, await selection()];
  await page.keyboard.press("Escape");
  await sleep(100);
  check("arrows move the range, Shift stretches it, Escape drops it",
    eq(keyed, [[2, 3], [1, 2]]) && eq([(await read("a")).current, await selection()], [null, []]), JSON.stringify(keyed));

  // Two histograms: the selection is what passes both.
  await page.evaluate(`window.__make("b", { metric: "degree" })`);
  await sleep(200);
  const degree = await read("b"); // degrees 4,2,2,1,1,0,0,0,0,0
  await drag("a", 0.05, 0.45);
  await drag("b", 0.45, 0.55); // degree 2
  const both = await selection();
  await drag("a", 0.15, 0.95); // now 5 to 5 + 8 bars, moved right
  check("two histograms select the nodes that pass both",
    degree.low === "0" && degree.high === "4" && degree.bars.length === 5 && eq(both, [1, 2]) && (await filters()) === 2, JSON.stringify([degree, both]));
  // Degree 4 is node 0 alone, followers 10 is node 9 alone.
  await page.evaluate("window.__b.setSelection([4, 4]); window.__a.setSelection([10, 10])");
  await sleep(100);
  check("ranges that no node passes together dim everything", eq(await selection(), []) && (await filters()) === 2, JSON.stringify([await selection(), await filters()]));

  await clear();
  await page.evaluate("window.__view.setSelection([7])");
  await sleep(100);
  const outside = [(await read("a")).brush, (await read("b")).brush, await filters(), await selection()];
  check("a selection made elsewhere clears the brushes and leaves that selection",
    eq(outside, [null, null, 0, [7]]) && (await events("selection")).every((e) => e.selection === undefined && !e.manual) && (await events("selection")).length === 2,
    JSON.stringify([outside, await events("selection")]));
  check("and the bars show where that selection is", (await read("a")).lit.map((h) => (h > 0 ? 1 : 0)).join("") === "0000000100", JSON.stringify((await read("a")).lit));
  await page.evaluate("window.__b.remove(); window.__view.clearSelection()");

  await page.evaluate("window.__a.setSelection([4, 6])");
  await sleep(100);
  const set = [(await read("a")).current, await selection()];
  await page.evaluate("window.__view.updateData({ removeNodes: [0] })");
  await sleep(200);
  const after = [(await read("a")).current, await selection(), (await read("a")).bars.length];
  check("setSelection picks a range, and it holds on to the same values when the graph changes",
    eq(set, [[4, 6], [3, 4, 5]]) && eq(after, [[4, 6], [2, 3, 4], 9]), JSON.stringify([set, after]));
  await page.evaluate(`window.__view.setData({ nodeCount: 3, edges: [0, 1], nodeData: { followers: [100, 200, 300] } })`);
  await sleep(200);
  const gone = [(await read("a")).current, await selection(), await filters()];
  check("a range off the new numbers is dropped instead of hiding everything", eq(gone, [null, [], 0]), JSON.stringify(gone));
  await page.evaluate(`window.__view.setData({ nodeCount: 3, edges: [0, 1] })`);
  await sleep(200);
  check("without the column there is no data", (await read("a")).empty === "No data", JSON.stringify(await read("a")));

  await page.evaluate(`window.__view.setData(window.__data); window.__view.fitView({ duration: 0 })`);
  // Numbers per link, handed over as a new array each time.
  await page.evaluate(`window.__a.remove(); window.__make("c", { useLinksData: true, values: [1, 2, 3, 4, 5], initialSelection: [4, 5] })`);
  await sleep(200);
  const linked = [(await read("c")).current, await selection()];
  await clear();
  await page.evaluate("window.__c.values = [1, 2, 3, 4, 5]; window.__c.barPadding = 0.1");
  await sleep(150);
  check("link values select the nodes at the ends of the links, from the initial selection on",
    eq(linked, [[4, 5], [0, 1, 2, 4]]) && (await page.evaluate("window.__events.length")) === 0, JSON.stringify(linked));
  await page.evaluate("window.__c.remove()");
  await sleep(100);
  const removed = [await selection(), await filters()];
  await page.evaluate(`window.__make("d", { accessor: "followers", preserveSelectionOnUnmount: true })`);
  await sleep(200);
  await click("d", 0.95);
  await page.evaluate("window.__d.remove()");
  await sleep(100);
  check("removing a histogram removes its filter, unless it is to be preserved",
    eq(removed, [[], 0]) && eq(await selection(), [9]) && (await filters()) === 1, JSON.stringify([removed, await selection()]));

  await page.evaluate(`window.__view.clearSelection(); document.getElementById("charts").remove()`);
  await sleep(100);
  check("the histogram throws nothing", errors.length === 0, errors.join("; "));
  page.off("pageerror", onError);
}
