// Browser checks for clusters: nodes gather, clusters are named on screen and
// the names go away again. Run by smoke2.mjs, which owns the page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function clusterChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  const out = await page.evaluate(`(async () => {
    const v = window.__view, t = window.__t;
    const out = {};
    const n = 60;
    let seed = 5;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const positions = new Float32Array(n * 2).map(() => (rnd() - 0.5) * 300);
    const colors = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) colors.set(i < n / 2 ? [1, 0, 0, 1] : [0, 1, 0, 1], i * 4);
    const values = Array.from({ length: n }, (_, i) => (i < n / 2 ? "Red" : "Green"));
    const base = { nodeCount: n, edges: [0, 1], positions, sizes: new Float32Array(n).fill(5), colors };
    // Standard deviation of the red pixels, as the spread of the red group.
    const spread = async () => {
      const s = await t.shot();
      let c = 0, sx = 0, sy = 0, sxx = 0, syy = 0;
      for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
        const i = (y * s.w + x) * 4;
        if (s.d[i] > 200 && s.d[i + 1] < 60 && s.d[i + 2] < 60) { c++; sx += x; sy += y; sxx += x * x; syy += y * y; }
      }
      return c < 20 ? -1 : Math.sqrt(sxx / c - (sx / c) ** 2 + syy / c - (sy / c) ** 2) / t.ratio();
    };
    const places = { Red: [-80, 0], Green: [80, 0] };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const names = () => [...document.querySelectorAll("body *")].filter((e) => e.children.length === 0 && e.offsetParent !== null && /^(Red|Green)$/.test(e.textContent)).map((e) => e.textContent).sort();
    v.setLabels({ show: true });
    v.setSimulationEnabled(true); // the shared view starts with it off
    v.setData(base);
    v.startSimulation(1);
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    await wait(2500);
    out.loose = await spread();
    out.noNames = names();
    v.setData({ ...base, clusters: { values, strength: 2, positions: places, labels: { minSize: 0 } } });
    v.startSimulation(1);
    v.setZoom(1, { duration: 0 });
    await wait(2500);
    out.tight = await spread();
    out.named = names();
    out.getNames = [...v.getClusterNames()];
    v.setClusters({ values, strength: 2, positions: places, labels: false });
    await wait(300);
    out.unlabelled = names();
    v.setClusters({ values, strength: 2, positions: places }); // the default hides clusters under 24 px
    await wait(300);
    out.small = names();
    v.setClusters({ values, strength: 2, positions: places, labels: { minSize: 0 } });
    await wait(300);
    out.relabelled = names();
    v.setClusters(null);
    await wait(300);
    out.removed = names();
    out.noneLeft = v.getClusterNames().length;
    v.setClusters({ values, labels: { minSize: 0 } });
    v.updateData({ addNodes: { count: 1, clusters: ["Red"] } });
    try { v.updateData({ addNodes: { count: 1, clusters: ["Blue"] } }); out.bad = "no error"; } catch (e) { out.bad = e instanceof RangeError ? "ok" : String(e); }
    try { v.setClusters({ values: ["a"] }); out.bad2 = "no error"; } catch (e) { out.bad2 = e instanceof RangeError ? "ok" : String(e); }
    return out;
  })()`);
  await sleep(100);
  check("nodes of a cluster gather", out.loose > 0 && out.tight > 0 && out.tight < out.loose * 0.7, JSON.stringify([out.loose, out.tight]));
  check("clusters are named on screen, once each, and only when asked", eq(out.noNames, []) && eq(out.named, ["Green", "Red"]) && eq(out.getNames, ["Red", "Green"]), JSON.stringify([out.noNames, out.named, out.getNames]));
  check("cluster names follow labels:false, a new spec and null", eq(out.unlabelled, []) && eq(out.small, []) && eq(out.relabelled, ["Green", "Red"]) && eq(out.removed, []) && out.noneLeft === 0, JSON.stringify([out.unlabelled, out.small, out.relabelled, out.removed, out.noneLeft]));
  check("a cluster that does not exist is a RangeError", out.bad === "ok" && out.bad2 === "ok", JSON.stringify([out.bad, out.bad2]));
  await page.evaluate("window.__view.setClusters(null); window.__view.stopSimulation(); window.__view.setSimulationEnabled(false)");
}
