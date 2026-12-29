// Browser checks for fingers on the graph, sent the way a touch screen does.
// Run by smoke2.mjs, which owns the page and the view.

import { inFirefox } from "./chrome.mjs";

/** Sends the touch events of Chrome to Firefox, which wants a call per finger. */
function firefoxFingers(page) {
  const down = new Map();
  return async (type, points) => {
    const lifted = points.length > 0 ? points.map((p) => p.id) : [...down.keys()];
    if (type === "touchEnd") {
      for (const id of lifted) {
        await down.get(id).end();
        down.delete(id);
      }
      return;
    }
    for (const { id, x, y } of points) {
      if (down.has(id)) await down.get(id).move(x, y);
      else down.set(id, await page.touchscreen.touchStart(x, y));
    }
  };
}

/** `fingers(type, points)` sends touch events; `cdp` is the session of Chrome. */
export async function fingersOf(page) {
  if (inFirefox) return { fingers: firefoxFingers(page), done: async () => {} };
  const cdp = await page.createCDPSession();
  return { cdp, fingers: (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints }), done: () => cdp.detach() };
}

export async function touchChecks(page, check, sleep) {
  const { cdp, fingers, done } = await fingersOf(page);
  const setup = () =>
    page.evaluate(`(async () => {
      const v = window.__view;
      v.setSelectionTool("none");
      v.setSimulationEnabled(false); // the nodes must stay where the fingers go
      v.setData({ nodeCount: 3, edges: [0, 1], positions: new Float32Array([-60, 0, 60, 0, 0, 80]), sizes: new Float32Array(3).fill(8) });
      v.fitView({ duration: 0 });
      v.setZoom(1, { duration: 0 });
      await v.whenIdle();
      await new Promise((r) => setTimeout(r, 300)); // picking follows a moment later
      v.clearSelection();
      window.__touch = [];
      window.__offs?.forEach((off) => off());
      window.__offs = ["nodeClick", "nodeDragStart", "nodeDragEnd", "selectionChange"].map((name) => v.on(name, () => window.__touch.push(name)));
      window.__client = (wx, wy) => { const p = v.worldToScreen(wx, wy); const r = document.querySelector("canvas").getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; };
    })()`);
  const at = (x, y) => page.evaluate(`window.__client(${x}, ${y})`);
  const seen = () => page.evaluate("window.__touch.splice(0)");
  const zoom = () => page.evaluate("window.__view.getZoom()");
  // `touchEnd` lifts the fingers it names, or all. Moves arrive with the next frame.
  const send = async (type, ...points) => {
    await fingers(type, points.map((p, id) => ({ x: p.x, y: p.y, id: p.id ?? id })));
    await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
  };
  const near = (a, b, by = 1.5) => Math.abs(a.x - b.x) < by && Math.abs(a.y - b.y) < by;
  const side = (p, dx, dy = 0) => ({ x: p.x + dx, y: p.y + dy });
  const text = (...all) => JSON.stringify(all);

  await setup();
  const [left, right] = [await at(-60, 0), await at(60, 0)];
  // Two fingers on two nodes; the nodes follow them.
  await send("touchStart", left);
  await send("touchStart", left, right);
  for (let i = 1; i <= 8; i++) await send("touchMove", side(left, -10 * i, 4 * i), side(right, 5 * i, 4 * i));
  const ends = [side(left, -80, 32), side(right, 40, 32)];
  const nodes = [await at(-60, 0), await at(60, 0)];
  const z = await zoom();
  const spread = (ends[1].x - ends[0].x) / (right.x - left.x);
  check("what is under two fingers stays under them", near(nodes[0], ends[0]) && near(nodes[1], ends[1]) && Math.abs(z - spread) < 0.03, text(nodes, ends, z, spread));

  // One is lifted: the other pans on from where it is.
  await send("touchEnd", ends[0]);
  await sleep(50);
  const still = await at(60, 0);
  await send("touchMove", { ...side(ends[1], 0, 30), id: 1 });
  const moved = await at(60, 0);
  await send("touchEnd");
  await sleep(50);
  const events = await seen();
  check("the finger that is left pans on without a jump", near(still, ends[1]) && near(moved, side(ends[1], 0, 30)) && (await zoom()) === z, text(still, moved));
  check("a pinch on nodes neither clicks, drags nor selects", events.length === 0, text(events));

  // A drag that turns into a pinch.
  await setup();
  const node = await at(-60, 0);
  await send("touchStart", node);
  await send("touchMove", side(node, 0, 20));
  await send("touchMove", side(node, 0, 40));
  await send("touchStart", side(node, 0, 40), side(node, 200, 40));
  await send("touchMove", side(node, 0, 40), side(node, 300, 40));
  const dragged = await seen();
  await send("touchEnd");
  check("a second finger puts the dragged node down and zooms", dragged.join() === "nodeDragStart,nodeDragEnd" && (await zoom()) > 1.4, text(dragged, await zoom()));

  await setup();
  const tap = await at(60, 0);
  await send("touchStart", tap);
  await send("touchMove", side(tap, 6));
  await send("touchMove", side(tap, 1));
  await send("touchEnd");
  await sleep(50);
  const tapped = await seen();
  check("a tap that trembles is a click and shifts nothing", tapped.includes("nodeClick") && !tapped.includes("nodeDragStart") && near(await at(60, 0), tap, 0.01), text(tapped));

  // A touchpad: the browser itself makes wheel events of the pinch. Where the
  // pixel density is emulated, as here, it divides them by it; on a real dense
  // screen (--force-device-scale-factor) it does not.
  // Firefox has no way to test it.
  if (cdp) {
    await setup();
    const middle = await at(0, 0);
    await page.mouse.move(middle.x, middle.y);
    await cdp.send("Input.synthesizePinchGesture", { ...middle, scaleFactor: 2 ** (await page.evaluate("devicePixelRatio")), relativeSpeed: 400, gestureSourceType: "mouse" });
    await sleep(100);
    const pad = await zoom();
    const scale = await page.evaluate("visualViewport.scale");
    check("a pinch on a touchpad zooms the graph as far, not the page", Math.abs(pad - 2) < 0.2 && scale === 1, text(pad, scale));
  }

  // The page's own answer to fingers stays, and the canvas gets its own back.
  const actions = await page.evaluate(`(async () => {
    const { SociogramView } = await import("/packages/sociogram/dist/index.js");
    const out = [];
    for (const own of ["", "pan-y"]) {
      const canvas = document.createElement("canvas");
      canvas.style.touchAction = own;
      document.body.append(canvas);
      const v = await SociogramView.create(canvas);
      const during = canvas.style.touchAction;
      v.destroy();
      out.push(during, canvas.style.touchAction);
      canvas.remove();
    }
    window.__offs.forEach((off) => off());
    return out;
  })()`);
  check("fingers are kept from the page unless it says otherwise", actions.join() === "none,,pan-y,pan-y", text(actions));
  await done();
}
