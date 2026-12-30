// Browser checks for graphs in space (three dimensions). Run by smoke2.mjs,
// which owns the server.
import { launchBrowser } from "./chrome.mjs";
import { spaceKeyChecks, spaceTouchChecks } from "./smoke-space-input.mjs";

export async function spaceChecks(base, checkAll, sleep) {
  const check = (name, ...rest) => checkAll(`in space: ${name}`, ...rest);
  const browser = await launchBrowser({ webgpu: true });
  try {
    const page = await browser.newPage();
    const broken = [];
    page.on("pageerror", (e) => broken.push(e.message));
    await page.setViewport({ width: 480, height: 360, deviceScaleFactor: 2 });
    await page.goto(base + "/");
    await page.waitForFunction("window.__ready || window.__error", { timeout: 60000 });
    await switchChecks(page, check);
    await pointerChecks(page, check, sleep);
    await spaceTouchChecks(page, check, sleep);
    await spaceKeyChecks(page, check, sleep);
    await lookChecks(page, check);
    await styleChecks(page, check, sleep);
    await labelChecks(page, check);
    await clusterChecks(page, check);
    await collisionChecks(page, check);
    await dataChecks(page, check);
    await createChecks(page, check);
    const errors = await page.evaluate("window.__events.filter((e) => e[0] === 'error')");
    check("nothing went wrong on the page", broken.length === 0 && errors.length === 0, [...broken, ...errors].join("; "));
  } finally {
    await browser.close();
  }
}

const HELPERS = `
  const v = window.__view;
  const frames = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
  // The pixels of a screenshot, as one number each.
  const picture = async () => {
    await v.whenIdle();
    const image = await createImageBitmap(await v.screenshot());
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    return new Uint32Array(ctx.getImageData(0, 0, image.width, image.height).data.buffer);
  };
  // Until the camera has been still for a while: the first picture in space can
  // take a second, for its shaders, and holds the animation up.
  const arrived = async () => {
    let [last, since] = ["", performance.now()];
    for (const start = since; performance.now() - since < 250 && performance.now() - start < 8000; await frames(1)) {
      const now = JSON.stringify([v.getOrbit(), v.getZoom(), v.dimensions, v.screenToWorld(0, 0)]);
      if (now !== last) [last, since] = [now, performance.now()];
    }
  };
  const differing = (a, b) => a.reduce((n, p, i) => n + (p !== b[i]), 0);
`;
const run = (page, body) => page.evaluate(`(async () => { ${HELPERS} ${body} })()`);

/** From the plane into space and back. */
async function switchChecks(page, check) {
  const went = await run(page, `
    v.stopSimulation(); v.setSimulationEnabled(false); v.fitView({ duration: 0 }); await frames(5);
    const before = await picture();
    const changes = []; const off = v.on("cameraChange", (c) => changes.push(c));
    v.setDimensions(3); await frames(2);
    const early = differing(before, await picture());
    await arrived();
    const inside = { dimensions: v.dimensions, orbit: v.getOrbit(), last: changes.at(-1), steps: changes.length };
    const seen = differing(before, await picture());
    v.setDimensions(2); await arrived();
    off();
    return { inside, early, seen, dimensions: v.dimensions, orbit: v.getOrbit() ?? null, last: changes.at(-1), back: differing(before, await picture()) };
  `);
  const { inside } = went;
  check("a graph turns into space with an animation", inside.dimensions === 3 && inside.steps > 5 && Math.abs(inside.orbit.yaw) > 5 && "z" in inside.last && went.seen > 1000 && went.early < went.seen, JSON.stringify({ inside, early: went.early, seen: went.seen }));
  check("and back to exactly the picture from before", went.dimensions === 2 && went.orbit === null && !("z" in went.last) && went.back === 0, `${went.back} pixels differ`);
}

async function pointerChecks(page, check, sleep) {
  // Three nodes; the third is in front of the first.
  await run(page, `
    v.setDimensions(3, { duration: 0 });
    v.setData({ nodeCount: 4, edges: [0, 1], positions: new Float32Array([-60, 0, 60, 0, -60, 0, 0, 60]), positionsZ: new Float32Array([0, 0, 15, -30]), sizes: new Float32Array(4).fill(8) });
    window.__front = async () => { v.setOrbit({ yaw: 0, pitch: 0 }, { duration: 0 }); v.setZoom(1, { duration: 0 }); v.fitViewToPoints([-120, -90, 120, 90], { duration: 0, padding: 0.1 }); await frames(4); };
    await window.__front(); v.clearSelection();
    window.__got = [];
    for (const name of ["nodeClick", "nodeDragStart", "nodeDrag", "nodeDragEnd", "nodeHover"]) v.on(name, (e) => window.__got.push([name, e]));
  `);
  const node = (i) => page.evaluate(`window.__view.nodeScreenPosition(${i})`);
  const camera = () => page.evaluate("(() => { const v = window.__view; const o = v.getOrbit(); const at = v.screenToWorld(240, 180); return { ...o, ...at, zoom: v.getZoom() }; })()");
  const got = () => page.evaluate("window.__got.splice(0)");
  const drag = async (from, to, { rest = 0 } = {}) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    if (rest) await sleep(rest);
    await page.mouse.up();
    await sleep(60);
  };
  const turned = (a, b) => Math.abs(((b.yaw - a.yaw + 540) % 360) - 180);
  const still = (a, b, keys, by = 0.01) => keys.every((k) => Math.abs(a[k] - b[k]) < by);

  const first = await node(0); // the other is drawn there too
  await page.mouse.move(first.x, first.y);
  await sleep(250);
  await page.mouse.click(first.x, first.y);
  await sleep(100);
  const clicked = await got();
  const chosen = await page.evaluate("[...window.__view.getSelection()]");
  check("the node in front is hovered, clicked and selected", clicked.some((e) => e[0] === "nodeHover" && e[1] === 2) && clicked.some((e) => e[0] === "nodeClick" && e[1] === 2) && String(chosen) === "2", JSON.stringify({ clicked, chosen }));
  await page.evaluate("window.__view.clearSelection()");

  const empty = { x: 240, y: 300 };
  const c0 = await camera();
  await drag(empty, { x: 320, y: 270 }, { rest: 200 });
  const c1 = await camera();
  check("a drag on empty canvas turns the graph around the middle", c1.yaw < c0.yaw - 10 && Math.abs(c1.pitch - c0.pitch) > 3 && still(c0, c1, ["x", "y", "z", "zoom"], 0.1), JSON.stringify([c0, c1]));

  await page.keyboard.down("Shift");
  await drag(empty, { x: 300, y: 300 });
  await page.keyboard.up("Shift");
  const c2 = await camera();
  check("and with Shift moves it", still(c1, c2, ["yaw", "pitch", "zoom"]) && Math.hypot(c2.x - c1.x, c2.z - c1.z) > 10, JSON.stringify([c1, c2]));

  await got();
  const from = await node(1);
  await drag(from, { x: from.x - 40, y: from.y - 30 }, { rest: 200 });
  await sleep(300);
  const [to, events, c3] = [await node(1), await got(), await camera()];
  const ends = events.filter((e) => e[0].startsWith("nodeDrag"));
  const right = Math.hypot(to.x - from.x + 40, to.y - from.y + 30) < 2;
  check("a dragged node follows the pointer, reported with z, and the camera stays", right && ends[0]?.[0] === "nodeDragStart" && ends.at(-1)?.[0] === "nodeDragEnd" && ends.every((e) => Number.isFinite(e[1].z)) && still(c2, c3, ["yaw", "pitch", "x", "y", "z"]), JSON.stringify({ from, to, ends: ends.length }));

  await page.mouse.move(to.x, to.y);
  await page.mouse.wheel({ deltaY: -200 });
  await sleep(150);
  const [after, c4] = [await node(1), await camera()];
  check("the wheel goes nearer to what is under the pointer", c4.zoom > c3.zoom * 1.1 && Math.hypot(after.x - to.x, after.y - to.y) < 1.5, JSON.stringify({ to, after, zooms: [c3.zoom, c4.zoom] }));

  await drag({ x: 100, y: 330 }, { x: 220, y: 330 });
  const s1 = await camera();
  await sleep(250);
  const s2 = await camera();
  await sleep(2500);
  const s3 = await camera();
  await sleep(200);
  const s4 = await camera();
  check("it turns on when let go in motion, and comes to rest", turned(s1, s2) > 1 && turned(s2, s3) > 0.1 && s3.yaw === s4.yaw, [s1, s2, s3, s4].map((s) => s.yaw.toFixed(2)).join(" "));

  await page.focus("canvas");
  await page.keyboard.press("0");
  const home = await run(page, `
    await arrived();
    const o = v.getOrbit(); const inside = [0, 1, 2, 3].every((i) => { const p = v.nodeScreenPosition(i); return p.x > 0 && p.y > 0 && p.x < 480 && p.y < 360; });
    v.zoomToNode(3, { duration: 0 }); await frames(3); v.setOrbit({ yaw: 120, pitch: 40 }, { duration: 0 }); await frames(3);
    const p = v.nodeScreenPosition(3); return { o, inside, p };
  `);
  check("the key 0 shows it all the way it was seen first", Math.abs(home.o.yaw - 28.6) < 1 && Math.abs(home.o.pitch - 17.2) < 1 && home.inside, JSON.stringify(home.o));
  check("after zoomToNode the camera circles around that node", Math.hypot(home.p.x - 240, home.p.y - 180) < 1, JSON.stringify(home.p));
}

async function lookChecks(page, check) {
  const looks = await run(page, `
    await window.__front();
    const color = Float32Array.from({ length: 8 }, (_, i) => (i % 4 === 1 ? 0 : 1)); // magenta
    v.setData({ nodeCount: 2, edges: [], positions: new Float32Array([0, 0, 40, 0]), positionsZ: new Float32Array([0, -120]), sizes: new Float32Array(2).fill(20), colors: color });
    await window.__front();
    const reds = (p) => new Set([...p].map((x) => x & 255)).size;
    v.setSpaceOptions({ depthFade: 0 }); const sphere = reds(await picture());
    v.setSpaceOptions({ shading: "flat" }); const plain = await picture(); const flat = reds(plain);
    v.setSpaceOptions({ depthFade: 1 }); const faded = differing(plain, await picture());
    v.setSpaceOptions({ depthFade: 0, fieldOfView: 90 }); const wide = differing(plain, await picture());
    const options = v.getSpaceOptions();
    v.setSpaceOptions({ shading: "sphere", depthFade: 0.7, fieldOfView: 45 });
    return { sphere, flat, faded, wide, options };
  `);
  check("shading, depth fade and field of view change the picture", looks.sphere > looks.flat * 1.5 && looks.faded > 100 && looks.wide > 100 && looks.options.fieldOfView === 90, JSON.stringify(looks));
}

/** Shapes, pictures and the look of links, drawn and found under the pointer. */
async function styleChecks(page, check, sleep) {
  const looks = await run(page, `
    v.setData({ nodeCount: 2, edges: [0, 1], positions: new Float32Array([-80, 0, 80, 0]), positionsZ: new Float32Array(2), sizes: new Float32Array(2).fill(20), colors: new Float32Array([1, 0, 0, 1, 0, 1, 0, 1]) });
    await window.__front();
    const plain = await picture();
    const tile = document.createElement("canvas"); tile.width = tile.height = 64;
    const ctx = tile.getContext("2d"); ctx.fillStyle = "#00f"; ctx.fillRect(0, 0, 64, 64);
    const url = tile.toDataURL(), changed = {};
    const change = async (name, on, off) => { await on(); await frames(2); changed[name] = differing(plain, await picture()); off(); await frames(2); };
    await change("shapes", () => v.setNodeShapes({ values: ["square", "person"] }), () => v.setNodeShapes(undefined));
    await change("pictures", async () => { v.setNodeImages({ values: [url, null] }); await v.whenImagesLoaded(); }, () => v.setNodeImages(undefined));
    await change("arrows", () => v.setLinkArrows({ default: true }), () => v.setLinkArrows(undefined));
    await change("dashes", () => v.setLinkStyles({ default: "dashed" }), () => v.setLinkStyles(undefined));
    await change("gradient", () => v.setLinkOptions({ gradient: true }), () => v.setLinkOptions({ gradient: false }));
    const back = differing(plain, await picture());
    v.setLinkOptions({ curved: true }); await frames(4);
    window.__got.length = 0; v.on("linkClick", (e) => window.__got.push(["linkClick", e.index]));
    const [a, b] = [v.nodeScreenPosition(0), v.nodeScreenPosition(1)];
    return { changed, back, middle: { x: (a.x + b.x) / 2, y: a.y }, long: b.x - a.x };
  `);
  check("shapes, pictures, arrows, dashes and gradients are drawn and go away again", Object.values(looks.changed).every((n) => n > 20) && looks.back === 0, JSON.stringify(looks));
  // The top of the curve: 0.5 link lengths away with weight 0.8.
  const { x, y } = looks.middle;
  await page.mouse.click(x, y);
  await sleep(100);
  const beside = await page.evaluate("window.__got.filter((e) => e[0] === 'linkClick')");
  await page.mouse.click(x, y - (looks.long * 0.4) / 1.8);
  await sleep(100);
  const on = await page.evaluate("window.__got.filter((e) => e[0] === 'linkClick')");
  check("a curved link is clicked where it is drawn", beside.length === 0 && String(on) === "linkClick,0", JSON.stringify({ beside, on }));
  await page.evaluate("window.__view.setLinkOptions({ curved: false }); window.__view.clearSelection()");
}

/** Labels go with the nodes they name: hidden behind others, fainter at the back. */
async function labelChecks(page, check) {
  const seen = await run(page, `
    // From the front "behind" is right behind a node without a label; "beside" is as far away.
    v.setData({ nodeCount: 3, edges: [], positions: new Float32Array([0, 0, 0, 0, 50, 0]), positionsZ: new Float32Array([30, -60, -60]), sizes: new Float32Array(3).fill(8), labels: ["", "behind", "beside"] });
    const shown = () => Object.fromEntries([...document.querySelectorAll("canvas + div > div")].filter((d) => d.style.display !== "none").map((d) => [d.textContent, Number(getComputedStyle(d).opacity)]));
    const during = async (ms) => { const all = []; for (const at = performance.now(); performance.now() - at < ms; await frames(1)) all.push(shown()); return all; };
    v.setLabels({ showHovered: false, showFocused: false });
    await window.__front(); await during(700); const faint = shown().beside;
    v.setSpaceOptions({ depthFade: 0 }); v.setOrbit({ yaw: 1, pitch: 0 }, { duration: 0 }); await during(700); const front = shown();
    v.setOrbit({ yaw: 40, pitch: 0 }, { duration: 0 }); const coming = await during(700);
    v.setOrbit({ yaw: 0, pitch: 0 }, { duration: 0 }); const going = await during(900);
    v.setSpaceOptions({ depthFade: 0.7 });
    v.setSelection([1]); await during(400); const selected = shown(); v.clearSelection();
    v.setLabels({ ids: [1] }); await during(400); const asked = shown(); v.setLabels({ ids: [] });
    v.setDimensions(2, { duration: 0 }); await frames(4); v.setLabels({ dynamic: 0 }); await during(100); const flat = shown();
    v.setDimensions(3, { duration: 0 }); v.setLabels({ showHovered: true, showFocused: true }); await frames(4);
    const soft = (all) => all.filter((s) => s.behind > 0.05 && s.behind < 0.95).length;
    const first = going.findIndex((s) => s.behind === undefined);
    return { faint, front, side: coming.at(-1), coming: soft(coming), kept: going.slice(0, 3).every((s) => s.behind === 1), first, last: going.at(-1), selected, asked, flat };
  `);
  const { front, side, selected, asked, flat } = seen;
  check("a label is not shown while other nodes hide its node", front.behind === undefined && side.behind === 1 && seen.last.behind === undefined, JSON.stringify(seen));
  check("a label at the back is fainter", seen.faint > 0.1 && seen.faint < 0.9 && front.beside === 1, JSON.stringify(seen));
  check("a label comes softly and stays a moment when its node goes behind others", seen.coming > 0 && seen.kept && seen.first > 3, JSON.stringify(seen));
  check("a selected node and one that was asked for keep their labels", selected.behind === 1 && asked.behind === 1, JSON.stringify({ selected, asked }));
  check("labels in the plane are all as strong as ever", Object.values(flat).length > 0 && Object.values(flat).every((o) => o === 1), JSON.stringify(flat));
}

/** Clusters gather around a place in space, and come along into the plane. */
async function clusterChecks(page, check) {
  const got = await run(page, `
    const n = 60, edges = []; for (let i = 2; i < n; i++) edges.push(i, i - 2);
    v.setSimulationEnabled(true);
    v.setData({ nodeCount: n, edges, clusters: { values: Array.from({ length: n }, (_, i) => (i % 2 ? "back" : "front")), strength: 2, positions: { front: [0, 0, 200], back: [0, 0, -200] }, labels: { minSize: 0 } } });
    for (const at = performance.now(); performance.now() - at < 2500; ) await frames(1);
    v.setOrbit({ yaw: 90, pitch: 0 }, { duration: 0 }); await frames(8);
    const middle = (k) => { let sum = 0, count = 0; for (let i = k; i < n; i += 2) { sum += v.nodeScreenPosition(i).x; count++; } return sum / count; };
    const at = (z) => v.worldToScreen(0, 0, z).x;
    const out = { front: middle(0) - at(200), back: middle(1) - at(-200), apart: Math.abs(at(200) - at(-200)) };
    out.names = [...document.querySelectorAll("canvas + div > div")].filter((d) => d.style.display !== "none").map((d) => d.textContent).sort();
    v.setClusters(null); v.setSimulationEnabled(false);
    return out;
  `);
  check("clusters gather around their places in space and are named", got.apart > 50 && Math.abs(got.front) < got.apart * 0.15 && Math.abs(got.back) < got.apart * 0.15 && String(got.names) === "back,front", JSON.stringify(got));
}

/** A running layout, changes of the graph and the way back. */
/** A crowd that is pulled to the middle keeps apart in space only with collision. */
async function collisionChecks(page, check) {
  const got = await run(page, `
    const saved = v.getLayoutSettings(), n = 200, size = 8;
    let seed = 9; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const thrown = (k) => Float32Array.from({ length: k }, () => (rnd() - 0.5) * 100);
    const data = { nodeCount: n, edges: [0, 1], positions: thrown(2 * n), positionsZ: thrown(n), sizes: new Float32Array(n).fill(size) };
    // Seen from the front and from the side, that gives all three coordinates.
    const overlapping = async () => {
      const seen = async (yaw) => { v.setOrbit({ yaw, pitch: 0 }, { duration: 0 }); v.fitView({ duration: 0 }); await frames(8); return Array.from({ length: n }, (_, i) => { const p = v.nodeScreenPosition(i); return v.screenToWorld(p.x, p.y); }); };
      const [front, side] = [await seen(0), await seen(90)];
      let count = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (Math.hypot(front[i].x - front[j].x, front[i].y - front[j].y, side[i].z - side[j].z) < 0.8 * 2 * size) count++;
      return count;
    };
    const rest = async () => { const end = new Promise((r) => { const off = v.on("simulationEnd", () => { off(); r(); }); }); v.startSimulation(1); await Promise.race([end, new Promise((r) => setTimeout(r, 20000))]); await frames(20); };
    v.setSpaceOptions({ fieldOfView: 10 }); // hardly any perspective
    v.setSimulationEnabled(true); v.setLayoutSettings({ repulsion: 0, gravity: 0.5 });
    v.setData(data); await rest(); const without = await overlapping();
    v.setLayoutSettings({ collision: 1 }); await rest(); const on = await overlapping();
    v.setLayoutSettings(saved); v.setSpaceOptions({ fieldOfView: 45 }); v.setSimulationEnabled(false);
    return { dimensions: v.dimensions, without, on };
  `);
  check("collision keeps nodes apart in space", got.dimensions === 3 && got.without > 500 && got.on * 10 < got.without, JSON.stringify(got));
}

async function dataChecks(page, check) {
  const data = await run(page, `
    v.setSimulationEnabled(true);
    const n = 300, edges = []; for (let i = 1; i < n; i++) edges.push(i, i >> 1);
    v.setData({ nodeCount: n, edges }); const at = performance.now(); while (performance.now() - at < 1500) await frames(1);
    const extent = () => { const all = []; for (let i = 0; i < n; i += 5) { const p = v.nodeScreenPosition(i); if (p) all.push(p); } const w = (k) => Math.max(...all.map((p) => p[k])) - Math.min(...all.map((p) => p[k])); return [w("x"), w("y")]; };
    v.setOrbit({ yaw: 0, pitch: 0 }, { duration: 0 }); await frames(3); const front = extent();
    v.setOrbit({ yaw: 90, pitch: 0 }, { duration: 0 }); await frames(3); const side = extent();
    const p0 = v.getOrbit();
    const update = v.updateData({ addNodes: { count: 2, positions: new Float32Array([0, 0, 5, 5]), positionsZ: new Float32Array([1, 2]) }, addLinks: [0, n], removeNodes: [n - 1] });
    await frames(5);
    const png = (await v.screenshot({ scale: 2 })).size;
    v.setDimensions(2); await frames(4); v.setData({ nodeCount: 3, edges: [0, 1] }); await frames(4);
    return { front, side, update: [update.nodeCount, update.firstNewNode], orbit: p0, png, dimensions: v.dimensions };
  `);
  check("the layout fills all three dimensions", data.side[0] > data.front[0] * 0.4, JSON.stringify([data.front, data.side]));
  check("nodes come and go, pictures are taken, and new data ends a change to the plane", String(data.update) === "301,299" && data.png > 1000 && data.dimensions === 2, JSON.stringify(data));
}

async function createChecks(page, check) {
  const made = await run(page, `
    const { SociogramView } = await import("/packages/sociogram/dist/index.js");
    const told = []; const warn = console.warn; console.warn = (...a) => told.push(a.join(" "));
    const on = async (options) => { const c = document.createElement("canvas"); c.style.cssText = "width:200px;height:150px;display:block"; document.body.append(c); const view = await SociogramView.create(c, options).catch((e) => e.name); if (typeof view === "string") { c.remove(); return view; } view.setData({ nodeCount: 3, edges: [0, 1, 1, 2] }); await frames(10); const out = [view.renderer, view.dimensions, view.nodeScreenPosition(1) !== undefined]; view.destroy(); c.remove(); return out.join(); };
    const out = [await on({ dimensions: 3, space: { shading: "flat" } }), await on({ dimensions: 3, renderer: "cpu" }), await on({ dimensions: 4 }), await on({ space: { fieldOfView: 1 } })];
    console.warn = warn;
    return { out, told };
  `);
  check("a view can start in space; without WebGPU it stays in the plane and says so", String(made.out) === "webgpu,3,true,cpu,2,true,RangeError,RangeError" && made.told.filter((t) => /three dimensions/.test(t)).length === 1, JSON.stringify(made));
}
