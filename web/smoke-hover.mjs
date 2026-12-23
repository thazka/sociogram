// Browser checks for hovering after the data changes under a resting pointer.
// Run by smoke2.mjs, which owns the page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function hoverChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  // A hub (node 1) with four links: they all pass under the hub.
  const data = `{ nodeCount: 5, edges: [1, 0, 0, 1, 1, 2, 1, 3, 1, 4], positions: new Float32Array([0, 0, 100, 0, 200, 0, 100, 100, 100, -100]), sizes: new Float32Array(5).fill(6) }`;
  const hub = await page.evaluate(`(async () => {
    const v = window.__view;
    v.setSimulationEnabled(false);
    v.setLinkOptions({ hover: true });
    v.setData(${data});
    v.fitView({ duration: 0, padding: 0.2 });
    const r = document.querySelector("canvas").getBoundingClientRect();
    const p = v.worldToScreen(100, 0);
    return { x: r.left + p.x, y: r.top + p.y };
  })()`);
  await page.mouse.move(hub.x, hub.y, { steps: 4 });
  await sleep(500);
  await page.evaluate(`(() => {
    const v = window.__view;
    window.__hover = { node: [], link: [] };
    const a = v.on("nodeHover", (i) => window.__hover.node.push(i));
    const b = v.on("linkHover", (i) => window.__hover.link.push(i === null ? null : "a link"));
    window.__hoverOff = () => { a(); b(); };
  })()`);

  // the pointer does not move from here on
  const after = async (change) => {
    await page.evaluate(`window.__hover.node.length = 0; window.__hover.link.length = 0; ${change}`);
    await sleep(600);
    return page.evaluate("window.__hover");
  };
  const replaced = await after(`window.__view.setData(${data})`);
  check("after setData the node under a resting pointer is hovered again, not a link below it",
    eq(replaced, { node: [null, 1], link: [] }), JSON.stringify(replaced));
  const updated = await after(`window.__view.updateData({ removeNodes: [4] })`);
  check("after updateData the node under a resting pointer is hovered again, not a link below it",
    eq(updated, { node: [null, 1], link: [] }), JSON.stringify(updated));

  // Code moves the camera: another node comes under the resting pointer.
  const moved = await after(`window.__view.zoomToNode(2, { zoom: window.__view.getZoom(), duration: 0 });`);
  check("moving the camera by code hovers what is under the resting pointer now",
    eq(moved, { node: [2], link: [] }), JSON.stringify(moved));

  await page.evaluate("window.__hoverOff()");
  await page.mouse.move(3, 3);
}
