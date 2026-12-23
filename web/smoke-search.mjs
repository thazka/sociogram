// Browser checks for node columns and search. Run by smoke2.mjs, which owns the
// page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function searchChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  const out = await page.evaluate(`(async () => {
    const v = window.__view;
    const out = {};
    v.setData({ nodeCount: 3, edges: [0, 1, 1, 2], positions: new Float32Array([-60, 0, 0, 40, 60, 0]),
      labels: ["Ada", "Grace", "Adele"], nodeData: { team: ["red", "green", "blue"] } });
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    const canvas = document.querySelector("canvas");
    // How far a node is from the middle of the canvas, in CSS pixels.
    const off = (i) => {
      const p = v.nodeScreenPosition(i);
      return Math.round(Math.hypot(p.x - canvas.clientWidth / 2, p.y - canvas.clientHeight / 2));
    };
    out.rows = await v.searchNodes("ad", { returnFields: ["label", "team"] });
    out.still = v.getZoom();
    const green = await v.findNodes("green", { reveal: { duration: 0 } });
    await new Promise((r) => setTimeout(r, 300));
    out.one = [[...green], off(1), v.getZoom(), v.getSelection().length];
    const both = await v.findNodes("ad", { reveal: { duration: 0 } });
    await new Promise((r) => setTimeout(r, 300));
    const inside = [...both].every((i) => { const p = v.nodeScreenPosition(i); return p.x >= 0 && p.y >= 0 && p.x <= canvas.clientWidth && p.y <= canvas.clientHeight; });
    v.setSelection(both);
    out.many = [[...both], inside, [...v.getSelection()]];
    v.clearSelection();
    v.updateData({ addNodes: { count: 1, labels: ["Alan"], data: { team: ["gold"] } }, removeNodes: [0] });
    out.after = [[...(await v.findNodes("gold"))], [...(await v.findNodes("blue"))], [...(await v.findNodes("Ada"))], [...(await v.findNodes("alan"))]];
    try { await v.searchNodes("a", { fields: ["nope"] }); out.bad = "no error"; } catch (e) { out.bad = e instanceof RangeError ? "ok" : String(e); }
    // Big enough that the scan takes turns; new data arrives in the middle.
    v.setData({ nodeCount: 200000, edges: [], labels: Array.from({ length: 200000 }, (_, i) => "node " + i) });
    const stale = v.findNodes("node", { reveal: true });
    v.setData({ nodeCount: 1, edges: [], labels: ["a"] });
    out.stale = await stale.then(() => "answered", (e) => e.name);
    return out;
  })()`);
  await sleep(100);
  const rows = { rows: [{ index: 0, label: "Ada", team: "red" }, { index: 2, label: "Adele", team: "blue" }], totalCount: 2 };
  check("searchNodes returns rows and leaves the camera", eq(out.rows, rows) && Math.abs(out.still - 1) < 0.001, JSON.stringify([out.rows, out.still]));
  check("reveal zooms to a single match without selecting it", eq(out.one[0], [1]) && out.one[1] <= 2 && Math.abs(out.one[2] - 3) < 0.001 && out.one[3] === 0, JSON.stringify(out.one));
  check("reveal fits several matches, which can then be selected", eq(out.many, [[0, 2], true, [0, 2]]), JSON.stringify(out.many));
  check("search follows updateData", eq(out.after, [[2], [1], [], [2]]), JSON.stringify(out.after));
  check("an unknown column is a RangeError", out.bad === "ok", String(out.bad));
  check("new data makes a running search give up", out.stale === "AbortError", String(out.stale));
}
