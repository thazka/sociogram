// node cpu-probe.mjs: CPU time of each browser process while the simulation runs, is paused or is stopped.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { chromePath } from "./chrome.mjs";

const root = path.resolve(import.meta.dirname, "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".map": "application/json" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const file = path.join(root, url.pathname === "/" ? "web/cpu-probe.html" : url.pathname);
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await puppeteer.launch({ executablePath: chromePath(), headless: !process.env.HEADED, args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist"] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECONDS = 6;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction("window.__ready", { timeout: 60000 });
  const cdp = await browser.target().createCDPSession();
  const cpu = async () => {
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const out = {};
    for (const p of processInfo) out[p.type] = (out[p.type] ?? 0) + p.cpuTime;
    return out;
  };
  const measure = async (label) => {
    await sleep(500);
    const a = await cpu(); const t0 = Date.now();
    await sleep(SECONDS * 1000);
    const b = await cpu(); const s = (Date.now() - t0) / 1000;
    const row = {};
    for (const k of Object.keys(b)) row[k] = Math.round(((b[k] - (a[k] ?? 0)) / s) * 1000) / 10; // % of one core
    return [label, row];
  };
  const results = [];
  // What the browser itself costs: an empty animation-frame loop, no view.
  await page.evaluate(`(() => { const t = () => { window.__blank = requestAnimationFrame(t); }; t(); })()`);
  results.push(["blank rAF loop", ...(await measure("x")).slice(1)]);
  await page.evaluate(`cancelAnimationFrame(window.__blank)`);
  results.push(["blank, no loop", ...(await measure("x")).slice(1)]);
  for (const n of [2000, 100000]) {
    await page.evaluate(`window.__make(${n})`);
    await sleep(2500);
    await page.evaluate(`window.__view.startSimulation(1)`);
    results.push([`${n} running`, ...(await measure("x")).slice(1)]);
    await page.evaluate(`window.__view.pauseSimulation()`);
    results.push([`${n} paused`, ...(await measure("x")).slice(1)]);
    await page.evaluate(`window.__view.stopSimulation()`);
    results.push([`${n} stopped`, ...(await measure("x")).slice(1)]);
  }
  console.log("CPU in % of one core (renderer = page JS and wasm, gpu = GPU process driver work, browser = compositor/UI)");
  for (const [label, row] of results) console.log(label.padEnd(16), JSON.stringify(row));
} finally { await browser.close(); server.close(); }
