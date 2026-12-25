// Looks for known vulnerabilities in the npm dependencies, of any severity:
//
//   node scripts/audit.mjs
//
// The package and `web` are checked as their lockfiles have them. The examples
// have no lockfile, so theirs is made in a temporary directory: what somebody
// who copies the example gets today. No package is installed and none of their
// scripts run. An answer that cannot be read counts as a failure.
import { exec } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Advisories that do not affect us, each with the reason: `["GHSA-…", "why"]`. */
const ACCEPTED = new Map([]);

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Never rejects: `npm audit` also ends with an error when it finds something. */
const npm = (args, cwd) =>
  new Promise((done) => {
    exec(`npm ${args}`, { cwd, maxBuffer: 1 << 28, timeout: 300_000 }, (error, stdout, stderr) => done({ error, stdout, stderr }));
  });

/** The advisories found, as `[id, text]`. */
async function audit(dir) {
  const { stdout, stderr } = await npm("audit --json", dir);
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error(`npm audit gave no report: ${stderr.trim() || stdout.trim()}`);
  }
  const total = report.metadata?.vulnerabilities?.total;
  if (!Number.isInteger(total) || !(report.metadata.dependencies?.total > 0)) {
    throw new Error(`npm audit gave no report: ${JSON.stringify(report.message ?? report.error ?? report).slice(0, 500)}`);
  }
  // A package that is only affected through another names it with a string.
  const advisories = Object.values(report.vulnerabilities).flatMap((v) => v.via.filter((via) => typeof via === "object"));
  if (total > 0 && advisories.length === 0) throw new Error(`npm audit counts ${total} but names none`);
  return new Map(advisories.map((a) => [a.url.split("/").pop(), `${a.severity}: ${a.name} ${a.range}: ${a.title} (${a.url})`]));
}

async function auditExample(name) {
  const manifest = JSON.parse(readFileSync(join(root, "examples", name, "package.json"), "utf8"));
  delete manifest.dependencies.sociogram; // checked by itself, and not on npm
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
    const { error, stderr } = await npm("install --package-lock-only --ignore-scripts --no-audit --no-fund", dir);
    if (error) throw new Error(`npm install failed: ${stderr.trim()}`);
    return await audit(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const examples = readdirSync(join(root, "examples"), { withFileTypes: true }).filter((e) => e.isDirectory());
const projects = [
  ...["packages/sociogram", "web"].map((dir) => [dir, () => audit(join(root, dir))]),
  ...examples.map(({ name }) => [`examples/${name}`, () => auditExample(name)]),
];

const unused = new Set(ACCEPTED.keys());
await Promise.all(
  projects.map(async ([name, look]) => {
    try {
      const found = await look();
      for (const id of found.keys()) unused.delete(id);
      const bad = [...found].filter(([id]) => !ACCEPTED.has(id));
      if (bad.length > 0) process.exitCode = 1;
      console.log([`${bad.length > 0 ? "FAIL" : "PASS"}  ${name}`, ...bad.map(([, text]) => `      ${text}`)].join("\n"));
    } catch (error) {
      process.exitCode = 1;
      console.log(`FAIL  ${name}\n      ${error.message}`);
    }
  }),
);
for (const id of unused) {
  process.exitCode = 1;
  console.log(`FAIL  ${id} is accepted but no longer found: remove it`);
}
