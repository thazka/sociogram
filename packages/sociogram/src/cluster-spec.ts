// Clusters: nodes the layout pulls together, named so labels can be drawn at
// their centre. Pure input checking; bad input throws `RangeError`.

/** Most clusters a graph has (the engine enforces the same limit). */
export const MAX_CLUSTERS = 65_536;
/** Largest pull (the engine enforces the same limit). */
export const MAX_CLUSTER_STRENGTH = 1000;
/** Pull when none is given. */
export const DEFAULT_CLUSTER_STRENGTH = 0.05;
/** A cluster smaller than this on screen (CSS pixels, radius) gets no label. */
export const DEFAULT_CLUSTER_LABEL_MIN_SIZE = 24;

/** The cluster of a node, as any name or number; `null`, `undefined` and `NaN` mean none. */
export type ClusterValue = string | number | null | undefined;

export interface ClusterLabelOptions {
  /** Hide the label of a cluster whose radius on screen is under this many CSS pixels. Default `24`. */
  minSize?: number;
}

export interface ClusterSpec {
  /** The cluster of every node. Nodes with equal values (compared as text) are in one cluster. */
  values: ArrayLike<ClusterValue>;
  /** How strongly the layout pulls nodes to their cluster, 0 to 1000. Default `0.05`. */
  strength?: number;
  /**
   * Pin clusters to world positions, by cluster name (as text): `[x, y]`, or `[x, y, z]`, whose
   * `z` counts in three dimensions (0 when left out). Others gather where their nodes are.
   */
  positions?: Readonly<Record<string, readonly [number, number] | readonly [number, number, number]>>;
  /** Name the clusters on screen: `false` for no labels, or options. Default `true`. */
  labels?: boolean | ClusterLabelOptions;
}

export interface ClusterPlan {
  /** One id per node, `NO_CLUSTER` for none. */
  ids: Uint32Array;
  /** The name of every cluster, by id. */
  names: string[];
  /** The id of every name. */
  index: Map<string, number>;
  /** Three numbers per cluster, `NaN` for a cluster without a position. */
  fixed: Float32Array;
  strength: number;
  labels: { show: boolean; minSize: number };
}

/** The id of a node in no cluster. */
export const NO_CLUSTER = 0xffff_ffff;

function none(value: ClusterValue): boolean {
  return value === null || value === undefined || (typeof value === "number" && Number.isNaN(value));
}

function labelOptions(labels: ClusterSpec["labels"]): ClusterPlan["labels"] {
  if (labels === undefined || labels === true) return { show: true, minSize: DEFAULT_CLUSTER_LABEL_MIN_SIZE };
  if (labels === false) return { show: false, minSize: DEFAULT_CLUSTER_LABEL_MIN_SIZE };
  if (typeof labels !== "object" || labels === null) throw new RangeError("clusters.labels must be a boolean or an object");
  for (const key of Object.keys(labels)) {
    if (key !== "minSize") throw new RangeError(`unknown clusters.labels option "${key}"`);
  }
  const minSize = labels.minSize ?? DEFAULT_CLUSTER_LABEL_MIN_SIZE;
  if (typeof minSize !== "number" || !Number.isFinite(minSize) || minSize < 0) {
    throw new RangeError("clusters.labels.minSize must be a number of at least 0");
  }
  return { show: true, minSize };
}

/** Check `spec` for a graph of `count` nodes and work out what the engine takes. */
export function planClusters(spec: ClusterSpec, count: number): ClusterPlan {
  if (typeof spec !== "object" || spec === null) throw new RangeError("clusters must be an object");
  for (const key of Object.keys(spec)) {
    if (!["values", "strength", "positions", "labels"].includes(key)) throw new RangeError(`unknown clusters option "${key}"`);
  }
  const { values } = spec;
  if (values === undefined || values.length !== count) {
    throw new RangeError(`clusters.values needs one entry per node (${count}), got ${values === undefined ? "none" : values.length}`);
  }
  const strength = spec.strength ?? DEFAULT_CLUSTER_STRENGTH;
  if (typeof strength !== "number" || !Number.isFinite(strength) || strength < 0 || strength > MAX_CLUSTER_STRENGTH) {
    throw new RangeError(`clusters.strength must be between 0 and ${MAX_CLUSTER_STRENGTH}`);
  }
  const labels = labelOptions(spec.labels);

  const index = new Map<string, number>();
  const names: string[] = [];
  const ids = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const value = values[i];
    if (none(value)) {
      ids[i] = NO_CLUSTER;
      continue;
    }
    const name = String(value);
    let id = index.get(name);
    if (id === undefined) {
      if (names.length >= MAX_CLUSTERS) throw new RangeError(`there are more than ${MAX_CLUSTERS} clusters`);
      id = names.length;
      index.set(name, id);
      names.push(name);
    }
    ids[i] = id;
  }

  const fixed = new Float32Array(names.length * 3).fill(Number.NaN);
  for (const [name, place] of Object.entries(spec.positions ?? {})) {
    const id = index.get(name);
    if (id === undefined) throw new RangeError(`clusters.positions names "${name}", which no node has`);
    if (!Array.isArray(place) || (place.length !== 2 && place.length !== 3) || !place.every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw new RangeError(`clusters.positions["${name}"] must be [x, y] or [x, y, z] with finite numbers`);
    }
    fixed.set([0, 0, 0], id * 3);
    fixed.set(place, id * 3);
  }
  return { ids, names, index, fixed, strength, labels };
}

/** The ids of nodes to add, by the names of the existing clusters. */
export function clusterIdsOf(values: ArrayLike<ClusterValue>, index: ReadonlyMap<string, number>, count: number): Uint32Array {
  if (values.length !== count) throw new RangeError(`addNodes.clusters needs one entry per added node (${count}), got ${values.length}`);
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const value = values[i];
    if (none(value)) {
      out[i] = NO_CLUSTER;
      continue;
    }
    const id = index.get(String(value));
    if (id === undefined) throw new RangeError(`addNodes.clusters entry ${i} names "${String(value)}", which is not a cluster`);
    out[i] = id;
  }
  return out;
}
