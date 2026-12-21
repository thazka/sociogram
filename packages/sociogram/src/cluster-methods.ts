// Clusters for `SociogramView`, in their own base class so the view file stays
// small. The engine pulls the nodes together and tells where clusters are; this
// checks the input, maps values to numbers and names the clusters on screen.

import { clusterIdsOf, planClusters } from "./cluster-spec.js";
import type { ClusterPlan, ClusterSpec, ClusterValue } from "./cluster-spec.js";
import { LabelMethods } from "./label-methods.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

export abstract class ClusterMethods extends LabelMethods {
  /** Names of the clusters in force, and the id of each. */
  #names: readonly string[] = [];
  #index: ReadonlyMap<string, number> = new Map();

  /**
   * Pull the nodes of a cluster together and name each cluster at its centre
   * (see {@link ClusterSpec}); `null` removes all clusters. Throws `RangeError`,
   * changing nothing, for bad input.
   */
  setClusters(spec: ClusterSpec | null): void {
    const engine = this.cameraEngine();
    if (spec === null) {
      engine.clear_clusters();
      this.#use(undefined);
      return;
    }
    const plan = planClusters(spec, engine.node_count());
    this.#apply(engine, plan);
  }

  /** The names of the clusters, by their number (empty without clusters). */
  getClusterNames(): readonly string[] {
    return this.#names;
  }

  /** Clusters that come with new data: checked before it is set; the result puts them in force afterwards. */
  protected planClusters(spec: ClusterSpec | undefined, nodeCount: number): (engine: Sociogram) => void {
    const plan = spec === undefined ? undefined : planClusters(spec, nodeCount);
    return (engine) => {
      // The engine dropped the clusters of the old graph with it.
      if (plan === undefined) this.#use(undefined);
      else this.#apply(engine, plan);
    };
  }

  /** Check the clusters of nodes about to be added: their ids, empty when none are given. */
  protected addedClusters(values: ArrayLike<ClusterValue> | undefined, count: number): Uint32Array {
    if (values === undefined) return new Uint32Array(0);
    if (this.#names.length === 0) throw new RangeError("addNodes.clusters needs clusters: call setClusters first");
    return clusterIdsOf(values, this.#index, count);
  }

  /** The graph changed. `rebuilt`: it was empty before or is now, so the engine has no clusters. */
  protected clustersChanged(rebuilt: boolean): void {
    if (rebuilt) this.#use(undefined);
  }

  #apply(engine: Sociogram, plan: ClusterPlan): void {
    engine.set_clusters(plan.ids, plan.names.length, plan.fixed, plan.strength);
    this.#use(plan);
  }

  #use(plan: ClusterPlan | undefined): void {
    this.#names = plan?.names ?? [];
    this.#index = plan?.index ?? new Map();
    this.labelsClusters(plan !== undefined && plan.labels.show ? { names: plan.names, minSize: plan.labels.minSize } : undefined);
  }
}
