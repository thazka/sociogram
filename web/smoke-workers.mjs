// Browser checks for the workers that read files (large ones, for JSON), on a site
// of their own with a strict security policy and the files split as a bundler does.

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";
import * as esbuild from "esbuild";
import { parquetWriteBuffer } from "hyparquet-writer";
import writeXlsxFile from "write-excel-file/node";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/sociogram");
const NODES = 20_000;
/** Column formats are read so fast that fewer would hardly hold the page. */
const MANY = 100_000;
const LOADERS = ["excel", "json", "parquet", "arrow"];

async function site() {
  const options = { absWorkingDir: pkg, outdir: "/", bundle: true, format: "esm", platform: "browser", write: false, logLevel: "error" };
  const [built, own] = await Promise.all([
    esbuild.build({ ...options, entryPoints: Object.fromEntries(LOADERS.flatMap((name) => [name, `${name}-worker`]).map((name) => [name, `./dist/loaders/${name}.js`])), splitting: true, metafile: true }),
    // As the README says to do for files packed with zstd and the like.
    esbuild.build({ ...options, stdin: { resolveDir: pkg, sourcefile: "own-worker.js", contents: `import { useCompressors } from "./dist/loaders/parquet-worker.js"; import { compressors } from "hyparquet-compressors"; useCompressors(compressors);` } }),
  ]);
  const files = new Map(built.outputFiles.map((f) => [`/${path.basename(f.path)}`, f.text]));
  files.set("/own-worker.js", own.outputFiles[0].text);
  return { files, outputs: new Map(Object.entries(built.metafile.outputs).map(([file, output]) => [path.basename(file), output])) };
}

/** The packages that come along when the page imports this file, before it loads anything. */
function packagesOf(file, outputs, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const { inputs, imports } = outputs.get(file);
  return [...Object.keys(inputs).filter((f) => f.includes("node_modules")), ...imports.filter((i) => i.kind === "import-statement").flatMap((i) => packagesOf(path.basename(i.path), outputs, seen))];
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

/** Nodes and links as lists of columns: name, values, and whether they are texts. */
function columns() {
  const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  return {
    nodes: [["id", range(MANY, (i) => `akun${i}`), true], ["label", range(MANY, (i) => `Akun & <${i}>`), true], ["skor", range(MANY, (i) => BigInt(i % 5000)), false]],
    links: [["source", range(MANY * 3, (i) => `akun${i % MANY}`), true], ["target", range(MANY * 3, (i) => `akun${(i * 7 + 1) % MANY}`), true], ["bobot", range(MANY * 3, (i) => BigInt(i % 9)), false]],
  };
}

function parquet(table, codec) {
  const compressors = { ZSTD: (bytes) => new Uint8Array(zstdCompressSync(bytes)) };
  return Buffer.from(parquetWriteBuffer({ codec, compressors, columnData: table.map(([name, data, text]) => ({ name, data, type: text ? "STRING" : "INT64" })) }));
}

async function arrow() {
  // The package's own copy: this folder has none.
  const { tableFromArrays, tableToIPC, utf8, int64 } = await import("../packages/sociogram/node_modules/@uwdata/flechette/dist/flechette.mjs");
  return (table) => Buffer.from(tableToIPC(tableFromArrays(Object.fromEntries(table), { types: Object.fromEntries(table.map(([name, , text]) => [name, text ? utf8() : int64()])) }), { format: "file" }));
}

export async function workerChecks(page, check) {
  const [{ files, outputs }, book, toArrow] = await Promise.all([site(), workbook(), arrow()]);
  const carried = LOADERS.flatMap((name) => packagesOf(`${name}.js`, outputs));
  const workers = LOADERS.filter((name) => name !== "json").map((name) => packagesOf(`${name}-worker.js`, outputs).length);
  check("a page that loads files does not carry their readers itself; the workers do", carried.length === 0 && workers.every((n) => n > 0), JSON.stringify([carried, workers]));
  const { nodes, links } = columns();
  const both = "{ nodes: file, links: more, ...options }";
  await checksFor("excel", [book], NODES, "loadExcelGraph({ nodes: { file, sheet: 'akun' }, links: { file, sheet: 'relasi' }, ...options })", files, page, check);
  await checksFor("json", [json()], NODES, "loadJsonGraph(file, options)", files, page, check);
  await checksFor("parquet", [parquet(nodes), parquet(links)], MANY, `loadParquetGraph(${both})`, files, page, check);
  await checksFor("arrow", [toArrow(nodes), toArrow(links)], MANY, `loadArrowGraph(${both})`, files, page, check);
  await ownWorkerCheck([parquet(nodes, "ZSTD"), parquet(links, "ZSTD")], files, page, check);
}

/** Files packed with zstd, unpacked in a worker of the app's own. The unpacker is WebAssembly, as the engine is. */
async function ownWorkerCheck(contents, files, page, check) {
  const server = await serveSite(files, contents, undefined, "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'");
  const strict = await serveSite(files, contents);
  const tab = await page.browser().newPage();
  const workers = [];
  tab.on("workercreated", (w) => workers.push(w.url()));
  try {
    await tab.goto(server.base);
    const result = await tab.evaluate(`(async () => {
      const { loadParquetGraph } = await import("/parquet.js");
      const [nodes, links] = ["/file", "/more"];
      const g = await loadParquetGraph({ nodes, links, worker: () => new Worker("/own-worker.js", { type: "module" }) });
      const without = await loadParquetGraph({ nodes, links }).catch((e) => e.message);
      return [g.ids.length, g.data.edges.length / 2, without];
    })()`);
    check("files packed with zstd are read in a worker of the app's own, and the package's own says what is missing",
      result[0] === MANY && result[1] === MANY * 3 && /ZSTD; pass `compressors`.*useCompressors/.test(result[2]) && workers.length === 2 && workers[0].endsWith("/own-worker.js"), JSON.stringify([result, workers]));

    const warnings = [];
    tab.on("console", (m) => m.type() === "warn" && warnings.push(m.text()));
    await tab.goto(strict.base);
    const refused = await tab.evaluate(`(async () => {
      const { loadParquetGraph } = await import("/parquet.js");
      return loadParquetGraph({ links: "/more", worker: () => new Worker("/own-worker.js", { type: "module" }) }).then(() => "loaded", (e) => e.message);
    })()`);
    check("where a worker's script fails, the page takes over and says why",
      /^links is packed with ZSTD/.test(refused) && warnings.length === 1 && /could not be started .*WebAssembly/.test(warnings[0]), JSON.stringify([refused, warnings]));
  } finally {
    await tab.close();
    server.close();
    strict.close();
  }
}

/** The files under a strict security policy; `missing()` names one to leave out. */
async function serveSite(files, contents, missing = () => undefined, rules = "default-src 'self'") {
  const policy = { "content-security-policy": rules };
  const server = http.createServer((req, res) => {
    if (req.url === "/") return res.writeHead(200, { ...policy, "content-type": "text/html" }).end("<!doctype html>");
    if (req.url === "/file") return res.writeHead(200).end(contents[0]);
    if (req.url === "/more") return res.writeHead(200).end(contents[1] ?? "");
    const file = req.url === missing() ? undefined : files.get(req.url);
    if (file === undefined) return res.writeHead(404).end();
    res.writeHead(200, { ...policy, "content-type": "text/javascript" }).end(file);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${server.address().port}/`, close: () => (server.closeAllConnections(), server.close()) };
}

/** `call`: how the loader is called with `file`, `more` (the second file) and `options`. */
async function checksFor(name, contents, count, call, files, page, check) {
  const script = `/${name}-worker.js`;

  let gone = false;
  const server = await serveSite(files, contents, () => (gone ? script : undefined));
  const tab = await page.browser().newPage();
  const workers = [], warnings = [];
  tab.on("workercreated", (w) => workers.push(w.url()));
  tab.on("console", (m) => m.type() === "warn" && warnings.push(m.text()));
  const visit = async () => {
    await tab.goto(server.base);
    workers.length = warnings.length = 0;
    await tab.evaluate(`(async () => {
      const { loadExcelGraph, loadJsonGraph, loadParquetGraph, loadArrowGraph } = await import("/${name}.js");
      const [file, more] = await Promise.all(["/file", "/more"].map(async (at) => (await fetch(at)).blob()));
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
        // The best of three: a pause of the computer, or of the browser to free memory, is not the loader's.
        let inWorker, inPage, held = Infinity, heldByPage = Infinity;
        for (let round = 0; round < 3; round++) {
          let ms;
          [inWorker, ms] = await window.__hold(() => window.__load());
          held = Math.min(held, ms);
          [inPage, ms] = await window.__hold(() => window.__load({ worker: false }));
          heldByPage = Math.min(heldByPage, ms);
        }
        const text = window.__text(inWorker);
        return { same: text === window.__text(inPage), size: text.length, nodes: inWorker.ids.length, links: inWorker.data.edges.length / 2, held, heldByPage };
      }),
      new Promise((r) => setTimeout(() => r("no answer in 30 s"), 30_000)),
    ]);
    check(`a large ${name} file is read in the worker under a strict security policy, and gives the same graph as in the page`,
      both.same && both.nodes === count && both.links === count * 3 && workers.length === 3 && workers.every((url) => url.endsWith(script)) && warnings.length === 0,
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
    check(`giving up ends the ${name} worker at once`, given[0] === "enough" && given[1] < 50 && workers.length === 4 && tab.workers().length === 0, JSON.stringify([given, workers.length, tab.workers().length]));

    gone = true;
    await visit();
    const fallback = await tab.evaluate(async () => [(await window.__load()).ids.length, (await window.__load()).ids.length]);
    check(`without the worker's script the page reads the ${name} file, and says so once`,
      fallback.every((n) => n === count) && warnings.length === 1 && /could not be started/.test(warnings[0]), JSON.stringify([fallback, warnings]));
  } finally {
    await tab.close();
    server.close();
  }
}
