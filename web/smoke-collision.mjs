// Browser checks for collision and the impulse of `updateData`. Run by
// smoke2.mjs, which owns the page and the view.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function collisionChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  const out = await page.evaluate(`(async () => {
    const v = window.__view;
    const out = {};
    const n = 80, size = 8;
    let seed = 9;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const positions = new Float32Array(n * 2).map(() => (rnd() - 0.5) * 120);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // Pairs closer than 80% of touching, on screen.
    const overlapping = () => {
      const p = Array.from({ length: n }, (_, i) => v.nodeScreenPosition(i));
      let count = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        if (Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y) < 0.8 * 2 * size * v.getZoom()) count++;
      }
      return count;
    };
    const data = { nodeCount: n, edges: [0, 1], positions, sizes: new Float32Array(n).fill(size) };
    const saved = v.getLayoutSettings();
    v.setLayoutSettings({ repulsion: 0, gravity: 0.5 }); // crowd the nodes in the middle
    v.setSimulationEnabled(true);
    v.setLabels({ show: false });
    v.setData(data);
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    v.startSimulation(1);
    await wait(3000);
    out.without = overlapping();
    out.defaults = [v.getLayoutSettings().collision, v.getLayoutSettings().collisionRadius, v.getLayoutSettings().collisionPadding];
    v.setLayoutSettings({ collision: 1, collisionPadding: 1 });
    out.read = v.getLayoutSettings().collision;
    v.setData(data); // the settings stay for new data
    v.fitView({ duration: 0 });
    v.setZoom(1, { duration: 0 });
    // Until it rests: how many steps fit in a second differs between machines.
    const rested = new Promise((r) => { const off = v.on("simulationEnd", () => { off(); r(); }); });
    v.startSimulation(1);
    await Promise.race([rested, wait(30000)]);
    await wait(200);
    out.with = overlapping();
    try { v.setLayoutSettings({ collision: 2 }); out.bad = "no error"; } catch (e) { out.bad = e instanceof RangeError ? "ok" : String(e); }
    v.setLayoutSettings(saved);
    v.stopSimulation();
    v.setSimulationEnabled(false);
    return out;
  })()`);
  await sleep(100);
  check("without collision many nodes overlap", out.without > 20, JSON.stringify(out.without));
  check("collision keeps nodes apart (and stays for new data)", out.with * 5 < out.without && out.read === 1, JSON.stringify([out.without, out.with, out.read]));
  check("collision is off by default and takes 0 to 1 only", eq(out.defaults, [0, 0, 0]) && out.bad === "ok", JSON.stringify([out.defaults, out.bad]));
}
