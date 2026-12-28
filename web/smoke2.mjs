import { updateChecks } from "./smoke-update.mjs";
import { clusterChecks } from "./smoke-clusters.mjs";
import { collisionChecks } from "./smoke-collision.mjs";
import { frameChecks } from "./smoke-frames.mjs";
import { searchChecks } from "./smoke-search.mjs";
import { hoverChecks } from "./smoke-hover.mjs";
import { loaderChecks } from "./smoke-loaders.mjs";
import { workerChecks } from "./smoke-workers.mjs";
import { searchBoxChecks } from "./smoke-search-box.mjs";
import { legendChecks } from "./smoke-legend.mjs";
import { histogramChecks } from "./smoke-histogram.mjs";
import { timelineChecks } from "./smoke-timeline.mjs";
import { touchChecks } from "./smoke-touch.mjs";
import { keyboardChecks, keyboardSpeedChecks } from "./smoke-keyboard.mjs";
import { installPictureReader } from "./picture-reader.mjs";
import { cpuChecks } from "./smoke-cpu.mjs";
import { scaleChecks } from "./smoke-scale.mjs";
import { spaceChecks } from "./smoke-space.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { inFirefox, launchBrowser } from "./chrome.mjs";

const root = path.resolve(import.meta.dirname, "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".map": "application/json" };
// A green picture, with a CORS header only on request: for the image checks.
const greenPng = (() => {
  const png = new PNG({ width: 16, height: 16 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([0, 255, 0, 255], i);
  return PNG.sync.write(png);
})();
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/green.png") {
    const headers = { "content-type": "image/png", "cache-control": "no-store" };
    if (url.searchParams.has("cors")) headers["access-control-allow-origin"] = "*";
    res.writeHead(200, headers).end(greenPng);
    return;
  }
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

const browser = await launchBrowser({ webgpu: true });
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

  // hover: sweep the pointer until a node reports hover. A real mouse over the
  // window of Firefox hovers too, so only what the sweep itself finds counts.
  const foreign = await page.evaluate("window.__events.splice(0).filter(e => e[0]==='hover').length");
  if (foreign > 0) console.log(`NOTE  another pointer is over the window (${foreign} hover events): keep the mouse away from it`);
  let hoverPos;
  for (let y = 40; y < 330 && !hoverPos; y += 6) {
    for (let x = 40; x < 440; x += 6) {
      await page.mouse.move(x, y);
      await sleep(4);
      const over = await page.evaluate("(window.__events.filter(e => e[0]==='hover').at(-1)?.[1] ?? null) !== null");
      if (over) { hoverPos = { x, y }; break; }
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
  // Chrome divides it by the emulated pixel density, Firefox does not.
  await page.mouse.wheel({ deltaY: inFirefox ? -200 : -400 });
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
    const from = v.getZoom();
    // Where the nodes are depends on how far the layout got: if there are none
    // here, look around other nodes and from other distances.
    const places = [undefined, ...[1, 0.7, 1.5, 2].flatMap((closer) => Array.from({ length: 80 }, (_, k) => [k * 5, from * closer]))];
    for (const place of places) {
      if (place) v.zoomToNode(place[0], { duration: 0, zoom: place[1] });
      const pts = [];
      for (let i = 0; i < 400; i++) {
        const p = v.nodeScreenPosition(i);
        if (p === undefined) break;
        if (p.x > r.left + 30 && p.x < r.right - 30 && p.y > r.top + 30 && p.y < r.bottom - 30) pts.push({ i, x: p.x, y: p.y });
      }
      const alone = pts.filter((a) => pts.every((b) => b.i === a.i || Math.hypot(a.x - b.x, a.y - b.y) > 25));
      for (const a of alone) for (const b of alone) if (Math.hypot(b.x - a.x, b.y - a.y) > 120) return { a, b };
    }
    return null;
  })()`);
  await sleep(100);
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

  // ---- colours and sizes: strategies, the engine and the picture agree
  await installPictureReader(page);
  await page.evaluate(`(async () => {
    const v = window.__view;
    v.setSimulationEnabled(false);
    v.setLabels({ show: false });
    // A hub (node 1) with four neighbours; links 0 and 1 are parallel.
    const positions = new Float32Array([0, 0, 100, 0, 200, 0, 100, 100, 100, -100]);
    v.setData({ nodeCount: 5, edges: [1, 0, 0, 1, 1, 2, 1, 3, 1, 4], positions, sizes: new Float32Array(5).fill(6) });
    v.fitView({ duration: 0, padding: 0.2 });
    await new Promise((r) => setTimeout(r, 500));
    window.__base = await window.__t.shot();
    return true;
  })()`);

  const colours = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = {};
    v.setNodeColors({ strategy: "map", values: ["a", "b", "c", "a", "zzz"], map: { a: "#ff0000", b: "#00ff00", c: [0, 0, 1] }, unknown: "#808080" });
    let s = await t.shot();
    out.map = [t.px(s, 0, 0), t.px(s, 100, 0), t.px(s, 200, 0), t.px(s, 100, 100), t.px(s, 100, -100)];
    v.setNodeColors({ strategy: "categorical", values: ["x", "y", "x", "z", "x"], palette: ["#ff0000", "#00ff00"] });
    s = await t.shot();
    out.cat = [t.px(s, 0, 0), t.px(s, 100, 0), t.px(s, 200, 0), t.px(s, 100, 100)];
    v.setNodeColors({ strategy: "degree", palette: ["#000000", "#ffffff"] });
    s = await t.shot();
    out.degree = [t.px(s, 100, 0), t.px(s, 200, 0), t.px(s, 0, 0)];
    v.setNodeColors({ strategy: "linkDirection", palette: ["#ff0000", "#00ff00", "#0000ff"] });
    s = await t.shot();
    out.direction = [t.px(s, 100, 0), t.px(s, 0, 0), t.px(s, 200, 0)];
    v.setNodeColors({ values: [1, 2, 3, 4, 5], palette: ["#000000", "#ffffff"] });
    s = await t.shot();
    out.continuous = [t.px(s, 0, 0), t.px(s, 100, -100)];
    v.setNodeColors({ fn: (value, i) => (i % 2 === 0 ? "#00ff00" : undefined), unknown: "#ff00ff" });
    s = await t.shot();
    out.fn = [t.px(s, 0, 0), t.px(s, 100, 0)];
    v.setNodeColors(undefined);
    out.back = t.same(await t.shot(), window.__base);
    return out;
  })()`);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check("the map strategy colours nodes by value, unknown ones grey", eq(colours.map, [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 0, 0], [128, 128, 128]]), JSON.stringify(colours.map));
  check("categories share a colour and a short palette cycles", eq(colours.cat, [[255, 0, 0], [0, 255, 0], [255, 0, 0], [255, 0, 0]]), JSON.stringify(colours.cat));
  check("the degree strategy paints the hub with the last palette colour", eq(colours.degree[0], [255, 255, 255]) && colours.degree[1][0] < 20, JSON.stringify(colours.degree));
  check("the link direction strategy colours source, both and target", eq(colours.direction[0], [0, 255, 0]), JSON.stringify(colours.direction));
  check("the continuous strategy runs along the palette", colours.continuous[0][0] < 10 && colours.continuous[1][0] > 245, JSON.stringify(colours.continuous));
  check("a colour function and the unknown colour work together", eq(colours.fn, [[0, 255, 0], [255, 0, 255]]), JSON.stringify(colours.fn));
  check("setNodeColors(undefined) gives back the picture of the data", colours.back);

  const sizes = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = { base: t.lit(window.__base) };
    v.setNodeSizes({ strategy: "degree", range: [3, 14] });
    let s = await t.shot();
    out.degree = t.lit(s);
    v.setNodeSizes({ values: [1, 1, 1, 1, 1000], range: [2, 20] });
    s = await t.shot();
    out.auto = t.lit(s);
    v.setNodeSizes({ fn: (value, i) => (i === 1 ? 25 : 2) });
    s = await t.shot();
    out.fn = t.lit(s);
    v.setNodeSizes(undefined);
    out.back = t.same(await t.shot(), window.__base);
    return out;
  })()`);
  check("sizes by degree change the picture", sizes.degree !== sizes.base && Math.abs(sizes.degree - sizes.base) > 30, `${sizes.base} -> ${sizes.degree}`);
  check("a size function makes the hub bigger", sizes.fn > sizes.base * 0.5 && sizes.fn !== sizes.base, `${sizes.base} -> ${sizes.fn}`);
  check("setNodeSizes(undefined) gives back the picture of the data", sizes.back);

  const linkStyle = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = {};
    // Links 0 and 1 are parallel: by count they are wider than the single ones.
    v.setLinkWidths({ strategy: "count", range: [1, 9] });
    let s = await t.shot();
    const thickAbove = (wx, wy) => { let n = 0; const p = v.worldToScreen(wx, wy); const r = t.ratio(); const x = Math.round(p.x * r), y = Math.round(p.y * r);
      for (let dy = -12; dy <= 12; dy++) { const i = ((y + dy) * s.w + x) * 4; if (s.d[i] !== s.d[0] || s.d[i + 1] !== s.d[1] || s.d[i + 2] !== s.d[2]) n++; } return n; };
    out.parallel = thickAbove(50, 0);
    out.single = thickAbove(150, 0);
    v.setLinkColors({ strategy: "direct", values: ["#ff0000", "#ff0000", "#00ff00", "#0000ff", "#0000ff"] });
    v.setLinkWidths({ strategy: "single", default: 6 });
    s = await t.shot();
    out.green = t.px(s, 150, 0);
    out.blue = t.px(s, 100, 50);
    v.setLinkColors(undefined);
    v.setLinkWidths(undefined);
    out.back = t.same(await t.shot(), window.__base);
    return out;
  })()`);
  check("parallel links are drawn wider by the count strategy", linkStyle.parallel > linkStyle.single + 3, `${linkStyle.parallel} px against ${linkStyle.single} px`);
  check("direct link colours follow their links", eq(linkStyle.green, [0, 255, 0]) && eq(linkStyle.blue, [0, 0, 255]), JSON.stringify([linkStyle.green, linkStyle.blue]));
  check("resetting links gives back the picture of the data", linkStyle.back);

  const carried = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = {};
    v.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([0, 0, 100, 0]), nodeColors: { strategy: "single", default: "#00ff00" }, nodeSizes: { strategy: "single", default: 9 }, linkWidths: { strategy: "single", default: 4 } });
    v.fitView({ duration: 0 });
    await new Promise((r) => setTimeout(r, 300));
    const s = await t.shot();
    out.colour = t.px(s, 0, 0);
    let rejected = "no error";
    const before = t.lit(s);
    try { v.setData({ nodeCount: 3, edges: [], nodeColors: { strategy: "categorical" } }); } catch (e) { rejected = e instanceof RangeError ? "RangeError" : String(e); }
    out.rejected = rejected;
    out.kept = t.lit(await t.shot()) === before;
    v.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([0, 0, 100, 0]) });
    v.fitView({ duration: 0 });
    await new Promise((r) => setTimeout(r, 300));
    out.fresh = t.px(await t.shot(), 0, 0);
    return out;
  })()`);
  check("styles in the data are applied with it", eq(carried.colour, [0, 255, 0]), JSON.stringify(carried.colour));
  check("a bad style in the data is a RangeError and keeps the previous graph", carried.rejected === "RangeError" && carried.kept, carried.rejected);
  check("new data without styles starts from its own colours", !eq(carried.fresh, [0, 255, 0]), JSON.stringify(carried.fresh));

  const badStyle = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const before = await t.shot();
    const calls = [() => v.setNodeColors({ strategy: "rainbow" }), () => v.setNodeColors({ strategy: "categorical" }), () => v.setNodeColors({ values: [1], strategy: "continuous" }),
      () => v.setNodeColors({ strategy: "degree", palette: ["nope(1)"] }), () => v.setNodeSizes({ strategy: "degree", range: [5, 1] }), () => v.setNodeSizes({ strategy: "single", default: -3 }),
      () => v.setLinkColors({ strategy: "sum" }), () => v.setLinkWidths({ strategy: "sum", values: [1, 2, 3] }), () => v.setLinkWidths({ unknownKey: 1 }), () => v.setNodeColors(null)];
    const out = calls.map((f) => { try { f(); return "no error"; } catch (e) { return e instanceof RangeError ? "ok" : String(e); } });
    return { out, same: t.same(await t.shot(), before) };
  })()`);
  check("bad colour and size input throws RangeError and changes nothing", badStyle.out.every((o) => o === "ok") && badStyle.same, JSON.stringify(badStyle.out));

  // ---- link styles: dashes, arrows, curves (and clicking them), gradient, global look
  await page.evaluate(`(async () => {
    const v = window.__view;
    v.setLinkOptions({ hover: false }); // the mouse may be resting over the link
    v.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([0, 0, 200, 0]), sizes: new Float32Array([1, 1]),
      colors: new Float32Array([1, 0, 0, 1, 0, 0, 1, 1]), linkWidths: { strategy: "single", default: 4 }, linkColors: { strategy: "single", default: "#00ff00" } });
    v.fitView({ duration: 0, padding: 0.2 });
    await new Promise((r) => setTimeout(r, 500));
    window.__base = await window.__t.shot();
    window.__t.covered = (s) => {
      const bg = [s.d[0], s.d[1], s.d[2]];
      let n = 0;
      for (let x = 20; x <= 180; x++) if (window.__t.px(s, x, 0).some((c, k) => c !== bg[k])) n++;
      return n;
    };
  })()`);
  const strokes = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = { solid: t.covered(window.__base) };
    v.setLinkStyles({ default: "dashed" });
    out.dashed = t.covered(await t.shot());
    v.setLinkStyles({ values: ["dotted"] });
    out.dotted = t.covered(await t.shot());
    v.setLinkStyles(undefined);
    v.setLinkArrows({ default: true });
    let s = await t.shot();
    const bg = [s.d[0], s.d[1], s.d[2]];
    const off = 4 / t.ratio() / v.getZoom(); // 4 drawing-buffer pixels above the line
    out.arrowMid = t.px(s, 99, off).some((c, k) => c !== bg[k]);
    out.arrowEnd = t.px(s, 40, off).some((c, k) => c !== bg[k]);
    v.setLinkArrows(undefined);
    out.back = t.same(await t.shot(), window.__base);
    return out;
  })()`);
  check("dashed and dotted links have gaps", strokes.dashed < strokes.solid && strokes.dotted < strokes.solid && strokes.solid > 150, JSON.stringify(strokes));
  check("an arrow sits in the middle of the link", strokes.arrowMid && !strokes.arrowEnd, JSON.stringify({ mid: strokes.arrowMid, end: strokes.arrowEnd }));
  check("removing styles and arrows gives back the picture", strokes.back);

  const curved = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    v.setLinkOptions({ curved: true, curveWeight: 1, curveDistance: 0.25 });
    const s = await t.shot();
    const bg = [s.d[0], s.d[1], s.d[2]];
    const drawn = (x, y) => t.px(s, x, y).some((c, k) => c !== bg[k]);
    window.__sel = null;
    window.__selOff = v.on("selectionChange", (e) => { window.__sel = { nodes: e.nodes.length, links: e.linkCount }; });
    const r = document.querySelector("canvas").getBoundingClientRect();
    const p = v.worldToScreen(100, 25);
    return { top: drawn(100, 25), chord: drawn(100, 0), options: v.getLinkOptions(), x: r.left + p.x, y: r.top + p.y };
  })()`);
  check("a curved link leaves the straight line", curved.top && !curved.chord, JSON.stringify({ top: curved.top, chord: curved.chord }));
  check("getLinkOptions reports what was set", curved.options.curved === true && curved.options.curveWeight === 1 && curved.options.curveSegments === "auto" && curved.options.dashLength === 8, JSON.stringify(curved.options));
  await page.mouse.click(curved.x, curved.y);
  await sleep(300);
  const clicked = await page.evaluate("window.__sel");
  check("clicking on the curve selects the link", clicked !== null && clicked.links === 1 && clicked.nodes === 2, JSON.stringify(clicked));
  await page.evaluate("window.__selOff(); window.__view.clearSelection(); window.__view.setLinkOptions({ curved: false })");

  const look = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = {};
    v.setLinkOptions({ gradient: true });
    const s = await t.shot();
    out.left = t.px(s, 25, 0);
    out.right = t.px(s, 175, 0);
    v.setLinkOptions({ gradient: false, widthScale: 3 });
    out.wide = t.lit(await t.shot()) / t.lit(window.__base);
    v.setLinkOptions({ widthScale: 1, opacity: 0.4 });
    out.faded = t.px(await t.shot(), 100, 0)[1];
    v.setLinkOptions({ opacity: 1 });
    out.back = t.same(await t.shot(), window.__base);
    let bad = [];
    for (const f of [() => v.setLinkOptions({ opacity: 2 }), () => v.setLinkOptions({ curveSegments: 1 }), () => v.setLinkOptions({ nope: 1 }),
      () => v.setLinkStyles({ values: ["solid", "solid"] }), () => v.setLinkArrows({ default: "yes" }),
      () => v.setData({ nodeCount: 2, edges: [0, 1], linkStyles: { values: [] } })]) {
      try { f(); bad.push("no error"); } catch (e) { bad.push(e instanceof RangeError ? "ok" : String(e)); }
    }
    out.bad = bad;
    out.same = t.same(await t.shot(), window.__base);
    v.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([0, 0, 200, 0]), sizes: new Float32Array([1, 1]),
      linkWidths: { strategy: "single", default: 4 }, linkColors: { strategy: "single", default: "#00ff00" }, linkStyles: { default: "dashed" } });
    v.fitView({ duration: 0, padding: 0.2 });
    await new Promise((r) => setTimeout(r, 300));
    out.carried = t.covered(await t.shot());
    return out;
  })()`);
  check("a gradient runs from the source colour to the target colour", look.left[0] > 180 && look.left[2] < 90 && look.right[2] > 180 && look.right[0] < 90, JSON.stringify([look.left, look.right]));
  check("width scale and opacity change the links", look.wide > 1.5 && look.faded < 200, JSON.stringify({ wide: look.wide, faded: look.faded }));
  check("restoring the look gives back the picture", look.back);
  check("bad link input throws RangeError and changes nothing", look.bad.every((o) => o === "ok") && look.same, JSON.stringify(look.bad));
  check("link styles come with the data", look.carried > 40 && look.carried < 140, String(look.carried));

  // ---- node shapes and images
  await page.evaluate(`(async () => {
    const v = window.__view;
    v.setLinkOptions({ curved: false });
    v.setData({ nodeCount: 4, edges: [], positions: new Float32Array([-105, 0, -35, 0, 35, 0, 105, 0]), sizes: new Float32Array(4).fill(20),
      colors: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]) });
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    await new Promise((r) => setTimeout(r, 500));
    window.__circles = await window.__t.shot();
    // A pixel at an offset in drawing-buffer pixels (y up) from node i.
    window.__node = (s, i, dx, dy) => {
      const scale = window.__t.ratio() * v.getZoom();
      return window.__t.px(s, -105 + 70 * i + dx / scale, dy / scale);
    };
    window.__png = (colour) => { const c = document.createElement("canvas"); c.width = c.height = 32; const g = c.getContext("2d"); g.fillStyle = colour; g.fillRect(0, 0, 32, 32); return c.toDataURL(); };
  })()`);
  const shapes = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    v.setNodeShapes({ values: ["square", "account", "person", "none"] });
    const s = await t.shot();
    const bg = [s.d[0], s.d[1], s.d[2]].join();
    const out = {
      squareCorner: window.__node(s, 0, 20, 20),
      accountCorner: window.__node(s, 1, 21, 21).join() === bg,
      icon: window.__node(s, 2, 0, 8),
      personRim: window.__node(s, 2, -25, 0),
      none: window.__node(s, 3, 0, 0).join() === bg,
    };
    v.setNodeShapes(undefined);
    out.back = t.same(await t.shot(), window.__circles);
    return out;
  })()`);
  check("shapes come from their names", eq(shapes.squareCorner, [255, 0, 0]) && shapes.accountCorner && shapes.none, JSON.stringify(shapes));
  check("a person node is a circle in its colour with a white icon", eq(shapes.icon, [255, 255, 255]) && eq(shapes.personRim, [255, 0, 0]), JSON.stringify([shapes.icon, shapes.personRim]));
  check("circles again give back the picture", shapes.back);

  const pictures = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = { errors: [] };
    const off = v.on("imageError", (e) => out.errors.push(e.url));
    v.setNodeShapes({ values: ["account", "person", "organization", "media"] });
    const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="10"><rect width="40" height="10" fill="#0000ff"/></svg>');
    v.setNodeImages({ values: [window.__png("#00ff00"), "/web/does-not-exist.png", svg, null] });
    await v.whenImagesLoaded();
    await new Promise((r) => setTimeout(r, 300));
    const s = await t.shot();
    out.photo = window.__node(s, 0, 0, 0);
    out.ring = window.__node(s, 0, -26, 0);
    out.failed = window.__node(s, 1, 0, 8);
    out.logo = window.__node(s, 2, 0, 0);
    out.logoBackground = window.__node(s, 2, 0, 16);
    out.untouched = window.__node(s, 3, -25, 0);
    v.setNodeImages(undefined);
    v.setNodeShapes(undefined);
    out.back = t.same(await t.shot(), window.__circles);
    off();
    return out;
  })()`);
  check("a photo is drawn inside a ring of the node colour", eq(pictures.photo, [0, 255, 0]) && eq(pictures.ring, [255, 0, 0]), JSON.stringify([pictures.photo, pictures.ring]));
  check("a picture that fails keeps the node's icon and raises imageError", eq(pictures.failed, [255, 255, 255]) && pictures.errors.length === 1 && pictures.errors[0].includes("does-not-exist"), JSON.stringify([pictures.failed, pictures.errors]));
  check("an SVG logo is contained whole on white", eq(pictures.logo, [0, 0, 255]) && eq(pictures.logoBackground, [255, 255, 255]), JSON.stringify([pictures.logo, pictures.logoBackground]));
  check("removing images gives back the picture", pictures.back);

  const late = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    let errors = 0;
    const off = v.on("imageError", () => errors++);
    v.setNodeImages({ values: [window.__png("#00ff00"), window.__png("#0000ff"), "/web/does-not-exist-2.png", null] });
    // New data while the pictures are still on their way.
    v.setData({ nodeCount: 1, edges: [], positions: new Float32Array([-150, 0]), sizes: new Float32Array([20]), colors: new Float32Array([1, 0, 0, 1]),
      nodeShapes: { default: "square" } });
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    await new Promise((r) => setTimeout(r, 600));
    const s = await t.shot();
    const scale = t.ratio() * v.getZoom();
    const out = { centre: t.px(s, -150, 0), corner: t.px(s, -150 + 20 / scale, 20 / scale), errors };
    v.setData({ nodeCount: 1, edges: [], positions: new Float32Array([-150, 0]), sizes: new Float32Array([20]), colors: new Float32Array([1, 0, 0, 1]),
      nodeImages: { values: [window.__png("#00ff00")] } });
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    await v.whenImagesLoaded();
    await new Promise((r) => setTimeout(r, 400));
    out.carried = t.px(await t.shot(), -150, 0);
    let bad = [];
    for (const f of [() => v.setNodeShapes({ default: "wavy" }), () => v.setNodeShapes({ values: ["square", "square"] }), () => v.setNodeImages({}), () => v.setNodeImages({ values: ["a"], ring: 2 }),
      () => v.setData({ nodeCount: 1, edges: [], nodeImages: { values: [] } })]) {
      try { f(); bad.push("no error"); } catch (e) { bad.push(e instanceof RangeError ? "ok" : String(e)); }
    }
    out.bad = bad;
    off();
    return out;
  })()`);
  check("pictures of replaced data never show up", eq(late.centre, [255, 0, 0]) && eq(late.corner, [255, 0, 0]) && late.errors === 0, JSON.stringify(late));
  check("shapes and images come with the data", eq(late.carried, [0, 255, 0]), JSON.stringify(late.carried));
  check("bad shape and image input throws RangeError", late.bad.every((o) => o === "ok"), JSON.stringify(late.bad));

  // pictures from another origin need CORS ("localhost" is another origin than 127.0.0.1)
  const other = base.replace("127.0.0.1", "localhost");
  const cors = await page.evaluate(`(async () => {
    const v = window.__view;
    const failed = [];
    const off = v.on("imageError", (e) => failed.push(e.url));
    v.setData({ nodeCount: 3, edges: [], positions: new Float32Array([-70, 0, 0, 0, 70, 0]), sizes: new Float32Array(3).fill(20), colors: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]) });
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    v.setNodeImages({ values: ["/green.png", "${other}/green.png?cors", "${other}/green.png"] });
    await v.whenImagesLoaded();
    await new Promise((r) => setTimeout(r, 400));
    const s = await window.__t.shot();
    off();
    return { same: window.__t.px(s, -70, 0), allowed: window.__t.px(s, 0, 0), refused: window.__t.px(s, 70, 0), failed };
  })()`);
  check("a picture from the same origin or with CORS is drawn", eq(cors.same, [0, 255, 0]) && eq(cors.allowed, [0, 255, 0]), JSON.stringify([cors.same, cors.allowed]));
  check("a picture from another origin without CORS is refused, the node stays", eq(cors.refused, [255, 0, 0]) && cors.failed.length === 1, JSON.stringify([cors.refused, cors.failed.length]));

  // ---- links: hover, focus, click, right click, touch
  await page.evaluate(`(async () => {
    const v = window.__view;
    v.setSelectionTool("none");
    v.setLinkOptions({ curved: false, hover: true, hoverColor: null, hoverCursor: "auto" });
    v.setData({ nodeCount: 4, edges: [0, 1, 2, 3], positions: new Float32Array([-60, 0, 60, 0, -60, -50, 60, -50]), sizes: new Float32Array(4).fill(3),
      linkWidths: { strategy: "single", default: 4 }, linkColors: { strategy: "single", default: "#00ff00" } });
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    window.__ev = [];
    for (const name of ["linkHover", "linkClick", "linkContextMenu", "nodeHover", "nodeClick"]) v.on(name, (e) => window.__ev.push([name, e]));
    window.__menu = [];
    document.addEventListener("contextmenu", (e) => window.__menu.push(e.defaultPrevented));
    window.__client = (wx, wy) => { const p = v.worldToScreen(wx, wy); const r = document.querySelector("canvas").getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; };
  })()`);
  await page.mouse.move(3, 3); // away from every link
  await sleep(500);
  await page.evaluate(`(async () => { window.__base = await window.__t.shot(); })()`);
  const at = (wx, wy) => page.evaluate(`window.__client(${wx}, ${wy})`);
  const events = async (name) => page.evaluate(`window.__ev.filter((e) => e[0] === ${JSON.stringify(name)}).map((e) => e[1])`);
  const reset = () => page.evaluate("window.__ev.length = 0; window.__menu.length = 0");
  const rest = async (wx, wy) => { const p = await at(wx, wy); await page.mouse.move(p.x - 40, p.y - 40); await page.mouse.move(p.x, p.y, { steps: 4 }); await sleep(350); return p; };

  await reset();
  await rest(0, 0);
  const hovered = await page.evaluate(`(async () => { const t = window.__t; const s = await t.shot(); const bg = [s.d[0], s.d[1], s.d[2]].join();
    const above = (px) => t.px(s, 0, px / (t.ratio() * window.__view.getZoom())).join() !== bg; return { near: above(4), far: above(14) }; })()`);
  check("a link under a resting mouse is reported and highlighted", eq(await events("linkHover"), [0]) && hovered.near && !hovered.far, JSON.stringify([await events("linkHover"), hovered]));
  await reset();
  const away = await at(0, -25);
  await page.mouse.move(away.x, away.y, { steps: 4 });
  await sleep(350);
  const gone = await page.evaluate(`window.__t.shot().then((s) => window.__t.same(s, window.__base))`);
  check("moving off the link reports null and removes the highlight", eq(await events("linkHover"), [null]) && gone, JSON.stringify(await events("linkHover")));

  await reset();
  await rest(0, -50);
  check("the right link is found when there are several", eq(await events("linkHover"), [1]), JSON.stringify(await events("linkHover")));

  await reset();
  const click = await at(0, 0);
  await page.mouse.click(click.x, click.y);
  await sleep(200);
  const clicks = await events("linkClick");
  check("clicking a link reports it with its nodes and the pointer position", clicks.length === 1 && clicks[0].index === 0 && clicks[0].source === 0 && clicks[0].target === 1 && Math.abs(clicks[0].clientX - click.x) < 1 && Math.abs(clicks[0].clientY - click.y) < 1, JSON.stringify(clicks));

  await reset();
  await page.mouse.click(click.x, click.y, { button: "right" });
  await sleep(200);
  const menus = await events("linkContextMenu");
  check("a right click on a link reports it and keeps the browser menu away", menus.length === 1 && menus[0].index === 0 && eq(await page.evaluate("window.__menu"), [true]), JSON.stringify([menus, await page.evaluate("window.__menu")]));

  await rest(0, -50); // link 1 is hovered; the node at the end of link 0 must clear it, not hand the hover to link 0
  await reset();
  const nodeSpot = await at(-60, 0);
  await page.mouse.move(nodeSpot.x - 30, nodeSpot.y);
  await page.mouse.move(nodeSpot.x, nodeSpot.y, { steps: 4 });
  await sleep(350);
  await page.mouse.click(nodeSpot.x, nodeSpot.y);
  await sleep(200);
  await page.mouse.click(nodeSpot.x, nodeSpot.y, { button: "right" });
  await sleep(200);
  check("a node wins over the link it sits on (hover, click and right click)", eq(await events("linkHover"), [null]) && (await events("linkClick")).length === 0 && (await events("linkContextMenu")).length === 0 && (await events("nodeClick")).length >= 1, JSON.stringify(await page.evaluate("window.__ev")));

  await reset();
  const tap = await at(0, 0);
  await page.touchscreen.tap(tap.x, tap.y);
  await sleep(300);
  const taps = await events("linkClick");
  check("a tap on a touch screen reports a link click", taps.length === 1 && taps[0].index === 0, JSON.stringify(taps));

  await page.evaluate("window.__view.clearSelection()");
  await page.mouse.move(3, 3);
  await sleep(400);
  const focus = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = {};
    // 4 drawing-buffer pixels above link 1 (at y = -50): outside its 4 px width, inside the focused width.
    const wider = async () => { const s = await t.shot(); const bg = [s.d[0], s.d[1], s.d[2]].join(); return t.px(s, 0, -50 + 4 / (t.ratio() * v.getZoom())).join() !== bg; };
    v.setFocusedLink(1);
    out.focused = [v.getFocusedLink(), await wider()];
    v.setFocusedLink(null);
    out.cleared = [v.getFocusedLink(), t.same(await t.shot(), window.__base)];
    out.bad = [];
    for (const f of [() => v.setFocusedLink(2), () => v.setFocusedLink(-1), () => v.setFocusedLink(0.5), () => v.setLinkOptions({ hoverWidthIncrease: -1 }), () => v.setLinkOptions({ hoverColor: "nope(1)" }), () => v.setLinkOptions({ hover: 1 })]) {
      try { f(); out.bad.push("no error"); } catch (e) { out.bad.push(e instanceof RangeError ? "ok" : String(e)); }
    }
    v.setFocusedLink(0);
    v.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([-60, 0, 60, 0]) });
    out.afterData = v.getFocusedLink();
    return out;
  })()`);
  check("a focused link is drawn wider and focus can be cleared", focus.focused[0] === 1 && focus.focused[1] === true, JSON.stringify(focus.focused));
  check("clearing the focus gives back the picture", focus.cleared[0] === null && focus.cleared[1], JSON.stringify(focus.cleared));
  check("bad link options and indices throw RangeError", focus.bad.every((o) => o === "ok"), JSON.stringify(focus.bad));
  check("new data clears the focus", focus.afterData === null, String(focus.afterData));

  // a link hovered while the data is replaced, a cursor, and switching hover off
  await page.evaluate(`window.__view.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([-60, 0, 60, 0]), linkWidths: { strategy: "single", default: 4 } }); window.__view.fitView({ duration: 0 }); window.__view.setZoom(1, { duration: 0 }); window.__view.setLinkOptions({ hoverCursor: "crosshair" })`);
  await sleep(300);
  await reset();
  await rest(0, 0);
  const cursorOn = await page.evaluate("document.querySelector('canvas').style.cursor");
  const dropped = await page.evaluate(`(() => { window.__view.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([-60, 0, 60, 0]) }); return document.querySelector("canvas").style.cursor; })()`);
  await sleep(300);
  const hoverEvents = await events("linkHover");
  // New data clears the hover at once; the pointer is still there, so the new link is found again.
  check("hovering a link can change the cursor, and replacing the data clears it", cursorOn === "crosshair" && dropped === "" && eq(hoverEvents, [0, null, 0]), JSON.stringify([cursorOn, dropped, hoverEvents]));
  await page.evaluate(`window.__view.setLinkOptions({ hover: false, hoverCursor: "auto" })`);
  await reset();
  await page.evaluate("window.__view.fitView({ duration: 0 }); window.__view.setZoom(1, { duration: 0 })");
  await sleep(300);
  await rest(0, 0);
  check("with hover switched off no link is reported", (await events("linkHover")).length === 0, JSON.stringify(await events("linkHover")));
  await page.evaluate(`window.__view.setLinkOptions({ hover: true })`);

  // highlighting links, and what a link click selects
  await page.evaluate(`(async () => { const v = window.__view; v.setData({ nodeCount: 4, edges: [0, 1, 2, 3], positions: new Float32Array([-60, 0, 60, 0, -60, -50, 60, -50]), sizes: new Float32Array(4).fill(3), linkWidths: { strategy: "single", default: 4 }, linkColors: { strategy: "single", default: "#00ff00" } }); v.fitView({ duration: 0 }); v.setZoom(1, { duration: 0 }); })()`);
  await page.mouse.move(3, 3);
  await sleep(400);
  const marked = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const greens = async () => { const s = await t.shot(); return [t.px(s, 0, 0)[1], t.px(s, 0, -50)[1]]; };
    const out = { all: await greens() };
    v.setHighlightedLinks([1]); out.one = await greens();
    v.setHighlightedLinks([]); out.none = await greens();
    v.setHighlightedLinks(null); out.off = await greens();
    try { v.setHighlightedLinks([2]); out.bad = "no error"; } catch (e) { out.bad = e instanceof RangeError ? "ok" : String(e); }
    return out;
  })()`);
  check("highlighted links stay bright and the rest are greyed", eq(marked.all, [255, 255]) && marked.one[0] < 90 && marked.one[1] === 255 && marked.none.every((g) => g < 90) && eq(marked.off, [255, 255]) && marked.bad === "ok", JSON.stringify(marked));
  const clickLink = async (mode) => {
    await page.evaluate(`window.__view.clearSelection(); window.__view.setSelectLinkOnClick(${JSON.stringify(mode)}); window.__picks = []; window.__off?.(); window.__off = window.__view.on("selectionChange", (e) => window.__picks.push([e.nodes.length, e.linkCount]))`);
    const p = await at(0, 0);
    await page.mouse.click(p.x, p.y);
    await sleep(300);
    return page.evaluate("window.__picks");
  };
  const picked = { ends: await clickLink(true), single: await clickLink("single"), off: await clickLink(false) };
  check("selectLinkOnClick chooses the link with its nodes, the link alone or nothing", eq(picked.ends, [[2, 1]]) && eq(picked.single, [[0, 1]]) && eq(picked.off, []), JSON.stringify(picked));
  await page.evaluate("window.__off(); window.__view.clearSelection(); window.__view.setSelectLinkOnClick(true)");

  await updateChecks(page, check, sleep);
  await clusterChecks(page, check, sleep);
  await collisionChecks(page, check, sleep);
  await frameChecks(page, check, sleep);
  await touchChecks(page, check, sleep);
  await keyboardChecks(page, check, sleep);
  await keyboardSpeedChecks(page, check);
  await searchChecks(page, check, sleep);
  await hoverChecks(page, check, sleep);
  await loaderChecks(page, check);
  await workerChecks(page, check);
  await searchBoxChecks(page, check, sleep);
  await legendChecks(page, check, sleep);
  await histogramChecks(page, check, sleep);
  await timelineChecks(page, check, sleep);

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

  // ---- a browser that does not know WebGPU at all
  const p2 = await browser.newPage();
  await p2.evaluateOnNewDocument("Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }); delete Navigator.prototype.gpu;");
  await p2.goto(base + "/");
  await p2.waitForFunction("window.__ready || window.__error", { timeout: 30000 });
  const old = await p2.evaluate(`(async () => {
    const { SociogramView } = await import("/packages/sociogram/dist/index.js");
    const error = await SociogramView.create(document.createElement("canvas"), { renderer: "webgpu" }).catch((e) => e.name);
    return [window.__error ?? "", window.__view?.renderer, error];
  })()`);
  check("without the WebGPU API a view runs on the CPU, or rejects if WebGPU was asked for", JSON.stringify(old) === '["","cpu","WebGpuUnsupportedError"]', JSON.stringify(old));
  await p2.close();

  // ---- a browser that has it, on a computer that cannot run it
  await cpuChecks(base, check, sleep);
  await scaleChecks(base, check, sleep);
  await spaceChecks(base, check, sleep);
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed === 0 ? `\nALL ${results.length} CHECKS PASSED` : `\n${failed} of ${results.length} CHECKS FAILED`);
process.exitCode = failed === 0 ? 0 : 1;
