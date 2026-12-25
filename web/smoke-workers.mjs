// Browser checks for the workers that read Excel and large JSON files, on a site
// of their own with a strict security policy and the files split as a bundler does.

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import writeXlsxFile from "write-excel-file/node";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/sociogram");
const NODES = 20_000;

async function site() {
  const built = await esbuild.build({
    entryPoints: Object.fromEntries(["excel", "excel-worker", "json", "json-worker"].map((name) => [name, `./dist/loaders/${name}.js`])),
    absWorkingDir: pkg, outdir: "/", bundle: true, splitting: true, format: "esm", platform: "browser", write: false, logLevel: "error",
  });
  return new Map(built.outputFiles.map((f) => [`/${path.basename(f.path)}`, f.text]));
}

/** Large enough that the reader's other variants would unpack it in workers of their own. */
async function workbook() {
  const text = (value) => ({ value, type: String });
  const number = (value) => ({ value, type: Number });
  const nodes = [["id", "label", "gabung", "skor"].map(text)];
  const links = [["source", "target", "bobot"].map(text)];
  for (let i = 0; i < NODES; i++) {
    nodes.push([text(`akun${i}`), text(`Akun & <${i}>`), { value: new Date(Date.UTC(2026, 0, 1 + (i % 300))), type: Date, format: "yyyy-mm-dd" }, i % 7 ? number(i / 4) : null]);
    for (let k = 1; k <= 3; k++) links.push([text(`akun${i}`), text(`akun${(i * 7 + k) % NODES}`), number(k)]);
  }
  return writeXlsxFile([{ sheet: "akun", data: nodes }, { sheet: "relasi", data: links }]).toBuffer();
}

/** 7 MB, with IDs that JSON.parse would round. */
function json() {
  const id = (i) => String(1234567890000000000n + BigInt(i));
  const nodes = [], links = [];
  for (let i = 0; i < NODES; i++) {
    nodes.push(`{"id":${id(i)},"label":"Akun <${i}>","profil":{"kota":"${i % 2 ? "Bogor" : "Depok"}"},"skor":${i / 4}}`);
    for (let k = 1; k <= 3; k++) links.push(`{"source":${id(i)},"target":${id((i * 7 + k) % NODES)},"bobot":${k}}`);
  }
  return `{"nodes":[${nodes}],"links":[${links}]}`;
}

export async function workerChecks(page, check) {
  const [files, book] = await Promise.all([site(), workbook()]);
  const reader = files.get("/excel.js") ?? "";
  check("a page that loads Excel files does not carry the reader itself", reader.length > 0 && !/inflate|xl\/workbook/i.test(reader), `${reader.length} characters`);
  await checksFor("excel", book, "loadExcelGraph({ nodes: { file, sheet: 'akun' }, links: { file, sheet: 'relasi' }, ...options })", files, page, check);
  await checksFor("json", json(), "loadJsonGraph(file, options)", files, page, check);
}

/** `call`: how the loader is called with `file` and `options`. */
async function checksFor(name, content, call, files, page, check) {
  const script = `/${name}-worker.js`;

  let gone = false;
  const server = http.createServer((req, res) => {
    const policy = { "content-security-policy": "default-src 'self'" };
    if (req.url === "/") return res.writeHead(200, { ...policy, "content-type": "text/html" }).end("<!doctype html>");
    if (req.url === "/file") return res.writeHead(200).end(content);
    const file = gone && req.url === script ? undefined : files.get(req.url);
    if (file === undefined) return res.writeHead(404).end();
    res.writeHead(200, { ...policy, "content-type": "text/javascript" }).end(file);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const tab = await page.browser().newPage();
  const workers = [], warnings = [];
  tab.on("workercreated", (w) => workers.push(w.url()));
  tab.on("console", (m) => m.type() === "warn" && warnings.push(m.text()));
  const visit = async () => {
    await tab.goto(`http://127.0.0.1:${server.address().port}/`);
    workers.length = warnings.length = 0;
    await tab.evaluate(`(async () => {
      const { loadExcelGraph, loadJsonGraph } = await import("/${name}.js");
      const file = await (await fetch("/file")).blob();
      window.__load = (options) => ${call};
    })()`);
    await tab.evaluate(() => {
      const plain = (values) => (ArrayBuffer.isView(values) ? [values.constructor.name, [...values].map(String)] : values);
      const columns = (all) => Object.entries(all).map(([name, values]) => [name, plain(values)]);
      window.__text = (g) => JSON.stringify([g.ids, g.data.nodeCount, plain(g.data.edges), g.data.labels, columns(g.data.nodeData), columns(g.linkData), g.report]);
      /** The longest time in which the page could do nothing else. */
      window.__hold = async (work) => {
        const beat = new MessageChannel();
        let last = performance.now(), longest = 0, done = false;
        beat.port1.onmessage = () => {
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
          if (!done) beat.port2.postMessage(0);
        };
        beat.port2.postMessage(0);
        const result = await work();
        await new Promise((r) => setTimeout(r, 20));
        done = true;
        return [result, Math.round(longest)];
      };
    });
  };
  try {
    await visit();
    const both = await Promise.race([
      tab.evaluate(async () => {
        const [inWorker, held] = await window.__hold(() => window.__load());
        const [inPage, heldByPage] = await window.__hold(() => window.__load({ worker: false }));
        const text = window.__text(inWorker);
        return { same: text === window.__text(inPage), size: text.length, nodes: inWorker.ids.length, links: inWorker.data.edges.length / 2, held, heldByPage };
      }),
      new Promise((r) => setTimeout(() => r("no answer in 30 s"), 30_000)),
    ]);
    check(`a large ${name} file is read in the worker under a strict security policy, and gives the same graph as in the page`,
      both.same && both.nodes === NODES && both.links === NODES * 3 && workers.length === 1 && workers[0].endsWith(script) && warnings.length === 0,
      JSON.stringify([both, workers, warnings]));
    check(`the page stays free while the worker reads ${name}`, both.held < 100 && both.held * 3 < both.heldByPage, `held for ${both.held} ms, without the worker ${both.heldByPage} ms`);

    const given = await tab.evaluate(async () => {
      const stop = new AbortController();
      const start = Worker.prototype.postMessage;
      const atWork = new Promise((r) => (Worker.prototype.postMessage = function (...job) { start.apply(this, job); r(); }));
      const load = window.__load({ signal: stop.signal }).then(() => "loaded", (e) => e.message);
      await atWork;
      Worker.prototype.postMessage = start;
      const started = performance.now();
      stop.abort(new Error("enough"));
      return [await load, Math.round(performance.now() - started)];
    });
    for (let i = 0; i < 40 && tab.workers().length > 0; i++) await new Promise((r) => setTimeout(r, 50));
    check(`giving up ends the ${name} worker at once`, given[0] === "enough" && given[1] < 50 && workers.length === 2 && tab.workers().length === 0, JSON.stringify([given, workers.length, tab.workers().length]));

    gone = true;
    await visit();
    const fallback = await tab.evaluate(async () => [(await window.__load()).ids.length, (await window.__load()).ids.length]);
    check(`without the worker's script the page reads the ${name} file, and says so once`,
      fallback.every((n) => n === NODES) && warnings.length === 1 && /could not be started/.test(warnings[0]), JSON.stringify([fallback, warnings]));
  } finally {
    await tab.close();
    server.closeAllConnections();
    server.close();
  }
}
