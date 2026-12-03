// node nodes-probe.mjs: frame pacing with 100,000 nodes in different shapes and with images.
// PROBE_ROOT=<other checkout> measures that checkout's build instead (baseline).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { chromePath } from "./chrome.mjs";

const root = process.env.PROBE_ROOT ? path.resolve(process.env.PROBE_ROOT) : path.resolve(import.meta.dirname, "..");
const page_ = path.join(import.meta.dirname, "nodes-probe.html");
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".map": "application/json" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const file = url.pathname === "/" ? page_ : path.join(root, url.pathname);
  if ((file !== page_ && !file.startsWith(root)) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await puppeteer.launch({
  executablePath: chromePath(),
  headless: !process.env.HEADED,
  args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
  page.on("pageerror", (err) => console.log("[pageerror]", err.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/${process.env.PROBE_ONLY ? "?only=" + process.env.PROBE_ONLY : ""}`);
  await page.waitForFunction("window.__ready || window.__error", { timeout: 300000 });
  const err = await page.evaluate("window.__error ?? null");
  if (err) { console.log("ERROR:", err); process.exitCode = 1; }
  console.log(JSON.stringify(await page.evaluate("window.__log")));
} finally {
  await browser.close();
  server.close();
}
