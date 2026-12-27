// Browser checks on screens scaled by 125% and 150%, as Windows does, and with
// the browser's own zoom: the picture stays sharp and as large as it was.
// These are real pixel ratios, not emulated ones, which hide how the browser
// snaps a canvas to whole pixels. Run by smoke2.mjs, which owns the server.
import { PNG } from "pngjs";
import { inFirefox, launchBrowser } from "./chrome.mjs";

export async function scaleChecks(base, checkAll, sleep) {
  const run = async ([scale, webgpu]) => {
    const check = (name, ...rest) => checkAll(`at ${scale * 100}%${webgpu ? "" : " without WebGPU"}: ${name}`, ...rest);
    const browser = await launchBrowser({ webgpu, scale });
    try {
      await checkScreen(browser, base, check, sleep, scale);
    } finally {
      await browser.close();
    }
  };
  const screens = [[1.25, true], [1.5, true], [1.25, false]];
  // Side by side, but a window of Firefox stands still behind another one.
  if (!inFirefox) await Promise.all(screens.map(run));
  else for (const screen of screens) await run(screen);
}

async function checkScreen(browser, base, check, sleep, scale) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto(base + "/");
  await page.waitForFunction("window.__ready || window.__error", { timeout: 60000 });
  // A part of the window that gets one pixel more than its size says, because
  // both edges are rounded: from 40.3 to 40.3 + n + 0.4 is n + 1 pixels.
  await page.evaluate(() => {
    const canvas = document.getElementById("c");
    document.body.style.cssText = "height:100vh;overflow:hidden";
    const all = Math.round(innerHeight * devicePixelRatio);
    const share = (pixels) => `${(100 * pixels) / all}%`;
    canvas.style.cssText = `position:absolute;left:33.3%;width:33.3%;top:${share(40.3)};height:${share(Math.round(all * 0.6) + 0.4)}`;
    const v = window.__view;
    v.setData({ nodeCount: 12, edges: new Uint32Array([0, 5, 5, 11, 2, 9]), positions: new Float32Array(24).map((_, i) => (i % 2 ? Math.floor(i / 8) * 41.7 : ((i / 2) % 4) * 37.3)) });
    v.stopSimulation();
  });
  // A busy browser takes a while to tell the new size.
  await page.waitForFunction(() => {
    const canvas = document.getElementById("c");
    return Math.abs(canvas.width - canvas.getBoundingClientRect().width * devicePixelRatio) < 2;
  });
  await sleep(200);
  await page.evaluate("window.__view.fitView({ duration: 0 }); window.__events.length = 0");
  await sleep(300);

  const state = () => page.evaluate(() => {
    const v = window.__view, canvas = document.getElementById("c"), r = canvas.getBoundingClientRect();
    const [a, b] = [v.nodeScreenPosition(0), v.nodeScreenPosition(3)];
    return { ratio: devicePixelRatio, left: r.left, top: r.top, size: [canvas.width, canvas.height], wide: b.x - a.x, zoom: v.getZoom() };
  });
  // What is on the screen is what the engine drew, pixel by pixel.
  const isSharp = async () => {
    const { ratio, left, top, size } = await state();
    const drawn = PNG.sync.read(Buffer.from(await page.evaluate(async () => {
      const bytes = new Uint8Array(await (await window.__view.screenshot()).arrayBuffer());
      return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
    }), "base64"));
    const seen = PNG.sync.read(Buffer.from(await page.screenshot()));
    const [x0, y0] = [Math.round(left * ratio), Math.round(top * ratio)];
    let lit = 0, other = 0;
    for (let y = 0; y < drawn.height; y++) for (let x = 0; x < drawn.width; x++) {
      const i = (y * drawn.width + x) * 4, j = ((y + y0) * seen.width + x + x0) * 4;
      if (drawn.data[i] + drawn.data[i + 1] + drawn.data[i + 2] > 120) lit++;
      if ([0, 1, 2].some((c) => Math.abs(drawn.data[i + c] - seen.data[j + c]) > 6)) other++;
    }
    return [lit > 200 && other === 0, `${size.join("x")}, lit ${lit}, different ${other}`];
  };

  const first = await state();
  check("the screen is really scaled", Math.abs(first.ratio - scale) < 0.01, String(first.ratio));
  check("the picture is sharp", ...(await isSharp()));
  const places = await page.evaluate("[0, 3, 6, 11].map((i) => window.__view.nodeScreenPosition(i))");
  for (const { x, y } of places) {
    await page.mouse.click(x, y);
    await sleep(350); // two quick clicks are a double click
  }
  const clicked = await page.evaluate(`window.__events.filter(([k]) => k === "click").map(([, i]) => i)`);
  check("clicks land on the nodes", clicked.join() === "0,3,6,11", clicked.join());
  if (inFirefox) return; // it has no way to change its zoom from here

  await page.evaluate("window.__view.clearSelection()");
  const settings = await browser.newPage();
  await settings.goto("chrome://settings/appearance");
  for (const percent of [110, 150, 100]) {
    const zoom = percent / 100;
    await settings.bringToFront();
    await settings.evaluate((z) => new Promise((done) => chrome.settingsPrivate.setDefaultZoom(z, done)), zoom);
    await page.bringToFront();
    await page.waitForFunction((ratio) => Math.abs(devicePixelRatio - ratio) < 0.01, {}, scale * zoom);
    await sleep(400);
    const now = await state();
    const [sharp, detail] = await isSharp();
    const asLarge = Math.abs(now.wide / first.wide - 1) < 0.01 && Math.abs(now.zoom / first.zoom - 1) < 0.01;
    check(`browser zoom ${percent}% leaves the graph sharp and as large as the page`, sharp && asLarge, `${detail}, ${first.wide.toFixed(1)} -> ${now.wide.toFixed(1)} CSS px`);
  }
}
