// Browser checks for what is drawn while the layout runs. They count frames and
// steps, not time. Run by smoke2.mjs, which owns the page and the view.

export async function frameChecks(page, check, sleep) {
  await page.mouse.move(3, 3);
  const out = await page.evaluate(`(async () => {
    const v = window.__view, n = 30000;
    const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
    const own = GPUCanvasContext.prototype.getCurrentTexture;
    let draws = 0, steps = 0;
    const drawnAt = new Set();
    GPUCanvasContext.prototype.getCurrentTexture = function () { draws++; drawnAt.add(document.timeline.currentTime); return own.call(this); };
    const off = v.on("simulationTick", () => steps++);
    // The engine asks once after each layout step and once after each frame.
    const ownDone = GPUQueue.prototype.onSubmittedWorkDone;
    let unfinished = 0, most = 0, held;
    GPUQueue.prototype.onSubmittedWorkDone = function () {
      most = Math.max(most, ++unfinished);
      const done = held === undefined ? ownDone.call(this) : held;
      done.then(() => unfinished--);
      return done;
    };
    // Until 30 steps were made, or 600 frames went by.
    const count = async (each) => {
      await nextFrame();
      draws = steps = most = 0;
      let frames = 0;
      for (; steps < 30 && frames < 600; frames++) { each?.(frames); await nextFrame(); }
      return { frames, draws, steps, most };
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
      // The last change may come while the GPU is behind; it is drawn all the same.
      draws = 0;
      v.stopSimulation();
      v.setZoom(saved * 2, { duration: 0 });
      let after = 0;
      for (; draws === 0 && after < 60; after++) await nextFrame();
      // A GPU that never says it is done: two frames are drawn and no more, but
      // resizing empties the canvas, so then one is drawn in the very next frame.
      await v.whenIdle();
      let release;
      held = new Promise((resolve) => (release = resolve));
      draws = 0;
      for (let i = 0; i < 10; i++) { v.setZoom(saved * (1 + i / 100), { duration: 0 }); await nextFrame(); }
      const stuck = draws;
      const canvas = document.querySelector("canvas"), width = canvas.style.width;
      const resizedAt = new Promise((resolve) => {
        let first = true; // the observer reports the size it starts with
        const observer = new ResizeObserver(() => {
          if (!first) { observer.disconnect(); resolve(document.timeline.currentTime); }
          first = false;
        });
        observer.observe(canvas);
      });
      await nextFrame();
      await nextFrame();
      drawnAt.clear();
      canvas.style.width = "700px";
      const times = [];
      for (let i = 0; i < 5; i++) times.push(await nextFrame());
      const filled = drawnAt.has(times[times.indexOf(await resizedAt) + 1]);
      canvas.style.width = width;
      held = undefined;
      release();
      for (let i = 0; i < 30; i++) await nextFrame();
      draws = 0;
      for (let i = 0; i < 30; i++) await nextFrame();
      return { running, zooming, last: after, stuck, filled, still: draws };
    } finally {
      GPUCanvasContext.prototype.getCurrentTexture = own;
      GPUQueue.prototype.onSubmittedWorkDone = ownDone;
      off();
      v.stopSimulation();
      v.setSimulationEnabled(false);
    }
  })()`);
  await sleep(100);
  const { running, zooming, last, stuck, filled, still } = out;
  check("while the layout runs, every frame drawn shows a new step", running.steps >= 30 && running.draws <= running.steps + 2, JSON.stringify(running));
  check("a moving camera is drawn between the layout steps too", zooming.steps >= 30 && zooming.draws > zooming.steps * 1.2, JSON.stringify(zooming));
  check("at most two frames and a layout step wait on the GPU", zooming.most > 1 && zooming.most <= 3, JSON.stringify(zooming));
  check("the last camera change is drawn, also when the GPU was behind", last < 60, `after ${last} frames`);
  check("a GPU that is behind gets two frames and no more, except to fill a resized canvas", stuck === 2 && filled, JSON.stringify({ stuck, filled }));
  check("a still graph is not drawn", still === 0, String(still));
  await detailChecks(page, check, sleep);
}

/** Long links are left out while the camera moves on a slow machine, and come back when it rests. */
async function detailChecks(page, check, sleep) {
  const out = await page.evaluate(`(async () => {
    const v = window.__view, n = 20000;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const ownRaf = window.requestAnimationFrame, ownWrite = GPUQueue.prototype.writeBuffer;
    const ownCopy = GPUCommandEncoder.prototype.copyBufferToBuffer, own = GPUCanvasContext.prototype.getCurrentTexture;
    // The camera uniform is the only write of 32 bytes; its last number is where the fade ends.
    let fadeEnd = 0, draws = 0, copies = 0;
    GPUQueue.prototype.writeBuffer = function (buffer, at, data, from, size) {
      if ((size ?? data.byteLength) === 32) {
        const start = (data.byteOffset ?? 0) + (from ?? 0);
        fadeEnd = new Float32Array((data.buffer ?? data).slice(start, start + 32))[7];
      }
      return ownWrite.apply(this, arguments);
    };
    GPUCanvasContext.prototype.getCurrentTexture = function () { draws++; return own.call(this); };
    GPUCommandEncoder.prototype.copyBufferToBuffer = function () { copies++; return ownCopy.apply(this, arguments); };
    try {
      const edges = Uint32Array.from({ length: n * 6 }, (_, i) => (i % 2 === 0 ? (i >> 1) % n : ((i >> 1) * 7919) % n));
      const positions = Float32Array.from({ length: n * 2 }, (_, i) => ((i * 7919) % 2003) - 1000);
      v.setSimulationEnabled(false);
      v.setData({ nodeCount: n, edges, positions });
      await v.whenIdle();
      await wait(300);
      const zoom = v.getZoom(), full = fadeEnd;
      // A clock that runs four times too fast makes every frame look slow.
      const start = document.timeline.currentTime;
      window.requestAnimationFrame = (f) => ownRaf.call(window, (t) => f(start + (t - start) * 4));
      await wait(50);
      copies = 0;
      for (let i = 0; i < 40; i++) {
        v.setZoom(zoom * (1 + (i % 10) / 100), { duration: 0 });
        await new Promise((r) => ownRaf.call(window, r));
      }
      const moving = fadeEnd, copied = copies;
      await wait(600);
      const rest = fadeEnd;
      draws = 0;
      await wait(400);
      return { full, moving, rest, still: draws, copied };
    } finally {
      window.requestAnimationFrame = ownRaf;
      GPUQueue.prototype.writeBuffer = ownWrite;
      GPUCommandEncoder.prototype.copyBufferToBuffer = ownCopy;
      GPUCanvasContext.prototype.getCurrentTexture = own;
    }
  })()`);
  await sleep(100);
  check("long links are left out while the camera moves on a slow machine", out.full > 0 && out.moving < out.full / 2, JSON.stringify(out));
  check("they are drawn again when it rests, once", out.rest === out.full && out.still === 0, JSON.stringify(out));
  check("a moving camera does not read the positions back again and again", out.copied <= 1, JSON.stringify(out));
}
