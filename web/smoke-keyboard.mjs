// Browser checks for the keyboard on the graph, with real key presses.
// Run by smoke2.mjs, which owns the page and the view.

export async function keyboardChecks(page, check, sleep) {
  const text = (...all) => JSON.stringify(all);
  await page.evaluate(`(async () => {
    const v = window.__view;
    const canvas = document.querySelector("canvas");
    v.setSelectionTool("none");
    v.setSimulationEnabled(false);
    // A cross, 0 in the middle, and 5 far to the right. 0 is linked to 1 and 3.
    v.setData({ nodeCount: 6, edges: [0, 1, 0, 3], positions: new Float32Array([0, 0, 60, 0, 0, 60, -60, 0, 0, -60, 2000, 0]), sizes: new Float32Array(6).fill(8), labels: ["Mid", "Right", "Up", "Left", "Down", "Far"] });
    v.setZoom(1, { duration: 0 });
    v.zoomToNode(0, { duration: 0 });
    await v.whenIdle();
    const before = document.createElement("button");
    before.id = "before";
    canvas.before(before);
    window.__keys = [];
    window.__keyOffs = ["nodeFocus", "nodeClick"].map((name) => v.on(name, (i) => window.__keys.push([name, i])));
    before.focus();
  })()`);
  const state = () =>
    page.evaluate(`(() => {
      const canvas = document.querySelector("canvas"), c = canvas.getBoundingClientRect();
      const spoken = document.querySelector("canvas ~ [aria-live]"), ring = spoken.previousElementSibling.firstElementChild;
      const r = ring.getBoundingClientRect();
      return { events: window.__keys.splice(0), focus: document.activeElement === canvas, spoken: spoken.textContent, ring: r.width === 0 ? null : [r.left + r.width / 2 - c.left, r.top + r.height / 2 - c.top, r.width / 2],
        selection: [...window.__view.getSelection()], zoom: window.__view.getZoom(), scroll: scrollY };
    })()`);
  const press = async (...keys) => {
    for (const k of keys) await page.keyboard.press(k);
    // The ring moves with the next frame, and that can be late.
    await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    await sleep(60);
    return state();
  };
  const at = async (node) => {
    const [x, y] = [[0, 0], [60, 0], [0, 60], [-60, 0], [0, -60], [2000, 0]][node];
    return page.evaluate(`window.__view.worldToScreen(${x}, ${y})`);
  };
  const ringed = async (s, node) => {
    const p = await at(node);
    return s.ring !== null && Math.abs(s.ring[0] - p.x) < 1 && Math.abs(s.ring[1] - p.y) < 1;
  };

  // Room to scroll, which the arrows would do.
  await page.evaluate("document.body.style.minHeight = '3000px'");
  const tab = await press("Tab");
  check("Tab reaches the graph, rings a node and says what it is", tab.focus && (await ringed(tab, 0)) && tab.ring[2] > 8 && tab.spoken === "Mid, linked to 2 nodes", text(tab));
  const seen = [];
  for (const [k, node] of [["ArrowRight", 1], ["ArrowLeft", 0], ["ArrowUp", 2], ["ArrowDown", 0], ["ArrowDown", 4], ["ArrowUp", 0], ["ArrowLeft", 3]]) {
    const s = await press(k);
    seen.push((await ringed(s, node)) && s.events.join() === `nodeFocus,${node}`);
  }
  check("the arrows go where they point on the screen, and the page does not scroll", seen.every(Boolean) && (await state()).scroll === tab.scroll, text(seen, tab.scroll));
  await press("ArrowRight");
  const links = [await press("n"), await press("n"), await press("n"), await press("Shift+N".slice(-1))].map((s) => s.events.flat().filter((e) => typeof e === "number"));
  check("N goes round the linked nodes", text(links) === text([[1], [3], [1], [3]]), text(links));

  await press("ArrowRight"); // back in the middle
  const enter = await press("Enter");
  check("Enter clicks like the mouse: an event, the node and those linked to it", text(enter.events) === text([["nodeClick", 0]]) && enter.selection.join() === "0,1,3" && enter.spoken.endsWith(", selected"), text(enter));
  await press("ArrowUp");
  await page.keyboard.down("Shift");
  const added = await press("Space");
  await page.keyboard.up("Shift");
  const cleared = await press("Escape");
  check("Shift adds to the selection and Escape clears it", added.selection.join() === "0,1,2,3" && cleared.selection.length === 0 && cleared.spoken === "Up, linked to 0 nodes", text(added.selection, cleared));

  await press("ArrowDown", "ArrowRight", "ArrowRight");
  await sleep(500);
  const far = await state();
  check("a node outside the view is brought into it", (await ringed(far, 5)) && far.ring[0] > 0 && far.ring[0] < (await page.evaluate("document.querySelector('canvas').clientWidth")) && far.spoken.startsWith("Far"), text(far));
  const zoomed = await press("+");
  const still = await ringed(zoomed, 5);
  const back = await press("-");
  check("+ and - zoom around the node", Math.abs(zoomed.zoom / far.zoom - 1.25) < 0.01 && still && Math.abs(zoomed.ring[0] - far.ring[0]) < 1 && Math.abs(back.zoom - far.zoom) < 0.01, text(far.zoom, zoomed, back.zoom));
  await page.keyboard.down("Shift");
  const moved = await press("ArrowRight");
  await page.keyboard.up("Shift");
  await press("0");
  // The camera glides there; how long that takes depends on the computer.
  let all, before;
  for (let i = 0; i < 50 && (all === undefined || text(all) !== text(before)); i++) {
    before = all;
    await sleep(200);
    all = [await at(3), await at(5)];
  }
  const width = await page.evaluate("document.querySelector('canvas').clientWidth");
  check("Shift and an arrow move the view, 0 shows everything", Math.abs(back.ring[0] - moved.ring[0] - 60) < 1 && all[0].x > 0 && all[1].x < width, text(back.ring, moved.ring, all));

  // The graph changes under the keyboard: node 0 goes, so 5 becomes 4.
  const change = await page.evaluate(`(() => { window.__view.updateData({ removeNodes: [0] }); return window.__keys.splice(0); })()`);
  await sleep(100);
  const kept = await ringed(await state(), 5);
  const gone = await page.evaluate(`(() => { window.__view.updateData({ removeNodes: [4] }); return window.__keys.splice(0); })()`);
  await sleep(100);
  check("the ring goes with its node when the graph changes, and away with it", text(change) === text([["nodeFocus", 4]]) && kept && text(gone) === text([["nodeFocus", null]]) && (await state()).ring === null, text(change, kept, gone));

  await press("ArrowLeft");
  await page.evaluate(`(() => { const after = document.createElement("button"); after.id = "after"; document.body.append(after); })()`);
  const left = await press("Tab");
  check("Tab leaves the graph and takes the ring along", !left.focus && left.ring === null && left.events.at(-1)?.[1] === null, text(left));
  // Nodes 1 to 4 of the cross are left, now called 0 to 3. Click the one on the right.
  await page.evaluate("scrollTo(0, 0); window.__view.setZoom(1, { duration: 0 }); window.__view.zoomToNode(0, { duration: 0 })");
  await sleep(300);
  const c = await page.evaluate("(({ left, top }) => ({ left, top }))(document.querySelector('canvas').getBoundingClientRect())");
  const right = await at(1);
  await page.mouse.click(c.left + right.x, c.top + right.y);
  await sleep(60);
  const mouse = await state();
  const on = await press("ArrowLeft");
  check("a mouse click brings no ring, and the arrows go on from the clicked node", mouse.focus && mouse.ring === null && mouse.events.join() === "nodeClick,0" && on.events[0]?.[0] === "nodeFocus" && on.events[0][1] !== 0 && on.ring !== null, text(mouse, on));

  const wired = await page.evaluate(`(async () => {
    const { SociogramView } = await import("/packages/sociogram/dist/index.js");
    const names = ["tabindex", "role", "aria-label"];
    const out = [];
    for (const [keyboard, own] of [[undefined, null], [false, null], [{ label: "Graf" }, null], [true, "Mine"]]) {
      const box = document.createElement("div");
      const canvas = document.createElement("canvas");
      if (own !== null) canvas.setAttribute("aria-label", own);
      box.append(canvas);
      document.body.append(box);
      const v = await SociogramView.create(canvas, { keyboard });
      const during = names.map((n) => canvas.getAttribute(n));
      v.destroy();
      out.push([during, names.map((n) => canvas.getAttribute(n)), box.childElementCount]);
      box.remove();
    }
    window.__keyOffs.forEach((off) => off());
    document.getElementById("before").remove();
    document.getElementById("after").remove();
    document.body.style.minHeight = "";
    scrollTo(0, 0);
    return out;
  })()`);
  const none = [null, null, null];
  check(
    "the canvas has a name and a role unless the keyboard is off, and gets back what it had",
    text(wired) === text([[["0", "application", "Graph. Arrow keys move between nodes, Enter selects."], none, 1], [none, none, 1], [["0", "application", "Graf"], none, 1], [["0", "application", "Mine"], [null, null, "Mine"], 1]]),
    text(wired),
  );
}

/** What a key press costs on a large graph. */
export async function keyboardSpeedChecks(page, check) {
  // The slowest of 40. Each is measured in
  // three rounds and its best time counts, so a pause of the computer is not a slow key.
  const ms = await page.evaluate(`(async () => {
    const n = 100000, v = window.__view, canvas = document.querySelector("canvas");
    const positions = Float32Array.from({ length: 2 * n }, () => (Math.random() - 0.5) * 4000);
    v.setData({ nodeCount: n, edges: Uint32Array.from({ length: 2 * n }, () => Math.floor(Math.random() * n)), positions });
    await v.whenIdle();
    const times = Array(40).fill(Infinity);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 40; i++) {
        const from = performance.now();
        canvas.dispatchEvent(new KeyboardEvent("keydown", { key: ["ArrowRight", "ArrowUp", "ArrowLeft", "n"][i % 4] }));
        times[i] = Math.min(times[i], performance.now() - from);
      }
      canvas.dispatchEvent(new PointerEvent("pointerdown", { button: 1 }));
    }
    return times.sort((a, b) => a - b);
  })()`);
  check("a key press on 100,000 nodes fits in a frame", ms.at(-1) < 16, `middle ${ms[20].toFixed(2)} ms, slowest ${ms.at(-1).toFixed(2)} ms`);
}
