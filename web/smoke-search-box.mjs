// Browser checks for `<sociogram-search>`, used with a real keyboard and mouse.
// Run by smoke2.mjs, which owns the page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const EVIL = "Zed <img src=x onerror=window.__xss=1>";

export async function searchBoxChecks(page, check, sleep) {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  page.on("pageerror", onError);
  await page.mouse.move(3, 3);
  // Ann - Bob, Ann - Annika (twice), Bob - Cid; Zed is alone.
  await page.evaluate(`(async () => {
    const { defineSociogramSearch } = await import("/packages/sociogram/dist/search-element.js");
    defineSociogramSearch();
    const v = window.__view;
    v.setSimulationEnabled(false);
    window.__data = { nodeCount: 5, edges: [0, 1, 0, 2, 2, 0, 1, 3], positions: new Float32Array([0, 0, 300, 0, 0, 300, 300, 300, -300, -300]),
      sizes: new Float32Array(5).fill(8), labels: ["Ann", "Bob", "Annika", "Cid", ${JSON.stringify(EVIL)}], nodeData: { team: ["red", "blue", "red", "blue", "red"] } };
    v.setData(window.__data);
    v.fitView({ duration: 0 });
    const box = document.createElement("sociogram-search");
    box.style.cssText = "position:fixed;left:4px;top:4px;width:220px;z-index:5";
    box.view = v;
    box.debounceTime = 60;
    box.duration = 0;
    window.__box = box;
    window.__events = [];
    for (const name of ["results", "select", "enter", "selectall", "clear", "searcherror"]) {
      box.addEventListener(name, (e) => window.__events.push([name, e.detail]));
    }
    // A native "input" from inside must not look like one of the box's events.
    box.addEventListener("input", () => window.__events.push(["input", null]));
    document.body.appendChild(box);
  })()`);

  const state = () => page.evaluate(`(() => {
    const root = window.__box.shadowRoot;
    const input = root.querySelector("input");
    return { open: !root.querySelector(".panel").hidden, value: input.value, expanded: input.getAttribute("aria-expanded"),
      items: [...root.querySelectorAll(".option")].map((e) => e.textContent), marks: [...root.querySelectorAll("mark")].map((e) => e.textContent),
      active: [...root.querySelectorAll(".option")].findIndex((e) => e.getAttribute("aria-selected") === "true"),
      empty: root.querySelector(".empty").hidden ? null : root.querySelector(".empty").textContent,
      count: root.querySelector(".footer").hidden ? null : root.querySelector(".count").textContent };
  })()`);
  const type = async (text) => {
    await page.evaluate("window.__box.clear(); window.__box.focus(); window.__events.length = 0");
    await page.keyboard.type(text);
    await sleep(300);
  };
  const at = (part, i = 0) => page.evaluate(`(() => { const r = window.__box.shadowRoot.querySelectorAll("${part}")[${i}].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const click = async (part, i) => { const p = await at(part, i); await page.mouse.click(p.x, p.y); await sleep(150); };
  const events = () => page.evaluate(`window.__events.map(([name, d]) => name === "select" ? [name, d.index, [...d.neighbors]] : name === "selectall" ? [name, [...d.indices]] : [name])`);
  const selection = () => page.evaluate("[...window.__view.getSelection()]");
  const centred = (i) => page.evaluate(`(() => {
    const p = window.__view.worldToScreen(window.__data.positions[${i} * 2], window.__data.positions[${i} * 2 + 1]);
    const r = document.querySelector("canvas").getBoundingClientRect();
    return { off: Math.round(Math.hypot(p.x - r.width / 2, p.y - r.height / 2)), zoom: window.__view.getZoom() };
  })()`);

  await type("a");
  const short = await state();
  await type("ann");
  const listed = await state();
  check("typing lists the matches with the match marked, from the second letter on",
    !short.open && listed.open && listed.expanded === "true" && eq(listed.items, ["Ann", "Annika"]) && eq(listed.marks, ["Ann", "Ann"]) && eq(await events(), [["results"]]),
    JSON.stringify([short, listed]));

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const marked = await state();
  await page.keyboard.press("Enter");
  await sleep(200);
  const chosen = await centred(2);
  const after = await state();
  check("arrows and Enter pick a result: the camera goes to the node at zoom 3",
    marked.active === 1 && chosen.off < 2 && Math.abs(chosen.zoom - 3) < 1e-3 && !after.open && after.value === "Annika" && eq((await events()).slice(1), [["enter"], ["select", 2, []]]),
    JSON.stringify([marked.active, chosen, after.value, await events()]));
  check("picking a result selects nothing unless asked", eq(await selection(), []), JSON.stringify(await selection()));

  await page.evaluate("window.__box.selectNeighbors = true");
  await type("ann");
  await click(".option", 0);
  const picked = await events();
  check("with selectNeighbors a click selects the node and the nodes linked to it",
    eq(await selection(), [0, 1, 2]) && eq(picked.at(-1), ["select", 0, [1, 2]]), JSON.stringify([await selection(), picked]));
  const around = await page.evaluate(`[[...window.__view.getNeighbors(1)], [...window.__view.getNeighbors(4)], (() => { try { window.__view.getNeighbors(5); return "no error"; } catch (e) { return e.name; } })()]`);
  check("getNeighbors lists linked nodes once, and refuses a node that does not exist", eq(around, [[0, 3], [], "RangeError"]), JSON.stringify(around));

  await page.evaluate(`window.__box.selectNeighbors = false; window.__box.showFooter = true; window.__box.resultFields = { label: "Name", team: "Team" }; window.__box.fields = ["team"]; window.__box.limit = 2; window.__view.clearSelection()`);
  await type("red");
  const footer = await state();
  await click(".select-all");
  check("columns with titles, and \"Select all results\" takes every match, not only those listed",
    footer.count === "3 results" && eq(footer.items, ["Name: AnnTeam: red", "Name: AnnikaTeam: red"]) && eq(await selection(), [0, 2, 4]),
    JSON.stringify([footer, await selection()]));

  await page.evaluate("window.__box.fields = undefined; window.__box.resultFields = undefined; window.__box.showFooter = false; window.__view.clearSelection()");
  await type("zed");
  const evil = await state();
  const injected = await page.evaluate(`[window.__box.shadowRoot.querySelectorAll("img").length, window.__xss ?? null]`);
  check("markup in the data is shown as text, not run", eq(evil.items, [EVIL]) && eq(injected, [0, null]), JSON.stringify([evil.items, injected]));

  await type("qqq");
  const none = await state();
  await page.keyboard.press("Escape");
  const closed = await state();
  await page.keyboard.press("Escape");
  const cleared = await state();
  check("no matches says so; Escape closes the list, then empties the input",
    none.empty === "No results found" && !closed.open && closed.value === "qqq" && cleared.value === "" && (await events()).at(-1)[0] === "clear",
    JSON.stringify([none, closed, cleared]));

  // While the next search is pending the list still shows the last one.
  await type("ann");
  await page.evaluate("window.__box.debounceTime = 2000");
  await sleep(200);
  await page.keyboard.type("i");
  await page.evaluate("window.__events.length = 0");
  await click(".option", 1);
  check("a result still listed while typing goes on can be picked", eq(await events(), [["select", 2, []]]), JSON.stringify([await events(), await state()]));
  await page.evaluate("window.__events.length = 0");
  await sleep(2300);
  check("picking drops the search that was still waiting", eq(await events(), []) && !(await state()).open, JSON.stringify([await events(), await state()]));
  await page.evaluate("window.__box.debounceTime = 60");

  // Frameworks assign settings again on every render.
  await page.evaluate("window.__box.resultFields = { label: 'Name' }");
  await type("ann");
  await page.evaluate("window.__box.resultFields = { label: 'Name' }; window.__box.view = window.__view; window.__events.length = 0");
  await click(".option", 0);
  check("assigning the same settings again leaves the list working", eq(await events(), [["select", 0, []]]), JSON.stringify([await events(), await state()]));
  await type("ann");
  await page.evaluate("window.__box.resultFields = { team: 'Team' }; window.__events.length = 0");
  await sleep(200);
  const redone = await state();
  check("changing a setting lists the results anew", redone.open && eq(redone.items, ["Team: red", "Team: red"]) && eq(await events(), [["results"]]), JSON.stringify([redone, await events()]));
  await page.evaluate("window.__box.resultFields = undefined; window.__box.noResultsText = null");
  await type("qqq");
  const silent = await state();
  check("noResultsText null shows nothing", !silent.open && silent.items.length === 0, JSON.stringify(silent));
  await page.evaluate("window.__box.noResultsText = undefined");

  // The data changes under a listed answer: its node numbers no longer hold.
  await type("ann");
  await page.evaluate(`window.__view.updateData({ removeNodes: [0] }); window.__events.length = 0; window.__view.fitView({ duration: 0 })`);
  const before = await page.evaluate("window.__view.getZoom()");
  await click(".option", 0);
  await sleep(300);
  const renewed = await state();
  check("a result from before the data changed is not acted on; the list is asked again",
    eq(await events(), [["results"]]) && eq(renewed.items, ["Annika"]) && (await page.evaluate("window.__view.getZoom()")) === before,
    JSON.stringify([await events(), renewed]));

  // Taken off the page while it waits or searches.
  await page.evaluate("window.__box.clear(); window.__box.focus(); window.__events.length = 0");
  await page.keyboard.type("ann");
  await page.evaluate("window.__box.remove()");
  await sleep(300);
  const gone = await events();
  await page.evaluate("document.body.appendChild(window.__box)");
  await type("ann");
  check("removing the box gives its search up, and it works again when put back",
    eq(gone, []) && (await state()).items.length === 1 && errors.length === 0, JSON.stringify([gone, errors]));

  await page.evaluate(`(async () => {
    const { SociogramView } = await import("/packages/sociogram/dist/index.js");
    const c = document.body.appendChild(document.createElement("canvas"));
    const other = await SociogramView.create(c, { simulationEnabled: false });
    other.setData({ nodeCount: 2, edges: [0, 1], labels: ["Ann", "Bob"] });
    window.__box.view = other;
    other.destroy();
    c.remove();
  })()`);
  await type("ann");
  const dead = await state();
  check("with a destroyed view the box does nothing, without an error", !dead.open && eq(await events(), []) && errors.length === 0, JSON.stringify([dead, errors]));

  // In HTML the view is named by the id of its element.
  await page.evaluate(`(() => {
    const holder = document.body.appendChild(document.createElement("div"));
    holder.id = "graph-holder";
    holder.view = window.__view;
    window.__holder = holder;
    window.__box.view = undefined;
    window.__box.setAttribute("for", "graph-holder");
  })()`);
  await type("ann");
  check("the for attribute finds the view", (await state()).items.length === 1, JSON.stringify(await state()));

  await listHeightChecks(page, check, sleep, type);

  await page.evaluate("window.__box.remove(); window.__holder.remove(); window.__view.clearSelection(); window.__view.setFocusedNode(null)");
  page.off("pageerror", onError);
}

/** The list is as high as `maxVisibleItems` results, but stays inside the window. */
async function listHeightChecks(page, check, sleep, type) {
  const window0 = page.viewport();
  await page.evaluate(`(() => {
    const n = 40;
    window.__view.setData({ nodeCount: n, edges: [], labels: Array.from({ length: n }, (_, i) => (i < 3 ? "Rare " : "Common ") + i),
      nodeData: { team: Array(n).fill("red") } });
    Object.assign(window.__box, { limit: 50, resultFields: { label: "", team: "Team" }, showFooter: true });
  })()`);
  const look = () => page.evaluate(`(() => {
    const root = window.__box.shadowRoot, list = root.querySelector(".list"), items = [...root.querySelectorAll(".option")];
    const panel = root.querySelector(".panel").getBoundingClientRect(), shown = list.getBoundingClientRect();
    const active = root.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
    return { top: Math.round(panel.top), bottom: Math.round(panel.bottom), window: innerHeight, items: items.length,
      height: Math.round(shown.height), rows: +(shown.height / items[0].offsetHeight).toFixed(1), scrolls: list.scrollHeight > list.clientHeight + 1,
      footer: Math.round(root.querySelector(".footer").getBoundingClientRect().bottom),
      last: active !== undefined && active.top >= shown.top - 1 && active.bottom <= shown.bottom + 1 };
  })()`);

  await page.setViewport({ ...window0, height: 900 });
  await type("common");
  const usual = await look();
  check("results of several lines do not make the list higher than 420 pixels", usual.height === 420 && usual.scrolls, JSON.stringify(usual));
  await page.setViewport(window0);
  await page.evaluate("window.__box.style.setProperty('--sociogram-search-max-height', '2000px')");

  await type("common");
  await page.keyboard.press("ArrowUp"); // to the last result
  const small = await look();
  check("a list too long for the window ends inside it, footer and last result included",
    small.items === 37 && small.scrolls && small.bottom === small.window - 8 && small.footer <= small.bottom && small.last, JSON.stringify(small));

  await page.setViewport({ ...window0, height: 260 });
  await sleep(200);
  const lower = await look();
  await page.setViewport({ ...window0, height: 900 });
  await sleep(200);
  const high = await look();
  check("the open list follows the height of the window, up to maxVisibleItems",
    lower.window === 260 && lower.bottom === 252 && high.rows === 10 && high.scrolls, JSON.stringify([lower, high]));

  await type("rare");
  const few = await look();
  await page.evaluate("window.__box.maxVisibleItems = 2");
  await sleep(200);
  const two = await look();
  check("few results are shown without scrolling, unless maxVisibleItems is lower",
    few.rows === 3 && !few.scrolls && two.rows === 2 && two.scrolls, JSON.stringify([few, two]));

  await page.setViewport(window0);
  await page.evaluate("Object.assign(window.__box, { maxVisibleItems: 10, openUpwards: true }); Object.assign(window.__box.style, { top: 'auto', bottom: '4px' })");
  await type("common");
  const up = await look();
  check("a list that opens upwards ends inside the window too", up.top === 8 && up.scrolls, JSON.stringify(up));
  await page.evaluate("window.__box.style.bottom = (innerHeight - 40) + 'px'");
  await type("common");
  const cramped = await look();
  check("without any room the list keeps a usable height", cramped.rows > 1 && cramped.rows < 3 && cramped.scrolls, JSON.stringify(cramped));
}
