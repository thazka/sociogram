// Browser checks for `sociogram/loaders`: real CSV and .xlsx files, read in the
// page by the built package, bundled the way an app's bundler would.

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

export async function loaderChecks(page, check) {
  const main = await bundle(`import "./dist/index.js";`, { external: ["*.wasm"] });
  const pulled = Object.keys(main.metafile.inputs).filter((f) => /papaparse|read-excel-file|dist\/loaders/.test(f));
  check("the main entry does not pull in the loaders or their dependencies", pulled.length === 0, pulled.join(", "));

  const code = await bundle(`
    import { loadGraph } from "./dist/loaders/index.js";
    import { loadExcelGraph } from "./dist/loaders/excel.js";
    window.__loaders = { loadGraph, loadExcelGraph };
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
