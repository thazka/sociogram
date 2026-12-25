import type { GraphData } from "sociogram";

const PALETTE = [
  [0.96, 0.45, 0.45],
  [0.45, 0.8, 0.55],
  [0.45, 0.6, 0.97],
  [0.97, 0.8, 0.4],
  [0.75, 0.55, 0.95],
] as const;

/** A graph made of dense communities joined by a few long links. */
export function communityGraph(groups = 5, perGroup = 80): GraphData {
  let seed = 12345;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const n = groups * perGroup;
  const edges: number[] = [];
  for (let i = 0; i < n; i++) {
    const start = Math.floor(i / perGroup) * perGroup;
    for (let k = 0; k < 3; k++) edges.push(i, start + Math.floor(random() * perGroup));
  }
  for (let k = 0; k < 30; k++) edges.push(Math.floor(random() * n), Math.floor(random() * n));
  const community = Array.from({ length: n }, (_, i) => `Community ${Math.floor(i / perGroup) + 1}`);
  const labels = Array.from({ length: n }, (_, i) => `Node ${i}`); // what the search box finds
  const joined = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 4)))); // four a day, for the timeline
  return { nodeCount: n, edges: new Uint32Array(edges), nodeColors: { values: community, palette: PALETTE }, labels, nodeData: { joined } }; // the legend names the communities
}
