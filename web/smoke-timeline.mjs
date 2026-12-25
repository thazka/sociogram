// Browser checks for `<sociogram-timeline>`, used with a real mouse and
// keyboard. Run by smoke2.mjs, which owns the page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function timelineChecks(page, check, sleep) {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  page.on("pageerror", onError);
  await page.mouse.move(3, 3);
  await page.evaluate(`(async () => {
    const { defineSociogramTimeline } = await import("/packages/sociogram/dist/timeline-element.js");
    const { defineSociogramHistogram } = await import("/packages/sociogram/dist/histogram-element.js");
    defineSociogramTimeline();
    defineSociogramHistogram();
    const v = window.__view;
    v.setSimulationEnabled(false);
    // Ten nodes, one a day from March 1; links 0-1, 2-3 ... in a row, and 0-2 beside them.
    const day = (i) => "2026-03-" + String(i + 1).padStart(2, "0");
    window.__days = Array.from({ length: 10 }, (_, i) => day(i));
    v.setData({ nodeCount: 10, edges: [0, 1, 2, 3, 4, 5, 6, 7, 1, 2], nodeData: { joined: window.__days, followers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
      positions: Float32Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? (i / 2) * 60 - 270 : 0)) });
    v.setLinkWidths({ strategy: "single", default: 6 });
    v.setLinkColors({ strategy: "single", default: "#00ff00" });
    v.fitView({ duration: 0 });
    const holder = document.createElement("div");
    holder.id = "times";
    holder.style.cssText = "position:fixed;left:4px;top:4px;width:460px;z-index:5";
    document.body.appendChild(holder);
    window.__events = [];
    window.__make = (key, settings, tag = "timeline") => {
      const el = document.createElement("sociogram-" + tag);
      Object.assign(el, { view: v, label: key, ...settings });
      for (const name of ["brush", "selection", "barhover", "animationplay", "animationpause", "animationtick"]) el.addEventListener(name, (e) => window.__events.push([name, e.detail]));
      holder.appendChild(el);
      return (window["__" + key] = el);
    };
    window.__make("t", { accessor: "joined" });
  })()`);
  await sleep(250);

  const read = (key) => page.evaluate(`(() => {
    const el = window.__${key};
    const root = el.shadowRoot;
    const q = (s) => root.querySelector(s);
    const axis = q(".axis").getBoundingClientRect();
    return { bars: root.querySelectorAll(".bar").length, lit: [...root.querySelectorAll(".lit")].map((b) => (b.hidden ? 0 : 1)).join(""),
      ticks: [...root.querySelectorAll(".tick")].map((t) => t.textContent), fits: [...root.querySelectorAll(".tick")].every((t) => t.getBoundingClientRect().right <= axis.right + 1),
      readout: q(".readout").textContent, empty: q(".empty").hidden ? null : q(".empty").textContent, button: q(".play").hidden ? null : q(".play").getAttribute("aria-label"),
      current: el.getCurrentSelection()?.map((d) => (d instanceof Date ? d.toISOString() : d)) ?? null, playing: el.isPlaying() };
  })()`);
  const point = (key, at) => page.evaluate(`(() => { const r = window.__${key}.shadowRoot.querySelector(".chart").getBoundingClientRect(); return { x: r.left + r.width * ${at}, y: r.top + r.height / 2 }; })()`);
  const drag = async (key, from, to) => {
    const [a, b] = [await point(key, from), await point(key, to)];
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await sleep(60);
    await page.mouse.up();
    await sleep(100);
  };
  const selection = () => page.evaluate("[...window.__view.getSelection()]");
  const events = (name) => page.evaluate(`window.__events.filter((e) => e[0] === "${name}").map((e) => e[1])`);
  const clear = () => page.evaluate("window.__events.length = 0");

  const first = await read("t");
  check("the timeline draws one bar per day with dates below, and a play button",
    first.bars === 10 && first.ticks.length >= 2 && /2026/.test(first.ticks[0]) && !/2026/.test(first.ticks[1]) && first.fits && first.button === "Play" && first.empty === null, JSON.stringify(first));

  await clear();
  await drag("t", 0.25, 0.45);
  const dragged = await read("t");
  check("dragging picks whole days and selects the nodes in them",
    eq(await selection(), [2, 3, 4]) && eq(dragged.current, ["2026-03-03T00:00:00.000Z", "2026-03-05T23:59:59.999Z"]) && dragged.lit === "0011100000" && /2026/.test(dragged.readout) && (await events("selection")).at(-1).manual === true,
    JSON.stringify([await selection(), dragged]));

  const round = await page.evaluate(`(() => { const t = window.__t; const saved = t.getCurrentSelection(); t.setSelection(undefined); t.setSelection(saved); const a = [...window.__view.getSelection()]; t.setSelection(["2026-03-02", "2026-03-04"]); return [a, [...window.__view.getSelection()]]; })()`);
  check("a saved selection gives the same nodes back, and a day as the end counts whole", eq(round, [[2, 3, 4], [1, 2, 3]]), JSON.stringify(round));
  const refused = await page.evaluate(`(() => { try { window.__t.setSelection(["01/02/2026", "2026-03-04"]); return "taken"; } catch (e) { return e.name; } })()`);
  check("a date that can be read two ways is refused", refused === "RangeError", refused);

  await page.evaluate(`window.__make("h", { accessor: "followers" }, "histogram"); 0`);
  await sleep(150);
  await page.evaluate("window.__h.setSelection([3, 10])");
  const both = await selection();
  await page.evaluate("window.__h.remove()");
  await sleep(100);
  check("a timeline and a histogram select the nodes that pass both", eq(both, [2, 3]) && eq(await selection(), [1, 2, 3]), JSON.stringify([both, await selection()]));

  // the animation, by the button
  await page.evaluate("window.__t.setSelection(undefined); window.__t.animationSpeed = 40");
  await clear();
  const button = await page.evaluate(`(() => { const r = window.__t.shadowRoot.querySelector(".play").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await page.mouse.click(button.x, button.y);
  const started = await read("t");
  await page.waitForFunction("!window.__t.isPlaying()", { timeout: 10000 });
  const ended = await read("t");
  const [ticks, plays, pauses] = [await events("animationtick"), await events("animationplay"), await events("animationpause")];
  check("play moves the range a day at a time to the end, and the nodes follow",
    started.playing && started.button === "Pause" && ended.button === "Play" && ticks.length === 9 && plays.length === 1 && pauses.length === 1 && eq(await selection(), [9]) && ended.lit === "0000000001",
    JSON.stringify([started, ended, ticks.length, plays.length, pauses.length, await selection()]));
  await page.evaluate("window.__t.stop()");
  check("stop goes back to before the animation", eq(await selection(), []) && (await read("t")).current === null, JSON.stringify(await read("t")));

  await page.evaluate(`window.__t.animationMode = "cumulative"; window.__t.setSelection(["2026-03-02", "2026-03-02"]); window.__t.play()`);
  await page.waitForFunction("!window.__t.isPlaying()", { timeout: 10000 });
  check("a cumulative animation keeps the start and grows", eq(await selection(), [1, 2, 3, 4, 5, 6, 7, 8, 9]), JSON.stringify(await selection()));

  await page.evaluate(`window.__t.animationMode = "window"; window.__t.animationSpeed = 300; window.__t.setSelection(["2026-03-01", "2026-03-02"]); window.__t.play()`);
  await clear();
  await page.evaluate("window.__view.setSelection([7])");
  const taken = [await read("t"), await selection(), (await events("animationpause")).length];
  check("a selection made elsewhere stops the animation and stays", !taken[0].playing && taken[0].current === null && eq(taken[1], [7]) && taken[2] === 1, JSON.stringify(taken));
  await page.evaluate("window.__t.play()");
  await drag("t", 0.25, 0.45);
  await sleep(400);
  const own = await read("t");
  check("dragging takes over from the animation", !own.playing && eq(await selection(), [2, 3, 4]), JSON.stringify([own, await selection()]));
  await page.evaluate("window.__t.play(); window.__t.remove()");
  await sleep(100);
  check("removing a playing timeline stops it and drops its range", eq([await page.evaluate("window.__t.isPlaying()"), await selection()], [false, []]), JSON.stringify(await selection()));

  // times per link: 0-1 on March 1, 2-3 on the 2nd, 4-5 on the 3rd, 6-7 on the 4th, 1-2 on the 9th
  await page.evaluate(`window.__make("l", { useLinksData: true, values: ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-09"].map((d) => new Date(d)) }); 0`);
  await sleep(200);
  await clear();
  // A host that renders often makes the dates anew each time.
  await page.evaluate(`window.__l.setSelection(["2026-03-01", "2026-03-02"]); window.__events.length = 0; window.__off = window.__view.on("filterChange", () => window.__events.push(["filter"])); window.__l.values = ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-09"].map((d) => new Date(d))`);
  await sleep(150);
  const quiet = await page.evaluate("window.__off(); window.__events.length");
  const between = async () => page.evaluate(`(async () => {
    const v = window.__view;
    const blob = await v.screenshot();
    const map = await createImageBitmap(blob);
    const c = document.createElement("canvas");
    c.width = map.width; c.height = map.height;
    const g = c.getContext("2d");
    g.drawImage(map, 0, 0);
    const box = document.querySelector("canvas").getBoundingClientRect();
    const [scale] = [map.width / box.width];
    const green = (a, b) => { const [p, q] = [v.nodeScreenPosition(a), v.nodeScreenPosition(b)]; const d = g.getImageData(Math.round(((p.x + q.x) / 2 - box.left) * scale), Math.round(((p.y + q.y) / 2 - box.top) * scale), 1, 1).data; return d[1]; };
    return [green(0, 1), green(2, 3), green(4, 5), green(1, 2)];
  })()`);
  const lit = [await selection(), await between()];
  await page.evaluate("window.__l.setSelection(undefined)");
  const all = await between();
  check("times per link select the nodes at the ends and grey the links outside, even between selected nodes",
    eq(lit[0], [0, 1, 2, 3]) && lit[1][0] > 150 && lit[1][1] > 150 && lit[1][2] < 100 && lit[1][3] < 100 && all.every((g) => g > 150) && quiet === 0, JSON.stringify([lit, all, quiet]));
  await page.evaluate("window.__l.remove()");

  await page.evaluate(`window.__make("n", { values: [1990, 1995, 1995, 2001, 2003, 2010, 2014, 2020, 2025, 2026], showAnimationControls: false }); window.__n.setSelection([1995, 2003])`);
  await sleep(200);
  const years = await read("n");
  check("plain numbers stay numbers", years.bars === 37 && eq(years.current, [1995, 2003]) && eq(await selection(), [1, 2, 3, 4]) && years.ticks[0] === "1990" && years.button === null, JSON.stringify([years, await selection()]));
  const wide = years.ticks.length;
  await page.evaluate(`document.getElementById("times").style.width = "260px"`);
  await sleep(200);
  const narrow = await read("n");
  check("a narrower timeline has fewer labels, and all fit", narrow.ticks.length < wide && narrow.ticks.length > 0 && narrow.fits, JSON.stringify([wide, narrow.ticks]));
  await page.evaluate(`window.__n.values = ["soon", "later"]`);
  await sleep(150);
  check("without a time there is no data", (await read("n")).empty === "No data", JSON.stringify(await read("n")));

  await page.evaluate(`window.__view.clearSelection(); document.getElementById("times").remove()`);
  await sleep(100);
  check("the timeline throws nothing", errors.length === 0, errors.join("; "));
  page.off("pageerror", onError);
}
