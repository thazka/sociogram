// How long the loaders take in a browser, and how long they hold the page:
// node loaders-bench.mjs   (build the package first)

import { spawn } from "node:child_process";
import path from "node:path";
import * as esbuild from "esbuild";
import { parquetWriteBuffer } from "hyparquet-writer";
import puppeteer from "puppeteer-core";
import writeXlsxFile from "write-excel-file/node";
import { chromePath } from "./chrome.mjs";

const pkg = path.resolve(import.meta.dirname, "../packages/sociogram");
const NODES = Number(process.env.NODES ?? 100_000);
const LINKS = NODES * 3;
const PORT = 8791;

const code = await esbuild.build({
  stdin: {
    contents: `import { loadGraph } from "./dist/loaders/index.js"; import { loadExcelGraph } from "./dist/loaders/excel.js"; import { loadJsonGraph } from "./dist/loaders/json.js"; import { loadParquetGraph } from "./dist/loaders/parquet.js"; import { loadArrowGraph } from "./dist/loaders/arrow.js"; import { tableFromArrays, tableToIPC, utf8, int64 } from "@uwdata/flechette"; window.__loaders = { loadGraph, loadExcelGraph, loadJsonGraph, loadParquetGraph, loadArrowGraph }; window.__arrow = { tableFromArrays, tableToIPC, utf8, int64 };`,
    resolveDir: pkg,
  },
  bundle: true, format: "iife", platform: "browser", write: false, logLevel: "error",
});
const workers = await Promise.all(["excel", "json", "parquet", "arrow"].map(async (name) => (await esbuild.build({ entryPoints: [path.join(pkg, `dist/loaders/${name}-worker.js`)], bundle: true, format: "iife", platform: "browser", write: false, logLevel: "error" })).outputFiles[0].text));

const nodeRows = [["id", "label", "followers"]];
for (let i = 0; i < NODES; i++) nodeRows.push([`user${i}`, `User number ${i}`, i % 5000]);
const linkRows = [["source", "target", "weight"]];
for (let i = 0; i < LINKS; i++) linkRows.push([`user${i % NODES}`, `user${(i * 7 + 1) % NODES}`, (i % 9) + 1]);
const csv = (rows) => rows.map((r) => r.join(",")).join("\n");
const objects = ([head, ...rows]) => rows.map((r) => Object.fromEntries(head.map((name, i) => [name, r[i]])));
const json = JSON.stringify({ nodes: objects(nodeRows), links: objects(linkRows) });
const longIds = json.replace(/"user(\d+)"/g, (_, n) => String(1234567890000000000n + BigInt(n)));
const parquet = ([head, ...rows]) =>
  Buffer.from(parquetWriteBuffer({ columnData: head.map((name, i) => ({ name, data: rows.map((r) => (typeof r[i] === "number" ? BigInt(r[i]) : r[i])), type: typeof rows[0][i] === "number" ? "INT64" : "STRING" })) }));
const parquets = [parquet(nodeRows), parquet(linkRows)];
const cells = (rows) => rows.map((r) => r.map((value) => ({ value, type: typeof value === "number" ? Number : String })));
const xlsx = await writeXlsxFile([{ sheet: "nodes", data: cells(nodeRows) }, { sheet: "links", data: cells(linkRows) }]).toBuffer();

const server = spawn(process.execPath, [path.join(import.meta.dirname, "serve.mjs"), String(PORT)], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((r) => server.stdout.once("data", r));
const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, protocolTimeout: 600_000 });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/web/blank.html`);
  await page.addScriptTag({ content: code.outputFiles[0].text });
  await page.evaluate(`window.__workers = ${JSON.stringify(workers)}.map((code) => URL.createObjectURL(new Blob([code])))`);
  await page.evaluate(`(async () => {
    window.__files = {
      csv: { nodes: new Blob([${JSON.stringify(csv(nodeRows))}]), links: new Blob([${JSON.stringify(csv(linkRows))}]) },
      json: new Blob([${JSON.stringify(json)}]),
      longIds: new Blob([${JSON.stringify(longIds)}]),
      xlsx: new Blob([Uint8Array.from(atob("${xlsx.toString("base64")}"), (c) => c.charCodeAt(0))]),
      parquet: ${JSON.stringify(parquets.map((b) => b.toString("base64")))}.map((b) => new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))])),
    };
    {
      const { nodes, links } = JSON.parse(await window.__files.json.text());
      const { tableFromArrays, tableToIPC, utf8, int64 } = window.__arrow;
      window.__files.arrow = [nodes, links].map((rows) => {
        const names = Object.keys(rows[0]), isText = (name) => typeof rows[0][name] === "string";
        const columns = Object.fromEntries(names.map((name) => [name, rows.map((r) => (isText(name) ? r[name] : BigInt(r[name])))]));
        return new Blob([tableToIPC(tableFromArrays(columns, { types: Object.fromEntries(names.map((name) => [name, isText(name) ? utf8() : int64()])) }), { format: "file" })]);
      });
    }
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
  })()`);
  const size = await page.evaluate(`({ csvMB: (window.__files.csv.nodes.size + window.__files.csv.links.size) / 1e6, jsonMB: window.__files.json.size / 1e6, xlsxMB: window.__files.xlsx.size / 1e6 })`);
  console.log(`${NODES} nodes, ${LINKS} links; CSV ${size.csvMB.toFixed(1)} MB, JSON ${size.jsonMB.toFixed(1)} MB, xlsx ${size.xlsxMB.toFixed(1)} MB`);
  for (let run = 1; run <= 2; run++) {
    console.log("CSV  ", await page.evaluate(`window.__measure(() => window.__loaders.loadGraph(window.__files.csv))`));
    for (const [name, load, script] of [["Parquet", "loadParquetGraph", 2], ["Arrow", "loadArrowGraph", 3]]) {
      for (const [where, worker] of [["", `() => new Worker(window.__workers[${script}])`], [", worker: false", "false"]]) {
        console.log(`${name}${where}`, await page.evaluate(`(async () => { const [nodes, links] = window.__files.${name.toLowerCase()}; return { MB: +((nodes.size + links.size) / 1e6).toFixed(1), ...(await window.__measure(() => window.__loaders.${load}({ nodes, links, worker: ${worker} }))) }; })()`));
      }
    }
    for (const [name, worker] of [["", "() => new Worker(window.__workers[1])"], [", worker: false", "false"]]) {
      console.log(`JSON${name}`, await page.evaluate(`window.__measure(() => window.__loaders.loadJsonGraph(window.__files.json, { worker: ${worker} }))`));
      console.log(`JSON, IDs of 19 digits${name}`, await page.evaluate(`window.__measure(() => window.__loaders.loadJsonGraph(window.__files.longIds, { worker: ${worker} }))`));
    }
    console.log("JSON, objects", await page.evaluate(`(async () => { const parsed = JSON.parse(await window.__files.json.text()); return window.__measure(() => window.__loaders.loadJsonGraph(parsed)); })()`));
    if (process.argv.includes("--no-excel")) continue;
    for (const [name, worker] of [["Excel", "() => new Worker(window.__workers[0])"], ["Excel, worker: false", "false"]]) {
      console.log(name, await page.evaluate(`window.__measure(() => window.__loaders.loadExcelGraph({ nodes: { file: window.__files.xlsx, sheet: "nodes" }, links: { file: window.__files.xlsx, sheet: "links" }, worker: ${worker} }))`));
    }
  }
} finally {
  await browser.close();
  server.kill();
}
