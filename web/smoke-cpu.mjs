// Browser checks in a Chrome without WebGPU: the same view, computed on the CPU
// and drawn on a 2D canvas. Run by smoke2.mjs, which owns the server.
import puppeteer from "puppeteer-core";
import { PNG } from "pngjs";
import { chromePath } from "./chrome.mjs";
import { installPictureReader } from "./picture-reader.mjs";
import { clusterChecks } from "./smoke-clusters.mjs";
import { collisionChecks } from "./smoke-collision.mjs";
import { hoverChecks } from "./smoke-hover.mjs";
import { histogramChecks } from "./smoke-histogram.mjs";
import { keyboardChecks } from "./smoke-keyboard.mjs";
import { legendChecks } from "./smoke-legend.mjs";
import { timelineChecks } from "./smoke-timeline.mjs";
import { touchChecks } from "./smoke-touch.mjs";
import { updateChecks } from "./smoke-update.mjs";

export async function cpuChecks(base, checkAll, sleep) {
  const check = (name, ...rest) => checkAll(`without WebGPU: ${name}`, ...rest);
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
  try {
    const page = await browser.newPage();
    const told = [], broken = [];
    page.on("console", (m) => void (m.text().startsWith("sociogram:") && told.push(m.text())));
    page.on("pageerror", (e) => broken.push(e.message));
    await page.setViewport({ width: 480, height: 360, deviceScaleFactor: 2 });
    await page.goto(base + "/");
    await page.waitForFunction("window.__ready || window.__error", { timeout: 60000 });
    const made = await page.evaluate("[window.__error ?? '', window.__view?.renderer, document.querySelector('canvas').width]");
    check("the view is created all the same, at device resolution", made[1] === "cpu" && made[2] === 960, JSON.stringify(made));
    await creationChecks(page, check);
    check("the developer is told once, on the console", told.length === 1 && /cpuLimit/.test(told[0]), JSON.stringify(told));
    await layoutChecks(page, check, sleep);
    await pictureChecks(page, check, sleep);
    await limitChecks(page, check);
    // The same checks as with WebGPU.
    await touchChecks(page, check, sleep);
    await keyboardChecks(page, check, sleep);
    await installPictureReader(page);
    await updateChecks(page, check, sleep);
    await clusterChecks(page, check, sleep);
    await collisionChecks(page, check, sleep);
    await hoverChecks(page, check, sleep);
    await legendChecks(page, check, sleep);
    await histogramChecks(page, check, sleep);
    await timelineChecks(page, check, sleep);
    const gone = await page.evaluate("(() => { const v = window.__view; v.destroy(); v.destroy(); return v.destroyed; })()");
    await sleep(100);
    check("nothing went wrong on the page, also after destroy()", gone && broken.length === 0, broken.join("; "));
  } finally {
    await browser.close();
  }
}

/** Creates views on canvases of their own. */
async function creationChecks(page, check) {
  const out = await page.evaluate(`(async () => {
    const { SociogramView } = await import("/packages/sociogram/dist/index.js");
    const attempt = async (options, data) => {
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      let view;
      try {
        view = await SociogramView.create(canvas, options);
        const renderer = view.renderer;
        if (data) view.setData(data);
        return renderer;
      } catch (e) {
        return e.name;
      } finally {
        view?.destroy();
        canvas.remove();
      }
    };
    const large = { nodeCount: 3001, edges: [] };
    return {
      auto: await attempt({ renderer: "auto" }), cpu: await attempt({ renderer: "cpu" }),
      webgpu: await attempt({ renderer: "webgpu" }), bad: await attempt({ cpuLimit: { nodes: -1 } }),
      large: await attempt({}, large), own: await attempt({ cpuLimit: { nodes: 4000 } }, large), any: await attempt({ cpuLimit: false }, large),
    };
  })()`);
  const want = { auto: "cpu", cpu: "cpu", webgpu: "WebGpuUnsupportedError", bad: "RangeError", large: "CpuLimitError", own: "cpu", any: "cpu" };
  check("the renderer and cpuLimit options are followed", JSON.stringify(out) === JSON.stringify(want), JSON.stringify(out));
}

async function layoutChecks(page, check, sleep) {
  const out = await page.evaluate(`(async () => {
    const v = window.__view, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const at = () => [0, 1, 2].map((i) => v.nodeScreenPosition(i));
    let ticks = 0, ends = 0;
    const offs = [v.on("simulationTick", () => ticks++), v.on("simulationEnd", () => ends++)];
    v.startSimulation(1);
    const from = at();
    await wait(500);
    const running = { ticks, moved: JSON.stringify(at()) !== JSON.stringify(from) };
    v.pauseSimulation();
    await wait(100);
    const held = JSON.stringify(at());
    ticks = 0;
    await wait(200);
    const paused = ticks === 0 && JSON.stringify(at()) === held;
    v.resumeSimulation();
    for (let i = 0; i < 300 && ends === 0; i++) await wait(100);
    // A graph at rest is not drawn again.
    const own = CanvasRenderingContext2D.prototype.fillRect;
    let draws = 0;
    CanvasRenderingContext2D.prototype.fillRect = function (...a) { draws++; return own.apply(this, a); };
    await wait(500);
    draws = 0;
    await wait(300);
    CanvasRenderingContext2D.prototype.fillRect = own;
    for (const off of offs) off();
    return { running, paused, ends, draws };
  })()`);
  await sleep(50);
  check("the layout runs, pauses and comes to an end", out.running.ticks > 5 && out.running.moved && out.paused && out.ends === 1, JSON.stringify(out));
  check("a still graph is not drawn", out.draws === 0, JSON.stringify(out));
}

/** The colour on screen at a place of the page, in CSS pixels. */
async function colorAt(page, p) {
  const png = PNG.sync.read(await page.screenshot());
  const i = (Math.round(p.y * 2) * png.width + Math.round(p.x * 2)) * 4;
  return [...png.data.subarray(i, i + 3)];
}

async function pictureChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  await page.evaluate(`(async () => {
    const v = window.__view;
    v.setSelectionTool("none");
    v.setSimulationEnabled(false);
    v.setData({ nodeCount: 3, edges: [0, 1], positions: new Float32Array([-60, 0, 0, 0, 60, 40]), sizes: new Float32Array(3).fill(10), colors: new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]) });
    v.setZoom(1, { duration: 0 });
    await v.whenIdle();
    window.__seen = [];
    window.__offs = [v.on("nodeClick", (i) => window.__seen.push(["click", i])), v.on("nodeDragEnd", (e) => window.__seen.push(["dragged", e.index]))];
  })()`);
  await sleep(100);
  const at = (i) => page.evaluate(`window.__view.nodeScreenPosition(${i})`);
  const red = await at(0), blue = await at(2);
  const colors = [await colorAt(page, red), await colorAt(page, blue)];
  check("nodes are drawn where they are, in their colour", colors[0][0] > 240 && colors[0][2] < 20 && colors[1][2] > 240 && colors[1][0] < 20, JSON.stringify(colors));

  await page.mouse.click(red.x, red.y);
  await sleep(100);
  const picked = await page.evaluate("({ seen: window.__seen, selected: [...window.__view.getSelection()] })");
  const dimmed = await colorAt(page, blue);
  check("a click selects a node with its neighbours and dims the rest", JSON.stringify(picked) === `{"seen":[["click",0]],"selected":[0,1]}` && dimmed[2] < 120, JSON.stringify({ picked, dimmed }));
  await page.evaluate("window.__view.clearSelection()");

  await page.mouse.move(blue.x, blue.y);
  await page.mouse.down();
  await page.mouse.move(blue.x - 40, blue.y + 30, { steps: 4 });
  await page.mouse.up();
  await sleep(100);
  const moved = await at(2);
  const [there, left] = [await colorAt(page, { x: blue.x - 40, y: blue.y + 30 }), await colorAt(page, blue)];
  check("a node is dragged with the pointer", Math.abs(moved.x - blue.x + 40) < 1 && Math.abs(moved.y - blue.y - 30) < 1 && there[2] > 240 && left[2] < 60, JSON.stringify({ blue, moved, there, left }));

  const before = await at(0);
  await page.mouse.move(240, 300);
  await page.mouse.down();
  await page.mouse.move(270, 280, { steps: 4 });
  await page.mouse.up();
  const panned = await at(0);
  await page.mouse.wheel({ deltaY: -300 });
  await sleep(300);
  const zoom = await page.evaluate("window.__view.getZoom()");
  check("dragging the background pans and the wheel zooms", Math.abs(panned.x - before.x - 30) < 1 && Math.abs(panned.y - before.y + 20) < 1 && zoom > 1.1, JSON.stringify({ before, panned, zoom }));

  const shot = await page.evaluate(`(async () => {
    const v = window.__view, p = v.nodeScreenPosition(0), c = document.querySelector("canvas").getBoundingClientRect();
    const image = await createImageBitmap(await v.screenshot({ scale: 2 }));
    const ctx = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
    ctx.drawImage(image, 0, 0);
    return { size: [image.width, image.height], color: [...ctx.getImageData((p.x - c.left) * 4, (p.y - c.top) * 4, 1, 1).data] };
  })()`);
  check("screenshot({ scale: 2 }) has the same picture, larger", String(shot.size) === "1920,1440" && shot.color[0] > 240 && shot.color[1] < 20, JSON.stringify(shot));

  await page.evaluate("document.querySelector('canvas').style.width = '300px'");
  await sleep(200);
  const resized = await page.evaluate("[document.querySelector('canvas').width, window.__view.nodeScreenPosition(0)]");
  const color = await colorAt(page, resized[1]);
  check("resizing draws the graph again", resized[0] === 600 && color[0] > 240, JSON.stringify({ resized, color }));
  await page.evaluate("document.querySelector('canvas').style.width = ''; for (const off of window.__offs) off();");
  await sleep(200);
}

async function limitChecks(page, check) {
  const out = await page.evaluate(`(() => {
    const v = window.__view;
    const refused = (run) => { try { run(); return "taken"; } catch (e) { return [e.name, e.size?.nodes, e.size?.links, e.limit?.nodes, e.limit?.links, e.message]; } };
    const kept = () => v.nodeScreenPosition(2) !== undefined && v.nodeScreenPosition(3) === undefined;
    const data = refused(() => v.setData({ nodeCount: 3001, edges: [0, 1] }));
    const links = refused(() => v.setData({ nodeCount: 2, edges: new Uint32Array(2 * 9001).map((_, i) => i % 2) }));
    const added = refused(() => v.updateData({ addNodes: { count: 2998 } }));
    const old = kept();
    const exact = refused(() => v.setData({ nodeCount: 3000, edges: new Uint32Array(2 * 9000).map((_, i) => (i * 7) % 3000) }));
    return { data, links, added, old, exact };
  })()`);
  const refusal = (r, nodes, links) => r[0] === "CpuLimitError" && String(r.slice(1, 5)) === `${nodes},${links},3000,9000` && r[5].includes(`${nodes} nodes`);
  check("a graph over the limit is refused with the numbers, and the old one stays", refusal(out.data, 3001, 1) && refusal(out.links, 2, 9001) && refusal(out.added, 3001, 1) && out.old, JSON.stringify(out));
  check("a graph of exactly the limit is taken", out.exact === "taken", JSON.stringify(out.exact));
}
