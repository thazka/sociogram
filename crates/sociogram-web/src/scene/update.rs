//! Adding and removing nodes and links without losing what the user sees: the
//! positions and movement of kept nodes, their look, the camera, pins,
//! selection, highlight and focus.

use super::interaction::{invalid, MAX_INDEX_LIST};
use super::labels::{default_weights, WeightsFrom};
use super::{Scene, SceneError};
use crate::lod::auto_space_half;
use sociogram_core::clusters::NO_CLUSTER;
use sociogram_core::graph::{DEFAULT_COLOR, DEFAULT_SIZE};
use sociogram_core::update::{
    carry, kept_runs, place_added, place_added3, plan_change, ChangePlan, GraphChange,
};
use sociogram_core::{Graph, GraphData, PickIndex};
use sociogram_gpu::edge_instance_map;

/// One change of the graph. Indices are those from before the change; the k-th
/// added node is `node_count + k`. Each list about added nodes is empty (use the
/// default) or has one entry per added node.
#[derive(Debug, Clone, Default)]
pub struct Change<'a> {
    pub add_nodes: usize,
    pub positions: &'a [[f32; 2]],
    /// The third coordinate; only together with positions.
    pub depths: &'a [f32],
    pub sizes: &'a [f32],
    pub colors: &'a [[f32; 4]],
    pub label_weights: &'a [f32],
    /// The cluster of every added node, if there are clusters.
    pub clusters: &'a [u32],
    pub add_edges: &'a [[u32; 2]],
    pub remove_nodes: &'a [u32],
    pub remove_edges: &'a [u32],
    /// How hard the layout is warmed, 0 to 1; `None` takes 0.3.
    pub impulse: Option<f32>,
}

/// Where everything went: the new index of every old node and link, or
/// `sociogram_core::update::REMOVED`.
#[derive(Debug, Clone, Default)]
pub struct Updated {
    pub node_map: Vec<u32>,
    pub edge_map: Vec<u32>,
}

/// Where the nodes are after a change.
struct Places {
    flat: Vec<[f32; 2]>,
    /// In space.
    deep: Option<Vec<[f32; 3]>>,
    /// See `Scene::depths`.
    depths: Vec<f32>,
}

impl Scene {
    /// Where the nodes go: kept ones stay, added ones go where the change says
    /// or next to their neighbours.
    fn places_after(&self, plan: &ChangePlan, change: &Change, spread: f32) -> Places {
        let (n, kept) = (plan.node_count, plan.kept_nodes);
        let depth = |i: usize| change.depths.get(i - kept).copied().unwrap_or(0.0);
        if let Some(old) = self.positions3() {
            let mut deep = carry(old, &plan.node_map, n, |_| [0.0; 3]);
            if change.positions.is_empty() {
                place_added3(&mut deep, kept, &plan.edges, spread);
            } else {
                for (i, p) in (kept..).zip(change.positions) {
                    deep[i] = [p[0], p[1], depth(i)];
                }
            }
            return Places {
                flat: deep.iter().map(|p| [p[0], p[1]]).collect(),
                deep: Some(deep),
                depths: Vec::new(),
            };
        }
        let mut flat = carry(&self.snapshot, &plan.node_map, n, |_| [0.0; 2]);
        if change.positions.is_empty() {
            place_added(&mut flat, kept, &plan.edges, spread);
        } else {
            flat[kept..].copy_from_slice(change.positions);
        }
        let depths = if self.depths.is_empty() {
            Vec::new()
        } else {
            carry(&self.depths, &plan.node_map, n, depth)
        };
        Places {
            flat,
            deep: None,
            depths,
        }
    }

    /// Apply a change. On error nothing changes.
    pub fn update_data(&mut self, change: Change) -> Result<Updated, SceneError> {
        check(&change)?;
        self.check_added_clusters(change.clusters, change.add_nodes)?;
        if let Some(i) = change.impulse {
            if !(0.0..=1.0).contains(&i) {
                return Err(invalid(format!("impulse must be from 0 to 1, not {i}")));
            }
        }
        let old_nodes = self.node_count();
        let old_edges = self.graph.as_ref().map_or(&[][..], |g| g.edges());
        let mut plan = plan_change(
            old_nodes,
            old_edges,
            &GraphChange {
                add_nodes: change.add_nodes,
                add_edges: change.add_edges,
                remove_nodes: change.remove_nodes,
                remove_edges: change.remove_edges,
            },
        )
        .map_err(|e| invalid(e.to_string()))?;
        let (n, kept) = (plan.node_count, plan.kept_nodes);
        self.check_size(n, plan.edges.len())?;
        let done = |plan: sociogram_core::update::ChangePlan| Updated {
            node_map: plan.node_map,
            edge_map: plan.edge_map,
        };

        // With nothing to keep, or nothing left, this is just new data.
        if self.graph.is_none() || n == 0 {
            let weights = change.label_weights;
            self.set_data(GraphData {
                node_count: n,
                edges: plan.edges.clone(),
                sizes: given(change.sizes),
                colors: given(change.colors),
                positions: given(change.positions),
                depths: given(change.depths),
            })?;
            if !weights.is_empty() {
                self.set_label_weights(weights)?;
            }
            return Ok(done(plan));
        }
        let (Some(graph), Some(old_layout)) = (&self.graph, &self.layout) else {
            return Err(invalid("there is no graph to change"));
        };

        // Everything new is built first, so a failure leaves the graph as it is.
        let spread = self.layout_settings().link_distance * 0.5;
        let places = self.places_after(&plan, &change, spread);
        let added = |i: usize| i - kept;
        let graph = Graph::new(GraphData {
            node_count: n,
            edges: std::mem::take(&mut plan.edges),
            sizes: Some(carry(graph.sizes(), &plan.node_map, n, |i| {
                change.sizes.get(added(i)).copied().unwrap_or(DEFAULT_SIZE)
            })),
            colors: Some(carry(graph.colors(), &plan.node_map, n, |i| {
                change
                    .colors
                    .get(added(i))
                    .copied()
                    .unwrap_or(DEFAULT_COLOR)
            })),
            positions: Some(places.flat.clone()),
            depths: None,
        })?;
        let mut config = self.options.layout;
        if self.options.auto_space {
            // Only grows: kept nodes must not end up outside the space.
            config.space_half =
                auto_space_half(n, &config.base, config.space_half).max(old_layout.space_half());
        }
        let mut layout = match &places.deep {
            Some(deep) => self.changed_layout3(&graph, deep, old_layout)?,
            None => self.backend.new_layout(&graph, config)?,
        };
        layout.carry_over(old_layout, &kept_runs(&plan.node_map));
        let clusters = &self.clusters;
        let cluster_ids = if clusters.count == 0 {
            Vec::new()
        } else {
            carry(&clusters.ids, &plan.node_map, n, |i| {
                change.clusters.get(i - kept).copied().unwrap_or(NO_CLUSTER)
            })
        };
        if clusters.count > 0 {
            layout.set_clusters(
                &cluster_ids,
                clusters.count,
                &clusters.fixed,
                clusters.strength,
            )?;
        }
        let energy = old_layout.alpha();

        // From here on nothing fails.
        self.end_drag();
        layout.set_energy(self.warm_after_change(graph.edge_count() > 0, energy, change.impulse));
        // Weights the host chose stay with their nodes; default ones are worked
        // out again, unless this change brings weights of its own.
        if self.weights_from == WeightsFrom::Host || !change.label_weights.is_empty() {
            self.label_weights = carry(&self.label_weights, &plan.node_map, n, |i| {
                change.label_weights.get(added(i)).copied().unwrap_or(0.0)
            });
            self.weights_from = WeightsFrom::Host;
        } else {
            self.label_weights = default_weights(&graph, self.weights_from == WeightsFrom::Sizes);
        }
        self.style.remap(
            &plan.node_map,
            &plan.edge_map,
            &graph,
            self.options.link_color,
            self.options.link_width,
        );
        self.node_look.remap(&plan.node_map, n);
        if self.clusters.count > 0 {
            self.clusters.ids = cluster_ids;
        }
        self.remap_link_emphasis(&plan.edge_map);
        let pinned = self.remap_interaction(&plan, graph.edge_count(), edge_instance_map(&graph));
        layout.set_pinned(&pinned)?;

        self.painter.set_positions(&layout);
        self.link_count = graph.edges().iter().filter(|e| e[0] != e[1]).count();
        self.graph = Some(graph);
        self.layout = Some(layout);
        self.upload_nodes();
        self.upload_links();
        self.flush_node_look();
        self.push_dimming();
        // The layout is new: collision goes on with the radii of the new sizes.
        self.sync_collision()?;

        // The camera stays where it is, whether or not the user moved it.
        self.auto_fit = false;
        self.depths = places.depths;
        if let Some(deep) = places.deep {
            self.set_positions3(deep);
            self.project();
        } else {
            self.pick = PickIndex::build(&places.flat, 16.0);
            self.snapshot = places.flat;
            self.snapshot_version += 1;
        }
        self.pick_state = Default::default();
        self.readback = None; // sized for the old graph
        Ok(done(plan))
    }
}

fn given<T: Clone>(list: &[T]) -> Option<Vec<T>> {
    (!list.is_empty()).then(|| list.to_vec())
}

/// What `plan_change` and `Graph::new` do not check.
fn check(change: &Change) -> Result<(), SceneError> {
    let n = change.add_nodes;
    let longest = [
        n,
        change.add_edges.len(),
        change.remove_nodes.len(),
        change.remove_edges.len(),
    ];
    if longest.iter().any(|&len| len > MAX_INDEX_LIST) {
        return Err(invalid(format!(
            "a change may add or remove at most {MAX_INDEX_LIST} items of a kind"
        )));
    }
    for (name, len) in [
        ("positions", change.positions.len()),
        ("depths", change.depths.len()),
        ("sizes", change.sizes.len()),
        ("colors", change.colors.len()),
        ("label weights", change.label_weights.len()),
    ] {
        if len != 0 && len != n {
            return Err(invalid(format!(
                "{name} of added nodes need one entry per node ({n} expected, got {len})"
            )));
        }
    }
    let finite = change.positions.iter().flatten().all(|v| v.is_finite())
        && change.depths.iter().all(|v| v.is_finite())
        && change.sizes.iter().all(|v| v.is_finite())
        && change.colors.iter().flatten().all(|v| v.is_finite())
        && change.label_weights.iter().all(|v| v.is_finite());
    if !change.depths.is_empty() && change.positions.is_empty() {
        return Err(invalid("depths of added nodes need positions too"));
    }
    if !finite {
        return Err(invalid("values of added nodes must be finite numbers"));
    }
    Ok(())
}
