// How long a search takes and how long it holds the page at a stretch:
// node web/search-bench.mjs   (after `npm run build` in packages/sociogram)

import { planSearch, scan } from "../packages/sociogram/dist/search.js";

const words = ["ada", "grace", "alan", "edsger", "barbara", "donald", "radia", "linus"];
/** The longest time without a turn for anyone else while `work` runs. */
async function longestBlock(work) {
  let last = performance.now();
  let worst = 0;
  let running = true;
  const tick = () => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  const start = performance.now();
  const found = await work();
  const total = performance.now() - start;
  await new Promise((r) => setImmediate(r));
  running = false;
  return { total: total.toFixed(0), worst: worst.toFixed(1), matches: found.totalCount };
}

for (const n of [100_000, 1_000_000]) {
  const columns = [
    { name: "label", values: Array.from({ length: n }, (_, i) => `${words[i % 8]} ${words[(i >> 3) % 8]} ${i}`) },
    { name: "team", values: Array.from({ length: n }, (_, i) => `team ${i % 50}`) },
    { name: "id", values: Array.from({ length: n }, (_, i) => i) },
  ];
  const cache = new WeakMap();
  const run = (query, options = {}) => longestBlock(() => scan(planSearch(query, options, columns, 100, false), n, cache, () => {}));
  console.log(`${n} nodes, 3 columns (ms)`);
  console.log("  first query      ", await run("grace"));
  console.log("  again            ", await run("grace"));
  console.log("  every node       ", await run("a"));
  console.log("  no match         ", await run("zzzz"));
  console.log("  case sensitive   ", await run("Grace", { caseSensitive: true }));
}
