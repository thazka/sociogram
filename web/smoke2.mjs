import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { PNG } from "pngjs";
import { chromePath } from "./chrome.mjs";

const root = path.resolve(import.meta.dirname, "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".map": "application/json" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const file = path.join(root, url.pathname === "/" ? "web/demo.html" : url.pathname);
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: chromePath(),
  headless: true,
  args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist"],
});
try {
  // ---- main scenario at device pixel ratio 2
  const page = await browser.newPage();
  await page.setViewport({ width: 480, height: 360, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto(base + "/");
  await page.waitForFunction("window.__ready || window.__error", { timeout: 60000 });
  check("view created", await page.evaluate("!!window.__ready"), await page.evaluate("window.__error ?? ''"));

  const size = await page.evaluate("[document.getElementById('c').width, document.getElementById('c').height]");
  check("drawing buffer is device resolution (HiDPI)", size[0] === 960 && size[1] === 720, size.join("x"));

  await sleep(6000); // let the layout run and snapshots arrive
  const lit = async () => {
    const png = PNG.sync.read(await page.screenshot());
    let n = 0;
    for (let i = 0; i < png.data.length; i += 4) if (png.data[i] + png.data[i + 1] + png.data[i + 2] > 120) n++;
    return { n, w: png.width, h: png.height };
  };
  const shot = await lit();
  check("screenshot is 960x720 and shows the graph", shot.w === 960 && shot.h === 720 && shot.n > 500, `${shot.w}x${shot.h}, lit ${shot.n}`);
  fs.writeFileSync(path.join(import.meta.dirname, "shot-dpr2.png"), await page.screenshot());

  // hover: sweep the pointer until a node reports hover
  let hoverPos;
  for (let y = 40; y < 330 && !hoverPos; y += 6) {
    for (let x = 40; x < 440; x += 6) {
      await page.mouse.move(x, y);
      await sleep(4);
      const ev = await page.evaluate("window.__events.filter(e => e[0]==='hover' && e[1] !== null).length");
      if (ev > 0) { hoverPos = { x, y }; break; }
    }
  }
  check("hover event fires with a node index", !!hoverPos, hoverPos ? `${hoverPos.x},${hoverPos.y}` : "");
  check("cursor becomes a pointer over a node", hoverPos && (await page.evaluate("document.getElementById('c').style.cursor")) === "pointer");

  if (hoverPos) {
    await page.mouse.click(hoverPos.x, hoverPos.y);
    await sleep(50);
    const clicks = await page.evaluate("window.__events.filter(e => e[0]==='click')");
    check("click event fires with a valid node index", clicks.length === 1 && clicks[0][1] >= 0 && clicks[0][1] < 400, JSON.stringify(clicks));
  }

  // dragging pans without producing a click
  await page.evaluate("window.__events.length = 0");
  await page.mouse.move(240, 180);
  await page.mouse.down();
  await page.mouse.move(300, 220, { steps: 6 });
  await page.mouse.up();
  await sleep(200);
  check("dragging does not count as a click", (await page.evaluate("window.__events.filter(e => e[0]==='click').length")) === 0);

  // wheel zoom changes what is on screen
  const a = PNG.sync.read(await page.screenshot());
  await page.mouse.move(240, 180);
  await page.mouse.wheel({ deltaY: -400 });
  await sleep(300);
  const b = PNG.sync.read(await page.screenshot());
  let diff = 0;
  for (let i = 0; i < a.data.length; i += 4) if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1]) diff++;
  check("wheel zoom changes the picture", diff > 2000, `${diff} pixels differ`);

  // resize follows the CSS size at the device pixel ratio
  await page.evaluate("document.getElementById('c').style.width = '300px'; document.getElementById('c').style.height = '200px';");
  await sleep(400);
  const resized = await page.evaluate("[document.getElementById('c').width, document.getElementById('c').height]");
  check("resize keeps device resolution", resized[0] === 600 && resized[1] === 400, resized.join("x"));

  // screenshot() API
  const info = await page.evaluate(`(async () => {
    const blob = await window.__view.screenshot();
    const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    const bmp = await createImageBitmap(blob);
    return { type: blob.type, size: blob.size, head: Array.from(head), w: bmp.width, h: bmp.height };
  })()`);
  const pngSig = [137, 80, 78, 71, 13, 10, 26, 10];
  check("screenshot() returns a PNG at buffer size", JSON.stringify(info.head) === JSON.stringify(pngSig) && info.w === 600 && info.h === 400, JSON.stringify({ w: info.w, h: info.h, size: info.size }));

  // whenIdle(): resolves once the GPU has finished, repeatedly
  const idle = await page.evaluate(`(async () => {
    const t = performance.now();
    await window.__view.whenIdle();
    await window.__view.whenIdle();
    return performance.now() - t;
  })()`);
  check("whenIdle() resolves (twice in a row)", idle >= 0 && idle < 10000, `${Math.round(idle)} ms`);

  // two isolated nodes that are really inside the canvas (earlier checks panned, zoomed and resized it)
  const pair = await page.evaluate(`(() => {
    const v = window.__view;
    const r = document.querySelector("canvas").getBoundingClientRect();
    const pts = [];
    for (let i = 0; i < 400; i++) {
      const p = v.nodeScreenPosition(i);
      if (p === undefined) break;
      if (p.x > r.left + 30 && p.x < r.right - 30 && p.y > r.top + 30 && p.y < r.bottom - 30) pts.push({ i, x: p.x, y: p.y });
    }
    const alone = (a) => pts.every((b) => b.i === a.i || Math.hypot(a.x - b.x, a.y - b.y) > 25);
    const a = pts.find(alone);
    const b = a && pts.find((p) => alone(p) && Math.hypot(p.x - a.x, p.y - a.y) > 120);
    return a && b ? { a, b } : null;
  })()`);
  check("two isolated nodes are on the canvas for the pointer checks", pair !== null, JSON.stringify(pair));
  if (pair !== null) {
    // drag node a: it follows the pointer, the camera (and the far node b) do not move
    await page.mouse.move(pair.a.x, pair.a.y);
    await page.mouse.down();
    await page.mouse.move(pair.a.x + 40, pair.a.y + 25, { steps: 8 });
    // Measure while the pointer is still down: after release the node rejoins the layout
    // and its links pull it back, by design.
    await sleep(400);
    const held = await page.evaluate(`(() => ({ a: window.__view.nodeScreenPosition(${pair.a.i}), b: window.__view.nodeScreenPosition(${pair.b.i}) }))()`);
    await page.mouse.up();
    check(
      "dragging a node moves that node, not the camera",
      Math.hypot(held.a.x - (pair.a.x + 40), held.a.y - (pair.a.y + 25)) < 20 && Math.hypot(held.b.x - pair.b.x, held.b.y - pair.b.y) < 20,
      JSON.stringify({ dragged: [held.a.x - pair.a.x, held.a.y - pair.a.y], control: [held.b.x - pair.b.x, held.b.y - pair.b.y] }),
    );
    await sleep(400);

    // rectangle tool: drag over the whole canvas selects nodes and reports it
    await page.evaluate(`(() => { window.__sel = null; window.__view.on("selectionChange", (e) => { window.__sel = e; }); window.__view.setSelectionTool("rectangle"); })()`);
    const box = await page.evaluate(`(() => { const r = document.querySelector("canvas").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    await page.mouse.move(box.x + 4, box.y + 4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.w - 4, box.y + box.h - 4, { steps: 6 });
    await page.mouse.up();
    await sleep(200);
    const selected = await page.evaluate(`(() => window.__sel ? { n: window.__sel.nodes.length, links: window.__sel.linkCount } : null)()`);
    check("rectangle tool selects nodes and emits selectionChange", selected !== null && selected.n > 0, JSON.stringify(selected));
    await page.screenshot({ path: path.join(import.meta.dirname, "shot-selection.png") });

    // a small selection: everything else is dimmed (look at shot-selection-single.png)
    await page.evaluate(`window.__view.setSelection([${pair.a.i}])`);
    await sleep(200);
    await page.screenshot({ path: path.join(import.meta.dirname, "shot-selection-single.png") });

    // back to no tool: clicking empty canvas clears the selection
    await page.evaluate(`window.__view.setSelectionTool("none")`);
    await page.mouse.click(box.x + 3, box.y + 3);
    await sleep(150);
    const cleared = await page.evaluate(`window.__view.getSelection().length`);
    check("clicking empty canvas clears the selection", cleared === 0, String(cleared));

    // pin node b, then let the layout run: it must not move
    await page.evaluate(`window.__view.setPinnedNodes([${pair.b.i}])`);
    await sleep(500); // the pin lands and the position snapshot catches up
    const p0 = await page.evaluate(`window.__view.nodeScreenPosition(${pair.b.i})`);
    await page.evaluate(`window.__view.reheat()`);
    await sleep(1500);
    const p1 = await page.evaluate(`window.__view.nodeScreenPosition(${pair.b.i})`);
    check("a pinned node stays put while the layout runs", Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1.5, `${(p1.x - p0.x).toFixed(2)}, ${(p1.y - p0.y).toFixed(2)}`);
  }

  const badIndices = await page.evaluate(`(() => { const r = []; for (const v of [[1e9], [1.5], [-1]]) { try { window.__view.setPinnedNodes(v); r.push("no error"); } catch (e) { r.push(e instanceof RangeError ? "RangeError" : "other: " + e.message); } } return r; })()`);
  check("unknown or malformed node indices throw a RangeError", badIndices.every((r) => r === "RangeError"), JSON.stringify(badIndices));
  await page.evaluate(`window.__view.setPinnedNodes([])`);

  // simulation controls: pause freezes, step moves once, resume moves, events fire in order
  const positionsNow = () => page.evaluate(`[0, 1, 2, 3, 4].map((i) => window.__view.nodeScreenPosition(i))`);
  const moved = (a, b) => a.reduce((m, p, i) => Math.max(m, Math.hypot(p.x - b[i].x, p.y - b[i].y)), 0);
  await page.evaluate(`(() => {
    const v = window.__view;
    window.__events7 = [];
    window.__ticks = 0;
    for (const n of ["simulationStart", "simulationPause", "simulationResume", "simulationEnd"]) v.on(n, () => window.__events7.push(n));
    v.on("simulationTick", () => window.__ticks++);
    v.startSimulation(1);
  })()`);
  await sleep(300);
  await page.evaluate(`window.__view.pauseSimulation()`);
  await sleep(400);
  const frozenA = await positionsNow();
  await sleep(600);
  check("pause freezes the layout", moved(frozenA, await positionsNow()) < 0.01 && (await page.evaluate(`window.__view.simulationState`)) === "paused");
  await page.evaluate(`window.__ticks = 0; window.__view.stepSimulation()`);
  await sleep(500);
  const stepped = await positionsNow();
  const ticks = await page.evaluate(`window.__ticks`);
  await sleep(500);
  check("step runs one layout step and stops", ticks === 1 && moved(stepped, await positionsNow()) < 0.01 && (await page.evaluate(`window.__view.simulationState`)) === "stopped", `ticks ${ticks}`);
  check("step actually moved the graph", moved(frozenA, stepped) > 0.001);
  // Disturb the graph first: reheating a layout that is at rest barely moves it.
  await page.evaluate(`window.__view.setLayoutSettings({ linkDistance: 70 }); window.__view.pauseSimulation()`);
  await sleep(300);
  const beforeResume = await positionsNow();
  await page.evaluate(`window.__view.resumeSimulation()`);
  await sleep(600);
  check("resume moves the graph again", moved(beforeResume, await positionsNow()) > 0.5);
  await page.evaluate(`window.__view.stopSimulation(); window.__view.setLayoutSettings({ linkDistance: 30 }); window.__view.stopSimulation()`);
  await sleep(200);
  const beforeStart = await positionsNow();
  const progressStopped = await page.evaluate(`window.__view.simulationProgress`);
  await page.evaluate(`window.__tick = null; window.__view.on("simulationTick", (e) => (window.__tick = e)); window.__view.startSimulation(1)`);
  const hoverAt = (await positionsNow())[0];
  await page.mouse.move(hoverAt.x, hoverAt.y);
  await sleep(600);
  check("start moves the graph again", moved(beforeStart, await positionsNow()) > 0.5);
  const tick = await page.evaluate(`window.__tick`);
  check("a tick carries the energy", tick !== null && tick.energy > 0 && tick.energy <= 1, JSON.stringify(tick));
  check("progress is 1 when stopped", progressStopped === 1, String(progressStopped));
  // The hovered node moves while the layout runs, so only check the shape when one is reported.
  check(
    "a hovered node in a tick has an index and a position",
    tick === null || tick.hoveredIndex === undefined || (Number.isInteger(tick.hoveredIndex) && Number.isFinite(tick.hoveredPosition.x)),
    JSON.stringify(tick),
  );
  const created = await page.evaluate(`(async () => {
    const { SociogramView } = await import("/packages/sociogram/dist/index.js");
    const c = document.createElement("canvas");
    c.style.cssText = "position:fixed;right:0;bottom:0;width:160px;height:120px";
    document.body.appendChild(c);
    const v = await SociogramView.create(c, { simulationEnabled: false, layout: { linkDistance: 55 } });
    v.setData({ nodeCount: 2, edges: [0, 1] });
    const result = [v.simulationAvailable, v.getLayoutSettings().linkDistance, v.simulationState, v.simulationProgress];
    v.destroy();
    c.remove();
    return JSON.stringify(result);
  })()`);
  check("create options apply: switched off, with the given setting", created === '[false,55,"stopped",1]', created);
  await page.evaluate(`window.__view.pauseSimulation(); window.__view.resumeSimulation(); window.__view.stopSimulation()`);
  await sleep(300);
  const order = await page.evaluate(`window.__events7.slice(-4).join(",")`);
  check("simulation events arrive in order", order === "simulationPause,simulationResume,simulationEnd" || order.endsWith("simulationPause,simulationResume,simulationEnd"), order);
  const stopped = await positionsNow();
  await page.evaluate(`window.__view.setLayoutSettings({ linkDistance: 90 })`);
  await sleep(1000);
  check("changing a setting moves a stopped graph", moved(stopped, await positionsNow()) > 0.5);
  const settingsError = await page.evaluate(`(() => { const r = []; for (const p of [{ friction: 1 }, { gravty: 1 }]) { try { window.__view.setLayoutSettings(p); r.push("no error"); } catch (e) { r.push(e instanceof RangeError ? "RangeError" : e.message); } } return r.join(); })()`);
  check("bad settings throw a RangeError", settingsError === "RangeError,RangeError", settingsError);
  await page.evaluate(`window.__view.setSimulationEnabled(false)`);
  await sleep(400);
  const off = await positionsNow();
  await page.evaluate(`window.__view.reheat()`);
  await sleep(700);
  check("a switched-off simulation does not move", moved(off, await positionsNow()) < 0.01);
  await page.evaluate(`window.__view.setSimulationEnabled(true); window.__view.setLayoutSettings({ linkDistance: 30 })`);


  // a still graph is not redrawn, but its picture stays on screen and still reacts to changes
  await page.evaluate(`window.__view.stopSimulation()`);
  await sleep(600);
  const onScreen = async () => {
    const png = PNG.sync.read(await page.screenshot());
    let n = 0;
    for (let i = 0; i < png.data.length; i += 4) if (png.data[i] + png.data[i + 1] + png.data[i + 2] > 90) n++;
    return { png, n };
  };
  const still1 = await onScreen();
  await sleep(1200);
  const still2 = await onScreen();
  check("a still graph keeps its picture on screen", still1.n > 500 && Math.abs(still1.n - still2.n) < 5, `${still1.n} then ${still2.n} lit pixels`);
  await page.mouse.move(240, 180);
  await page.mouse.wheel({ deltaY: -300 });
  await sleep(300);
  const zoomed = await onScreen();
  let zoomDiff = 0;
  for (let i = 0; i < still2.png.data.length; i += 4) if (still2.png.data[i] !== zoomed.png.data[i] || still2.png.data[i + 1] !== zoomed.png.data[i + 1]) zoomDiff++;
  check("a still graph redraws when the camera changes", zoomDiff > 2000, `${zoomDiff} pixels differ`);
  await page.evaluate(`window.__view.setSelection([0, 1, 2])`);
  await sleep(300);
  const selected = await onScreen();
  let selDiff = 0;
  for (let i = 0; i < zoomed.png.data.length; i += 4) if (zoomed.png.data[i] !== selected.png.data[i] || zoomed.png.data[i + 1] !== selected.png.data[i + 1]) selDiff++;
  check("a still graph redraws when the selection changes", selDiff > 500, `${selDiff} pixels differ`);
  await page.evaluate(`window.__view.clearSelection(); window.__view.setSimulationEnabled(true); window.__view.setLayoutSettings({ linkDistance: 30 })`);

  // ---- camera: animated moves, user input wins, conversions, scaled screenshots
  await page.evaluate(`window.__view.setSelectionTool("none"); window.__view.clearSelection(); window.__view.pauseSimulation()`);
  await sleep(500); // positions are still, and the snapshot has caught up
  await page.evaluate(`(() => {
    window.__cam = [];
    window.__camOff = window.__view.on("cameraChange", (e) => window.__cam.push({ t: performance.now(), zoom: e.zoom, x: e.x, y: e.y }));
    window.__view.fitView({ duration: 0 });
  })()`);
  await sleep(150);
  const z0 = await page.evaluate("window.__view.getZoom()");
  check("fitView({ duration: 0 }) jumps and reports the camera", z0 > 0 && (await page.evaluate("window.__cam.length")) >= 1, `zoom ${z0.toFixed(3)}`);

  // an animation passes through the middle and ends exactly on the target
  await page.evaluate(`window.__cam.length = 0; window.__view.setZoom(${z0 * 3}, { duration: 400 })`);
  await sleep(900);
  const anim = await page.evaluate(`(() => ({ zooms: window.__cam.map((c) => c.zoom), z: window.__view.getZoom() }))()`);
  const mids = anim.zooms.filter((z) => z > z0 * 1.05 && z < z0 * 2.95);
  const rising = anim.zooms.every((z, i) => i === 0 || z >= anim.zooms[i - 1] - 1e-6);
  check("an animated zoom passes through the middle", mids.length >= 3 && rising, `${anim.zooms.length} frames, ${mids.length} between`);
  check("an animated zoom ends on the target", Math.abs(anim.z - z0 * 3) < z0 * 0.001, `${anim.z} vs ${z0 * 3}`);
  await sleep(300);
  const quiet = await page.evaluate("window.__cam.length");
  await sleep(400);
  check("a still camera reports nothing more", (await page.evaluate("window.__cam.length")) === quiet);

  // the user wins: a wheel turn during an animation stops it where it is
  await page.evaluate(`window.__view.fitView({ duration: 0 }); window.__cam.length = 0; window.__view.setZoom(${z0 * 8}, { duration: 1200 })`);
  await sleep(350);
  const cbox = await page.evaluate(`(() => { const r = document.querySelector("canvas").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await page.mouse.move(cbox.x, cbox.y);
  await page.mouse.wheel({ deltaY: 100 });
  await sleep(200);
  const atWheel = await page.evaluate("window.__view.getZoom()");
  await sleep(1500);
  const later = await page.evaluate("window.__view.getZoom()");
  check("a wheel turn stops an animation", Math.abs(later - atWheel) < atWheel * 1e-4 && later < z0 * 7, `${atWheel} then ${later}`);
  const jump = await page.evaluate(`(() => { const z = window.__cam.map((c) => c.zoom); let worst = 0; for (let i = 1; i < z.length; i++) worst = Math.max(worst, Math.abs(Math.log(z[i] / z[i - 1]))); return worst; })()`);
  check("no frame jumps when the user interrupts", jump < 0.35, `largest step x${Math.exp(jump).toFixed(2)}`);

  // conversions: world and screen agree, a node can be centred
  const conv = await page.evaluate(`(() => {
    const v = window.__view;
    const p = v.worldToScreen(12.5, -3);
    const w = v.screenToWorld(p.x, p.y);
    v.zoomToNode(0, { duration: 0 });
    const r = document.querySelector("canvas").getBoundingClientRect();
    const n = v.nodeScreenPosition(0);
    return { w, dx: n.x - r.left - r.width / 2, dy: n.y - r.top - r.height / 2, r: v.worldToScreenRadius(2) / v.getZoom() };
  })()`);
  check("screenToWorld undoes worldToScreen", Math.abs(conv.w.x - 12.5) < 1e-2 && Math.abs(conv.w.y + 3) < 1e-2, JSON.stringify(conv.w));
  check("zoomToNode puts the node in the middle", Math.abs(conv.dx) < 1 && Math.abs(conv.dy) < 1, `${conv.dx.toFixed(2)}, ${conv.dy.toFixed(2)}`);
  check("worldToScreenRadius follows the zoom", Math.abs(conv.r - 2) < 1e-3, String(conv.r));

  // bad camera input is a RangeError and changes nothing
  const badCam = await page.evaluate(`(async () => {
    const v = window.__view;
    const before = v.getZoom();
    const calls = [() => v.fitView({ duration: -1 }), () => v.fitView({ padding: 0.5 }), () => v.fitViewToNodes([]), () => v.fitViewToNodes([1e9]),
      () => v.fitViewToPoints([1]), () => v.zoomToNode(-1), () => v.setZoom(0), () => v.screenshot({ scale: 0 })];
    const out = [];
    for (const f of calls) { try { await f(); out.push("no error"); } catch (e) { out.push(e instanceof RangeError ? "ok" : String(e)); } }
    return { out, same: v.getZoom() === before };
  })()`);
  check("bad camera input throws RangeError and changes nothing", badCam.out.every((o) => o === "ok") && badCam.same, JSON.stringify(badCam.out));

  // a scaled screenshot is bigger and shows the same view
  const shots = await page.evaluate(`(async () => {
    const v = window.__view;
    v.fitView({ duration: 0 });
    await new Promise((r) => setTimeout(r, 200));
    const read = async (options) => {
      const bmp = await createImageBitmap(await v.screenshot(options));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
      const bg = [d[0], d[1], d[2]];
      let lit = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] !== bg[0] || d[i + 1] !== bg[1] || d[i + 2] !== bg[2]) lit++;
      return { w: bmp.width, h: bmp.height, lit };
    };
    const one = await read();
    const two = await read({ scale: 2 });
    let huge = "no error";
    try { await v.screenshot({ scale: 100 }); } catch (e) { huge = e instanceof RangeError ? "RangeError" : String(e); }
    const again = await read();
    return { one, two, huge, again };
  })()`);
  check("screenshot({ scale: 2 }) is twice the size", shots.two.w === shots.one.w * 2 && shots.two.h === shots.one.h * 2, `${shots.one.w}x${shots.one.h} -> ${shots.two.w}x${shots.two.h}`);
  const coverage = shots.two.lit / Math.max(shots.one.lit, 1);
  check("a scaled screenshot shows the same graph, sharper", coverage > 3 && coverage < 5.5, `covered pixels x${coverage.toFixed(2)}`);
  check("an oversized screenshot is a RangeError and the next one works", shots.huge === "RangeError" && shots.again.w === shots.one.w, shots.huge);

  await page.evaluate(`window.__camOff(); window.__view.resumeSimulation()`);

  // ---- labels: DOM layer, priority, selection dimming, CSS variables, screenshots
  const labelSetup = await page.evaluate(`(async () => {
    const v = window.__view;
    v.setSelectionTool("none");
    v.setSimulationEnabled(false); // gravity would pull these unlinked nodes together
    const labels = Array.from({ length: 30 }, (_, i) => "node " + i);
    const positions = new Float32Array(60);
    for (let i = 0; i < 30; i++) { positions[2 * i] = (i % 5) * 500; positions[2 * i + 1] = Math.floor(i / 5) * 200; }
    v.setData({ nodeCount: 30, edges: [], positions, labels, labelWeights: Array.from({ length: 30 }, (_, i) => i) });
    v.setLabels({ maxLabels: 5 });
    v.fitView({ duration: 0 });
    await new Promise((r) => setTimeout(r, 600));
    return true;
  })()`);
  const shown = () => page.evaluate(`(() => {
    const layer = document.querySelector("canvas").nextElementSibling;
    if (!layer) return null;
    return Array.from(layer.children).filter((c) => c.style.display !== "none").map((c) => ({ text: c.textContent, opacity: c.style.opacity, transform: c.style.transform, color: getComputedStyle(c).color }));
  })()`);
  let items = await shown();
  const top5 = (items ?? []).map((i) => i.text).sort().join(",");
  check("the five heaviest nodes are labelled", labelSetup && top5 === "node 25,node 26,node 27,node 28,node 29", top5);
  check("labels are not dimmed without a selection", (items ?? []).every((i) => i.opacity === ""));

  const before = (items ?? []).find((i) => i.text === "node 27")?.transform;
  await page.evaluate(`window.__view.setZoom(window.__view.getZoom() * 1.4, { duration: 0 })`);
  await sleep(300);
  items = await shown();
  const after = (items ?? []).find((i) => i.text === "node 27")?.transform;
  check("labels follow the camera", before !== undefined && after !== undefined && before !== after, `${before} -> ${after}`);
  await page.evaluate(`window.__view.fitView({ duration: 0 })`);
  await sleep(300);

  await page.evaluate(`window.__view.setSelection([0])`);
  await sleep(300);
  items = await shown();
  const byText = Object.fromEntries((items ?? []).map((i) => [i.text, i.opacity]));
  check("a selection labels the selected node and dims the others", byText["node 0"] === "" && byText["node 29"] === "0.2", JSON.stringify(byText));
  await page.evaluate(`window.__view.setLabels({ showUnselected: false })`);
  await sleep(300);
  items = await shown();
  check("showUnselected: false leaves only the selected label", (items ?? []).length === 1 && items[0].text === "node 0", JSON.stringify(items));
  await page.evaluate(`window.__view.setLabels({ showUnselected: true }); window.__view.clearSelection()`);

  await page.evaluate(`document.querySelector("canvas").parentElement.style.setProperty("--sociogram-label-color", "rgb(255, 0, 0)")`);
  await sleep(200);
  items = await shown();
  check("labels are styled by CSS variables", (items ?? []).length > 0 && items.every((i) => i.color === "rgb(255, 0, 0)"), items?.[0]?.color);

  await page.evaluate(`window.__view.setAnnotations([{ x: 1000, y: 500, text: "centre note" }])`);
  await sleep(300);
  items = await shown();
  check("an annotation is drawn at its world position", (items ?? []).some((i) => i.text === "centre note"));
  await page.evaluate(`window.__view.setAnnotations([])`);

  // screenshots carry the labels, scaled with the picture
  const shotsL = await page.evaluate(`(async () => {
    const v = window.__view;
    const read = async (options) => {
      const bmp = await createImageBitmap(await v.screenshot(options));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      return { w: bmp.width, h: bmp.height, d: g.getImageData(0, 0, bmp.width, bmp.height).data };
    };
    const withLabels = await read();
    const without = await read({ labels: false });
    const big = await read({ scale: 2 });
    let red = 0;
    for (let i = 0; i < big.d.length; i += 4) if (big.d[i] > 200 && big.d[i + 1] < 60 && big.d[i + 2] < 60) red++;
    let diff = 0;
    for (let i = 0; i < withLabels.d.length; i += 4) if (withLabels.d[i] !== without.d[i] || withLabels.d[i + 1] !== without.d[i + 1] || withLabels.d[i + 2] !== without.d[i + 2]) diff++;
    return { diff, redBig: red, w: big.w, base: withLabels.w };
  })()`);
  check("a screenshot contains the labels", shotsL.diff > 300, `${shotsL.diff} pixels differ from the picture without labels`);
  check("a scaled screenshot draws the labels in the label colour", shotsL.w === shotsL.base * 2 && shotsL.redBig > 300, `${shotsL.redBig} red pixels`);

  // bad input changes nothing
  const badLabels = await page.evaluate(`(() => {
    const v = window.__view;
    const calls = [() => v.setLabels({ maxLabels: -1 }), () => v.setLabels({ nope: 1 }), () => v.setData({ nodeCount: 3, edges: [], labels: ["a"] }),
      () => v.setData({ nodeCount: 2, edges: [], labelWeights: [1, NaN] }), () => v.setAnnotations([{ x: NaN, y: 0, text: "x" }]), () => v.setFocusedNode(-2)];
    return calls.map((f) => { try { f(); return "no error"; } catch (e) { return e instanceof RangeError ? "ok" : String(e); } });
  })()`);
  check("bad label input throws RangeError", badLabels.every((o) => o === "ok"), JSON.stringify(badLabels));
  items = await shown();
  check("the graph and its labels survive bad input", (items ?? []).length >= 5);

  await page.evaluate(`window.__view.setLabels({ show: false })`);
  await sleep(300);
  items = await shown();
  check("show: false removes the labels", (items ?? []).length === 0, String((items ?? []).length));
  await page.evaluate(`window.__view.setLabels({ show: true }); document.querySelector("canvas").parentElement.style.removeProperty("--sociogram-label-color")`);

  // invalid data is rejected and does not break the view
  const bad = await page.evaluate(`(() => { try { window.__view.setData({ nodeCount: 2, edges: [0, 9] }); return "no error"; } catch (e) { return e.message; } })()`);
  check("invalid data throws a clear error", /invalid graph/i.test(bad), bad);
  await sleep(200);
  check("render loop survives invalid data", await page.evaluate("window.__events.filter(e => e[0]==='error').length === 0"));

  // link fade API: valid modes work, invalid ranges are rejected with a clear error
  const fadeApi = await page.evaluate(`(() => {
    const v = window.__view;
    const out = { ok: true, errors: [] };
    try { v.setLinkFade("auto"); v.setLinkFade("off"); v.setLinkFade({ startPx: 50, endPx: 200 }); v.setLinkFade("auto"); } catch (e) { out.ok = false; out.errors.push(String(e)); }
    const bad = [{ startPx: 200, endPx: 50 }, { startPx: -1, endPx: 10 }, { startPx: NaN, endPx: 10 }, { startPx: 10, endPx: Infinity }];
    out.rejected = bad.map((m) => { try { v.setLinkFade(m); return false; } catch (e) { return e instanceof RangeError; } });
    return out;
  })()`);
  check("setLinkFade accepts auto / off / a range", fadeApi.ok, fadeApi.errors.join("; "));
  check("setLinkFade rejects invalid ranges with RangeError", fadeApi.rejected.every(Boolean), JSON.stringify(fadeApi.rejected));

  // destroy is idempotent
  const destroyed = await page.evaluate(`(() => { const v = window.__view; v.destroy(); v.destroy(); let threw = false; try { v.setData({ nodeCount: 0, edges: [] }); } catch { threw = true; } return { d: v.destroyed, threw }; })()`);
  check("destroy() twice is safe and later calls throw", destroyed.d && destroyed.threw);
  await page.close();

  // ---- no WebGPU
  const p2 = await browser.newPage();
  await p2.evaluateOnNewDocument("Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }); delete Navigator.prototype.gpu;");
  await p2.goto(base + "/");
  await p2.waitForFunction("window.__ready || window.__error", { timeout: 30000 });
  const err = await p2.evaluate("window.__error ?? ''");
  check("clear error when WebGPU is missing", err.startsWith("WebGpuUnsupportedError"), err);
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed === 0 ? `\nALL ${results.length} CHECKS PASSED` : `\n${failed} of ${results.length} CHECKS FAILED`);
process.exitCode = failed === 0 ? 0 : 1;
