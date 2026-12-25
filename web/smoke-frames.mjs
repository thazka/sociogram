// Browser checks for what is drawn while the layout runs. They count frames and
// steps, not time. Run by smoke2.mjs, which owns the page and the view.

export async function frameChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  const out = await page.evaluate(`(async () => {
    const v = window.__view, n = 30000;
    const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
    const own = GPUCanvasContext.prototype.getCurrentTexture;
    let draws = 0, steps = 0;
    GPUCanvasContext.prototype.getCurrentTexture = function () { draws++; return own.call(this); };
    const off = v.on("simulationTick", () => steps++);
    // Until 30 steps were made, or 600 frames went by.
    const count = async (each) => {
      await nextFrame();
      draws = steps = 0;
      let frames = 0;
      for (; steps < 30 && frames < 600; frames++) { each?.(frames); await nextFrame(); }
      return { frames, draws, steps };
    };
    const saved = v.getZoom();
    try {
      const edges = Uint32Array.from({ length: n * 6 }, (_, i) => (i % 2 === 0 ? (i >> 1) % n : ((i >> 1) * 7919) % n));
      v.setSimulationEnabled(true);
      v.setData({ nodeCount: n, edges });
      await v.whenIdle();
      v.startSimulation(1);
      const running = await count();
      v.startSimulation(1);
      const zooming = await count((i) => v.setZoom(saved * (1 + (i % 10) / 100), { duration: 0 }));
      v.stopSimulation();
      for (let i = 0; i < 30; i++) await nextFrame();
      draws = 0;
      for (let i = 0; i < 30; i++) await nextFrame();
      return { running, zooming, still: draws };
    } finally {
      GPUCanvasContext.prototype.getCurrentTexture = own;
      off();
      v.stopSimulation();
      v.setSimulationEnabled(false);
    }
  })()`);
  await sleep(100);
  const { running, zooming, still } = out;
  check("while the layout runs, every frame drawn shows a new step", running.steps >= 30 && running.draws <= running.steps + 2, JSON.stringify(running));
  check("a moving camera is drawn on every frame, also while a step is running", zooming.steps > 0 && zooming.draws >= zooming.frames - 2, JSON.stringify(zooming));
  check("a still graph is not drawn", still === 0, String(still));
}
