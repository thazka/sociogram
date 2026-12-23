// How long the loaders take in a browser, and how long they hold the page:
// node loaders-bench.mjs   (build the package first)

import { spawn } from "node:child_process";
import path from "node:path";
import * as esbuild from "esbuild";
import puppeteer from "puppeteer-core";
import writeXlsxFile from "write-excel-file/node";
import { chromePath } from "./chrome.mjs";

const pkg = path.resolve(import.meta.dirname, "../packages/sociogram");
const NODES = Number(process.env.NODES ?? 100_000);
const LINKS = NODES * 3;
const PORT = 8791;

const code = await esbuild.build({
  stdin: {
    contents: `import { loadGraph } from "./dist/loaders/index.js"; import { loadExcelGraph } from "./dist/loaders/excel.js"; window.__loaders = { loadGraph, loadExcelGraph };`,
    resolveDir: pkg,
  },
  bundle: true, format: "iife", platform: "browser", write: false, logLevel: "error",
});

const nodeRows = [["id", "label", "followers"]];
for (let i = 0; i < NODES; i++) nodeRows.push([`user${i}`, `User number ${i}`, i % 5000]);
const linkRows = [["source", "target", "weight"]];
for (let i = 0; i < LINKS; i++) linkRows.push([`user${i % NODES}`, `user${(i * 7 + 1) % NODES}`, (i % 9) + 1]);
const csv = (rows) => rows.map((r) => r.join(",")).join("\n");
const cells = (rows) => rows.map((r) => r.map((value) => ({ value, type: typeof value === "number" ? Number : String })));
const xlsx = await writeXlsxFile([{ sheet: "nodes", data: cells(nodeRows) }, { sheet: "links", data: cells(linkRows) }]).toBuffer();

const server = spawn(process.execPath, [path.join(import.meta.dirname, "serve.mjs"), String(PORT)], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((r) => server.stdout.once("data", r));
const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, protocolTimeout: 600_000 });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/web/blank.html`);
  await page.addScriptTag({ content: code.outputFiles[0].text });
  await page.evaluate(`
    window.__files = {
      csv: { nodes: new Blob([${JSON.stringify(csv(nodeRows))}]), links: new Blob([${JSON.stringify(csv(linkRows))}]) },
      xlsx: new Blob([Uint8Array.from(atob("${xlsx.toString("base64")}"), (c) => c.charCodeAt(0))]),
    };
    window.__measure = async (load) => {
      let longest = 0, last = performance.now(), done = false;
      // The longest time the page could not run a task of its own.
      const beat = new MessageChannel();
      beat.port1.onmessage = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (!done) beat.port2.postMessage(0); };
      beat.port2.postMessage(0);
      await new Promise((r) => setTimeout(r, 50));
      longest = 0;
      const started = performance.now();
      const graph = await load();
      const total = performance.now() - started;
      await new Promise((r) => setTimeout(r, 20));
      done = true;
      return { ms: Math.round(total), longestBlockMs: Math.round(longest), nodes: graph.data.nodeCount, links: graph.data.edges.length / 2 };
    };
  `);
  const size = await page.evaluate(`({ csvMB: (window.__files.csv.nodes.size + window.__files.csv.links.size) / 1e6, xlsxMB: window.__files.xlsx.size / 1e6 })`);
  console.log(`${NODES} nodes, ${LINKS} links; CSV ${size.csvMB.toFixed(1)} MB, xlsx ${size.xlsxMB.toFixed(1)} MB`);
  for (let run = 1; run <= 2; run++) {
    console.log("CSV  ", await page.evaluate(`window.__measure(() => window.__loaders.loadGraph(window.__files.csv))`));
    console.log("Excel", await page.evaluate(`window.__measure(() => window.__loaders.loadExcelGraph({ nodes: { file: window.__files.xlsx, sheet: "nodes" }, links: { file: window.__files.xlsx, sheet: "links" } }))`));
  }
} finally {
  await browser.close();
  server.kill();
}
