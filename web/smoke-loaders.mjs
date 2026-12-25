// Browser checks for `sociogram/loaders`: real CSV and .xlsx files, read in the
// page by the built package, bundled the way an app's bundler would.

import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { zipSync, strToU8 } from "fflate";
import writeXlsxFile from "write-excel-file/node";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = path.join(root, "packages/sociogram");

async function bundle(contents, extra = {}) {
  return esbuild.build({
    stdin: { contents, resolveDir: pkg, loader: "js" },
    bundle: true, format: "iife", platform: "browser", write: false, logLevel: "error", metafile: true, ...extra,
  });
}

/** A workbook made by another library than the one that reads it, as base64. */
async function workbook() {
  const text = (value) => ({ value, type: String });
  const number = (value) => ({ value, type: Number });
  const file = await writeXlsxFile([
    {
      sheet: "akun",
      data: [
        [text("id"), text("nama"), text("pengikut"), text("nik"), text("gabung")],
        [text("00123"), text("Ann & <Co>"), number(1500), text("3174012345678901"), { value: new Date(Date.UTC(2026, 0, 2)), type: Date, format: "yyyy-mm-dd" }],
        [number(7), text("Budi"), number(2.5), text("3174012345678902"), null],
      ],
    },
    { sheet: "relasi", data: [[text("source"), text("target"), text("bobot")], [text("00123"), number(7), number(3)], [number(7), text("ghost"), number(1)]] },
  ]).toBuffer();
  return file.toString("base64");
}

/**
 * A small file whose one sheet unpacks to `megabytes` of blanks. With
 * `declared`, its directory lies about that size.
 */
function bomb(megabytes, declared) {
  const blank = new Uint8Array(megabytes * 1024 * 1024).fill(32);
  const zip = Buffer.from(zipSync({ "xl/workbook.xml": strToU8("<workbook/>"), "xl/worksheets/sheet1.xml": blank }));
  if (declared !== undefined) {
    const entry = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); // the sheet's directory entry
    zip.writeUInt32LE(declared, entry + 24);
  }
  return zip.toString("base64");
}

const FIXTURES = [
  "nodes-pyarrow-snappy.parquet", "nodes-pyarrow-gzip-v2.parquet", "nodes-polars-zstd.parquet", "nodes-duckdb.parquet", "links-pyarrow-plain.parquet",
  "nodes-pyarrow.arrow", "nodes-pyarrow-zstd.arrow", "nodes-pyarrow-lz4.feather", "nodes-polars.arrow", "links-pyarrow.arrows",
];

/** Another origin than the page's, as an API usually is. */
async function api(files) {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push([req.method, req.url, req.headers.authorization ?? null]);
    const allow = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization" };
    if (req.method === "OPTIONS") return res.writeHead(204, allow).end();
    const body = files[req.url];
    if (body === undefined) return res.writeHead(404, allow).end();
    if (body !== null) return res.writeHead(200, allow).end(body);
    // Without end and without a length.
    res.writeHead(200, allow);
    const more = setInterval(() => res.write(Buffer.alloc(100_000, 32)), 5);
    res.on("close", () => (clearInterval(more), asked.push("closed")));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${server.address().port}`, asked, close: () => (server.closeAllConnections(), server.close()) };
}

export async function loaderChecks(page, check) {
  const main = await bundle(`import "./dist/index.js";`, { external: ["*.wasm"] });
  const pulled = Object.keys(main.metafile.inputs).filter((f) => /papaparse|read-excel-file|hyparquet|flechette|dist\/loaders/.test(f));
  check("the main entry does not pull in the loaders or their dependencies", pulled.length === 0, pulled.join(", "));

  const json = await bundle(`import "./dist/loaders/json.js";`);
  const needs = Object.keys(json.metafile.inputs).filter((f) => /node_modules/.test(f));
  check("the JSON loader needs no other package", needs.length === 0, needs.join(", "));

  const alone = [];
  for (const [entry, own] of [["parquet", /node_modules\/hyparquet\//], ["arrow", /node_modules\/@uwdata\//]]) {
    const built = await bundle(`import "./dist/loaders/${entry}.js";`);
    alone.push(...Object.keys(built.metafile.inputs).filter((f) => /node_modules/.test(f) && !own.test(f)));
  }
  check("the Parquet and Arrow loaders need one package each", alone.length === 0, alone.join(", "));

  const code = await bundle(`
    import { loadGraph } from "./dist/loaders/index.js";
    import { loadExcelGraph } from "./dist/loaders/excel.js";
    import { loadJsonGraph } from "./dist/loaders/json.js";
    import { loadParquetGraph } from "./dist/loaders/parquet.js";
    import { loadArrowGraph } from "./dist/loaders/arrow.js";
    import { compressors } from "hyparquet-compressors";
    window.__loaders = { loadGraph, loadExcelGraph, loadJsonGraph, loadParquetGraph, loadArrowGraph, compressors };
  `);
  await page.addScriptTag({ content: code.outputFiles[0].text });

  const csv = await page.evaluate(`(async () => {
    const v = window.__view;
    const loaded = await window.__loaders.loadGraph({
      nodes: new File(["id;nama;skor\\r\\nx;Siti;1,5\\r\\ny;Joko;2\\r\\n"], "akun.csv"),
      links: new File(["source;target\\r\\nx;y\\r\\ny;nobody\\r\\n"], "relasi.csv"),
      columns: { label: "nama" }, decimal: ",",
    });
    v.setData(loaded.data);
    const found = await v.searchNodes("jok", { returnFields: ["id", "skor"] });
    return { rows: found.rows, edges: [...loaded.data.edges], unknown: loaded.report.unknownIds.count };
  })()`);
  check("a graph from CSV files is drawn and searchable",
    JSON.stringify(csv) === JSON.stringify({ rows: [{ index: 1, id: "y", skor: 2 }], edges: [0, 1], unknown: 1 }), JSON.stringify(csv));

  const open = (base64) => `new File([Uint8Array.from(atob("${base64}"), (c) => c.charCodeAt(0))], "data.xlsx")`;
  const excel = await page.evaluate(`(async () => {
    const file = ${open(await workbook())};
    const loaded = await window.__loaders.loadExcelGraph({ nodes: { file, sheet: "akun" }, links: { file, sheet: "relasi" }, columns: { label: "nama" } });
    window.__view.setData(loaded.data);
    const d = loaded.data.nodeData;
    return { ids: loaded.ids, labels: loaded.data.labels, edges: [...loaded.data.edges], pengikut: [...d.pengikut], nik: d.nik, gabung: d.gabung,
      bobot: [...loaded.linkData.bobot], unknown: loaded.report.unknownIds.samples };
  })()`);
  const expected = {
    ids: ["00123", "7"], labels: ["Ann & <Co>", "Budi"], edges: [0, 1], pengikut: [1500, 2.5],
    nik: ["3174012345678901", "3174012345678902"], gabung: ["2026-01-02", ""], bobot: [3],
    unknown: [{ file: "links", row: 3, value: "ghost" }],
  };
  check("a real .xlsx with two sheets becomes a graph, IDs and long numbers intact", JSON.stringify(excel) === JSON.stringify(expected), JSON.stringify(excel));

  const server = await api({
    "/graph": '{"nodes":[{"id":1234567890123456789,"label":"Siti","city":{"name":"Bogor"}},{"id":1234567890123456788,"label":"Joko"}],"edges":[{"source":1234567890123456789,"target":1234567890123456788,"at":"2026-03-05"}]}',
    "/links.csv": "source,target\na,b\n",
    "/book.xlsx": Buffer.from(await workbook(), "base64"),
    "/endless": null,
    ...Object.fromEntries(FIXTURES.map((name) => [`/${name}`, readFileSync(new URL(`../packages/sociogram/test/fixtures/${name}`, import.meta.url))])),
  });
  try {
    const fetched = await page.evaluate(`(async () => {
      const L = window.__loaders, base = "${server.base}";
      const g = await L.loadJsonGraph(base + "/graph", { request: { headers: { authorization: "Bearer t" } } });
      window.__view.setData(g.data);
      const found = await window.__view.searchNodes("bogor", { fields: ["city.name"] });
      const csv = await L.loadGraph({ links: new URL("/links.csv", base) });
      const book = base + "/book.xlsx";
      const excel = await L.loadExcelGraph({ nodes: { file: book, sheet: "akun" }, links: { file: book, sheet: "relasi" } });
      return { ids: g.ids, edges: [...g.data.edges], at: g.linkData.at, found: found.rows.map((r) => r.index), csv: csv.ids, excel: excel.ids };
    })()`);
    check("JSON, CSV and Excel are read from an address, with the headers given, and IDs of 19 digits stay apart",
      JSON.stringify(fetched) === JSON.stringify({ ids: ["1234567890123456789", "1234567890123456788"], edges: [0, 1], at: ["2026-03-05"], found: [0], csv: ["a", "b"], excel: ["00123", "7"] }) &&
        server.asked.some((a) => a[0] === "GET" && a[1] === "/graph" && a[2] === "Bearer t") && server.asked.filter((a) => a[1] === "/book.xlsx").length === 1,
      JSON.stringify([fetched, server.asked]));
    const typed = await page.evaluate(`(async () => {
      const L = window.__loaders, at = (name) => "${server.base}/" + name, out = [];
      for (const name of ${JSON.stringify(FIXTURES.filter((n) => n.startsWith("nodes")))}) {
        const load = name.endsWith("parquet") ? L.loadParquetGraph : L.loadArrowGraph;
        const links = at(name.endsWith("parquet") ? "links-pyarrow-plain.parquet" : "links-pyarrow.arrows");
        const g = await load({ nodes: at(name), links, compressors: L.compressors });
        window.__view.setData(g.data);
        const found = await window.__view.searchNodes("bogor", { fields: ["profile.city"] });
        out.push(JSON.stringify([g.ids, [...g.data.edges], [...g.data.nodeData["profile.geo.lat"]].map(String), found.rows.map((r) => r.index)]));
      }
      return out;
    })()`);
    const expected = JSON.stringify([["1234567890123456789", "1234567890123456788", "7"], [0, 1, 1, 2, 2, 0], ["-6.6", "NaN", "1"], [0]]);
    check("Parquet and Arrow files of pyarrow, DuckDB and Polars become the same graph", typed.length === 8 && typed.every((t) => t === expected), JSON.stringify(typed));

    const count = (what) => server.asked.filter((a) => a === what || a[1] === what).length;
    const until = async (done) => {
      for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
    };
    const failing = page.evaluate(`(async () => {
      const out = [];
      const stop = (window.__stop = new AbortController());
      for (const [path, options] of [["/gone", {}], ["/endless", { maxBytes: 1e6 }], ["/endless", { signal: stop.signal }]]) {
        try { await window.__loaders.loadJsonGraph("${server.base}" + path, options); out.push("loaded"); } catch (e) { out.push(e.message); }
      }
      return out;
    })()`);
    // Give up only once the server is sending the second one.
    await until(() => count("/endless") === 2);
    await page.evaluate(`window.__stop.abort(new Error("enough"))`);
    const failed = await failing;
    await until(() => count("closed") === 2);
    check("a failed answer is reported, and an endless one is cut off by maxBytes or the signal",
      /404/.test(failed[0]) && /maxBytes/.test(failed[1]) && failed[2] === "enough" && count("closed") === 2, JSON.stringify([failed, server.asked]));
  } finally {
    server.close();
  }

  const refused = await page.evaluate(`(async () => {
    const out = [];
    for (const file of [new File(["not a workbook"], "old.xls"), ${open(bomb(300))}, ${open(bomb(300, 100))}]) {
      const started = performance.now();
      try { await window.__loaders.loadExcelGraph({ links: file }); out.push("loaded"); }
      catch (e) { out.push([e.name, e.message, file.size, Math.round(performance.now() - started)]); }
    }
    return out;
  })()`);
  check("a file that is no .xlsx is refused with a reason", refused[0][0] === "RangeError" && /cannot be read/.test(refused[0][1]), JSON.stringify(refused[0]));
  check("a small file that unpacks to 300 MB is refused before unpacking",
    refused[1][0] === "RangeError" && /maxUnzippedBytes/.test(refused[1][1]) && refused[1][3] < 500, JSON.stringify(refused[1]));
  check("one that lies about its size is not unpacked beyond what it declares",
    refused[2][0] === "RangeError" && refused[2][3] < 2000, JSON.stringify(refused[2]));
}
