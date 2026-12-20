// Browser checks for `updateData`: adding and removing nodes and links keeps
// what the user sees. Run by smoke2.mjs, which owns the page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function updateChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  const out = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = {};
    v.setData({ nodeCount: 3, edges: [0, 1, 1, 2], positions: new Float32Array([-60, 0, 0, 0, 60, 0]), sizes: new Float32Array(3).fill(10),
      labels: ["a", "b", "c"], nodeColors: { strategy: "direct", values: ["#ff0000", "#00ff00", "#0000ff"] }, linkArrows: { default: true } });
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    v.setLabels({ show: true, maxLabels: 10 });
    v.setSelection([2]);
    v.setPinnedNodes([0, 2]);
    window.__selected = [];
    const off = v.on("selectionChange", (e) => window.__selected.push([...e.nodes]));
    const before = v.worldToScreen(0, 0);
    const done = v.updateData({ addNodes: { count: 1, positions: new Float32Array([0, 40]), sizes: new Float32Array([10]), colors: new Float32Array([1, 1, 0, 1]), labels: ["d"] },
      addLinks: [2, 3], removeNodes: [1] });
    off();
    out.kept = [[...v.getSelection()], [...v.getPinnedNodes()], window.__selected];
    v.clearSelection(); // or everything outside it is dimmed in the picture
    const s = await t.shot();
    out.maps = [[...done.nodeMap], [...done.linkMap], done.nodeCount, done.linkCount, done.firstNewNode, done.firstNewLink];
    out.pixels = [t.px(s, 60, 0), t.px(s, 0, 40), t.px(s, -60, 0)];
    out.gone = t.px(s, 0, 0).join() === [s.d[0], s.d[1], s.d[2]].join();
    out.camera = JSON.stringify(v.worldToScreen(0, 0)) === JSON.stringify(before);
    await new Promise((r) => setTimeout(r, 500));
    out.labels = [...document.querySelectorAll("body *")].filter((e) => e.children.length === 0 && e.offsetParent !== null && /^[abcd]$/.test(e.textContent)).map((e) => e.textContent).sort();
    try { v.updateData({ addLinks: [0, 9] }); out.bad = "no error"; } catch (e) { out.bad = e instanceof RangeError ? "ok" : String(e); }
    out.after = done.nodeCount;
    return out;
  })()`);
  await sleep(100);
  check("updateData reports where every node and link went", eq(out.maps, [[0, -1, 1], [-1, -1], 3, 1, 2, 0]), JSON.stringify(out.maps));
  check("kept nodes keep place and colour, added ones are drawn, removed ones are gone", eq(out.pixels, [[0, 0, 255], [255, 255, 0], [255, 0, 0]]) && out.gone, JSON.stringify([out.pixels, out.gone]));
  check("updateData leaves the camera, selection and pins on their nodes", out.camera && eq(out.kept, [[1], [0, 1], [[1]]]), JSON.stringify([out.camera, out.kept]));
  check("labels follow their nodes and added nodes have theirs", eq(out.labels, ["a", "c", "d"]), JSON.stringify(out.labels));
  check("a bad change is a RangeError", out.bad === "ok", String(out.bad));
  await page.evaluate("window.__view.setLabels({ show: false }); window.__view.clearSelection(); window.__view.setPinnedNodes([])");
}
