// Adding and removing nodes and links, in its own base class so the view file
// stays small. The engine keeps positions, movement and looks; this checks the
// input and moves what only JavaScript holds (labels, style specs).

import { toIndices } from "./indices.js";
import { checkLabels, checkWeights } from "./labels.js";
import { LinkMethods } from "./link-methods.js";
import type { GraphChange, GraphUpdate } from "./types.js";

const KEYS = ["addNodes", "addLinks", "removeNodes", "removeLinks", "impulse"];
const NODE_KEYS = ["count", "positions", "positionsZ", "sizes", "colors", "labels", "labelWeights", "clusters", "data"];

function known(value: object, keys: readonly string[], what: string): void {
  if (typeof value !== "object" || value === null) throw new RangeError(`${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new RangeError(`unknown ${what} field "${key}"`);
  }
}

/** `perNode` finite numbers for every added node, or nothing. */
function numbers(values: ArrayLike<number> | undefined, count: number, perNode: number, name: string): Float32Array {
  if (values === undefined) return new Float32Array(0);
  if (values.length !== count * perNode) throw new RangeError(`addNodes.${name} needs ${count * perNode} numbers, got ${values.length}`);
  const out = Float32Array.from(values);
  if (!out.every((v) => Number.isFinite(v))) throw new RangeError(`addNodes.${name} must be finite numbers`);
  return out;
}

export abstract class DataMethods extends LinkMethods {
  /** Hand new data to the engine: `CpuLimitError` for a graph too large to show without WebGPU. */
  protected sendData<T>(call: () => T): T {
    return call();
  }

  /** The graph was replaced or changed; `hadSelection`: the selection may differ now. */
  protected abstract graphChanged(hadSelection: boolean): void;

  /**
   * Add and remove nodes and links, keeping the positions of the others, the
   * camera, pins, selection, highlight and focus. Removing a node removes its
   * links. All indices are those from before the call; the k-th added node is
   * `nodeCount + k`. Bad input throws `RangeError` and changes nothing.
   */
  updateData(change: GraphChange): GraphUpdate {
    known(change, KEYS, "change");
    const engine = this.cameraEngine();
    const nodes = engine.node_count();
    const links = engine.edge_count();
    const add = change.addNodes ?? { count: 0 };
    known(add, NODE_KEYS, "addNodes");
    const count = add.count;
    if (!Number.isInteger(count) || count < 0) throw new RangeError("addNodes.count must be a whole number of at least 0");

    const removeNodes = toIndices(change.removeNodes ?? [], nodes);
    const removeLinks = toIndices(change.removeLinks ?? [], links, "link");
    const addLinks = toIndices(change.addLinks ?? [], nodes + count);
    if (addLinks.length % 2 !== 0) throw new RangeError("addLinks needs two nodes per link");
    const gone = new Set(removeNodes);
    for (const node of addLinks) {
      if (gone.has(node)) throw new RangeError(`addLinks joins node ${node}, which is removed`);
    }
    const positions = numbers(add.positions, count, 2, "positions");
    const depths = numbers(add.positionsZ, count, 1, "positionsZ");
    if (add.positionsZ !== undefined && add.positions === undefined) throw new RangeError("addNodes.positionsZ needs positions too");
    const sizes = numbers(add.sizes, count, 1, "sizes");
    const colors = numbers(add.colors, count, 4, "colors");
    const labels = add.labels === undefined ? undefined : checkLabels(add.labels, count);
    const weights = add.labelWeights === undefined ? new Float32Array(0) : checkWeights(add.labelWeights, count);

    const clusters = this.addedClusters(add.clusters, count);
    const applyData = this.planAddedData(add.data, count);
    const impulse = change.impulse ?? Number.NaN; // NaN: the default
    if (change.impulse !== undefined && !(Number.isFinite(impulse) && impulse >= 0 && impulse <= 1)) {
      throw new RangeError("impulse must be a number from 0 to 1");
    }

    this.cancelGesture();
    this.keepScales();
    const hadSelection = engine.selection_active();
    const maps = this.sendData(() =>
      engine.update_data(count, positions, sizes, colors, weights, addLinks, removeNodes, removeLinks, clusters, impulse, depths),
    );
    // 0xFFFFFFFF, "removed", reads as -1.
    const nodeMap = new Int32Array(maps.slice(0, nodes).buffer);
    const linkMap = new Int32Array(maps.slice(nodes).buffer);
    const nodeCount = engine.node_count();
    const linkCount = engine.edge_count();
    this.labelsRemap(nodeMap, nodeCount, labels);
    applyData(nodeMap, nodeCount);
    this.clustersChanged(nodes === 0 || nodeCount === 0);
    const rebuilt = nodes === 0 || nodeCount === 0;
    this.carryScales(nodeMap, nodeCount, linkMap, linkCount, rebuilt);
    this.restyle(engine, nodeMap, rebuilt);
    this.graphChanged(hadSelection);
    return { nodeMap, linkMap, nodeCount, linkCount, firstNewNode: nodeCount - count, firstNewLink: linkCount - addLinks.length / 2 };
  }
}
