// Browser checks for fingers and the keys W, A, S and D on a graph in space.
// Run by smoke-space.mjs, which owns the page and has put four nodes on it.
import { fingersOf } from "./smoke-touch.mjs";

const EMPTY = { x: 240, y: 310 };
const side = (p, dx, dy = 0) => ({ ...p, x: p.x + dx, y: p.y + dy });
const text = (...all) => JSON.stringify(all);
const near = (a, b, by) => Math.hypot(a.x - b.x, a.y - b.y) < by;

/** What both kinds of checks ask of the page. */
const asks = (page) => ({
  front: () => page.evaluate("window.__front()"),
  node: (i) => page.evaluate(`window.__view.nodeScreenPosition(${i})`),
  got: () => page.evaluate("window.__got.splice(0).map((e) => e[0]).filter((name) => name !== 'nodeHover')"),
  camera: () => page.evaluate("(() => { const v = window.__view; return { ...v.getOrbit(), ...v.screenToWorld(240, 180), zoom: v.getZoom() }; })()"),
  frames: () => page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))"),
});
const sameWay = (a, b) => Math.abs(a.yaw - b.yaw) < 0.01 && Math.abs(a.pitch - b.pitch) < 0.01;
const samePlace = (a, b) => ["x", "y", "z", "zoom"].every((k) => Math.abs(a[k] - b[k]) < 0.1);

export async function spaceTouchChecks(page, check, sleep) {
  const { front, node, got, camera, frames } = asks(page);
  const { fingers, done } = await fingersOf(page);
  const send = async (type, ...points) => {
    await fingers(type, points.map((p, id) => ({ x: p.x, y: p.y, id: p.id ?? id })));
    await frames();
  };
  await front();
  await got();

  const c0 = await camera();
  await send("touchStart", EMPTY);
  for (let i = 1; i <= 4; i++) await send("touchMove", side(EMPTY, 20 * i, -5 * i));
  const c1 = await camera();
  // Half a turn is as far as the view is high, less what a trembling finger may move.
  check("one finger on empty canvas turns the graph as far as it goes", c1.yaw < c0.yaw - 25 && c1.yaw > c0.yaw - 41 && c1.pitch < -5 && samePlace(c0, c1), text(c0, c1));

  const two = side(EMPTY, -120, -20);
  await send("touchStart", side(EMPTY, 80, -20), two);
  for (let i = 1; i <= 4; i++) await send("touchMove", side(EMPTY, 80 - 10 * i, -20 - 10 * i), side(two, -10 * i, -10 * i));
  const c2 = await camera();
  check("a second finger ends the turn, and two together move the graph", sameWay(c1, c2) && Math.abs(c2.zoom - c1.zoom) < 0.01 && !samePlace(c1, c2), text(c1, c2));
  await send("touchEnd");
  await sleep(200);
  check("which does not turn on when they are let go, nor click", sameWay(c2, await camera()) && (await got()).length === 0, text(c2, await camera()));

  await front();
  const middle = await node(1);
  const z0 = (await camera()).zoom;
  await send("touchStart", side(middle, -30));
  await send("touchStart", side(middle, -30), side(middle, 30));
  for (let i = 1; i <= 6; i++) await send("touchMove", side(middle, -30 - 5 * i), side(middle, 30 + 5 * i));
  const [held, c3] = [await node(1), await camera()];
  check("a pinch goes nearer to the node between the fingers", Math.abs(c3.zoom / z0 - 2) < 0.25 && near(held, middle, 2) && sameWay(c3, { yaw: 0, pitch: 0 }), text(middle, held, z0, c3));
  await send("touchEnd");
  await got();

  await front();
  const from = await node(1);
  await send("touchStart", from);
  for (let i = 1; i <= 4; i++) await send("touchMove", side(from, -10 * i, -10 * i));
  await send("touchEnd");
  await sleep(300);
  const [to, moved, c4] = [await node(1), await got(), await camera()];
  check("a finger on a node drags it and the camera stays", near(to, side(from, -40, -40), 2) && moved[0] === "nodeDragStart" && moved.at(-1) === "nodeDragEnd" && sameWay(c4, { yaw: 0, pitch: 0 }), text(from, to, moved, c4));

  await send("touchStart", to);
  await send("touchMove", side(to, 5));
  await send("touchEnd");
  await sleep(60);
  const tapped = await got();
  check("a tap is a click and turns nothing", tapped.join() === "nodeClick" && sameWay(c4, await camera()), text(tapped));
  await page.evaluate("window.__view.clearSelection()");
  await done();
}

export async function spaceKeyChecks(page, check, sleep) {
  const { front, camera, frames } = asks(page);
  const hold = async (key, ms, during = sleep) => {
    await page.keyboard.down(key);
    await during(ms);
    await page.keyboard.up(key);
  };
  const rested = async () => {
    let [last, now] = [undefined, await camera()];
    for (let i = 0; i < 40 && text(last) !== text(now); i++) {
      await sleep(80);
      [last, now] = [now, await camera()];
    }
    return now;
  };
  await front();
  await page.focus("canvas");
  const c0 = await camera();
  const ways = [];
  for (const key of ["d", "a", "w", "s"]) {
    await front();
    await hold(key, 200);
    const [end, rest] = [await camera(), await rested()];
    ways.push([end.yaw - c0.yaw, end.pitch - c0.pitch, rest.yaw - c0.yaw, rest.pitch - c0.pitch].map((v) => Math.round(((v + 540) % 360) - 180)));
    if (!samePlace(c0, rest)) ways.push("moved");
  }
  const [d, a, w, s] = ways;
  const only = (way, axis, sign) => Math.sign(way[axis]) === sign && way[axis] * sign > 5 && way[axis] * sign < 60 && way[1 - axis] === 0 && way[axis + 2] * sign >= way[axis] * sign && way[3 - axis] === 0;
  check("D, A, W and S look from the right, the left, above and below, around the middle", ways.length === 4 && only(d, 0, 1) && only(a, 0, -1) && only(w, 1, 1) && only(s, 1, -1), text(ways));

  await front();
  await page.keyboard.down("w");
  await page.keyboard.down("d");
  await sleep(150);
  const both = await camera();
  await page.evaluate("document.activeElement.blur()");
  await frames();
  const left = await camera();
  await sleep(150);
  const later = await camera();
  await page.keyboard.up("w");
  await page.keyboard.up("d");
  check("two keys turn both ways at once, and it stops when the keyboard goes elsewhere", both.yaw > 3 && both.pitch > 3 && sameWay(left, later), text(both, left, later));

  await page.focus("canvas");
  // Said by the page itself, because Firefox cannot be told to by a test.
  await page.evaluate("window.__media = window.matchMedia; window.matchMedia = (q) => (q.includes('reduced-motion') ? { matches: true } : window.__media(q)); 0");
  await front();
  await page.keyboard.press("d");
  await frames();
  const calm = await camera();
  await sleep(200);
  const still = await camera();
  await page.evaluate("window.matchMedia = window.__media; 0");
  check("with less motion a press is one step that does not glide", calm.yaw >= 9.9 && calm.yaw < 25 && sameWay(calm, still), text(calm, still));

  // The keys of the page stay the page's where they mean nothing here.
  const taken = await page.evaluate(`(async () => {
    const v = window.__view, canvas = document.querySelector("canvas");
    const taken = (code, more) => { const e = new KeyboardEvent("keydown", { code, key: "z", cancelable: true, ...more }); canvas.dispatchEvent(e); canvas.dispatchEvent(new KeyboardEvent("keyup", { code })); return e.defaultPrevented; };
    const out = [taken("KeyW"), taken("KeyW", { ctrlKey: true }), taken("KeyE")];
    v.setDimensions(2, { duration: 0 });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const before = JSON.stringify([v.getZoom(), v.screenToWorld(0, 0)]);
    out.push(v.dimensions, taken("KeyW"), before === JSON.stringify([v.getZoom(), v.screenToWorld(0, 0)]));
    v.setDimensions(3, { duration: 0 });
    return out;
  })()`);
  check("the keys go by their place, and are left to the page with Ctrl and in the plane", String(taken) === "true,false,false,2,false,true", text(taken));
  await front();
}
