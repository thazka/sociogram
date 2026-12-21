//! Clusters of nodes: the layout pulls the nodes of a cluster together, and
//! the host asks where the clusters are to put names on them.

use super::interaction::invalid;
use super::{Scene, SceneError};
use sociogram_core::clusters::{cluster_stats, ClusterStat, NO_CLUSTER};

/// The clusters in force. The ids live here as well as on the GPU, to carry
/// them over when the graph changes and to work out where the clusters are.
#[derive(Default)]
pub(super) struct ClusterState {
    /// One entry per node: a cluster, or `NO_CLUSTER`. Empty without clusters.
    pub(super) ids: Vec<u32>,
    pub(super) count: usize,
    pub(super) fixed: Vec<[f32; 2]>,
    pub(super) strength: f32,
    /// Where the clusters are, for the snapshot of this version.
    stats: Vec<ClusterStat>,
    stats_version: u64,
}

impl Scene {
    pub fn cluster_count(&self) -> usize {
        self.clusters.count
    }

    /// Put nodes in clusters (see `GpuLayout::set_clusters`); `fixed` holds two
    /// numbers per cluster, `NaN` for a cluster without a place of its own.
    /// Empty `ids` remove all clusters. The layout is warmed so the nodes move.
    pub fn set_clusters(
        &mut self,
        device: &wgpu::Device,
        ids: &[u32],
        count: usize,
        fixed: &[f32],
        strength: f32,
    ) -> Result<(), SceneError> {
        let (pairs, rest) = fixed.as_chunks::<2>();
        if !rest.is_empty() {
            return Err(invalid("cluster places are two numbers each"));
        }
        let Some(layout) = &mut self.layout else {
            return if ids.is_empty() {
                Ok(())
            } else {
                Err(invalid("there are no nodes to put in clusters"))
            };
        };
        layout.set_clusters(device, ids, count, pairs, strength)?;
        self.clusters = ClusterState {
            ids: ids.to_vec(),
            count: if ids.is_empty() { 0 } else { count },
            fixed: pairs.to_vec(),
            strength,
            ..Default::default()
        };
        self.warm_layout();
        Ok(())
    }

    /// Where the clusters are on screen, for naming them: five numbers per
    /// cluster that has nodes — x and y in drawing-buffer pixels, the cluster,
    /// its size on screen as a radius in pixels, and its number of nodes.
    pub fn cluster_labels(&mut self) -> Vec<f32> {
        let state = &mut self.clusters;
        if state.count == 0 {
            return Vec::new();
        }
        if state.stats_version != self.snapshot_version || state.stats.len() != state.count {
            state.stats = cluster_stats(&self.snapshot, &state.ids, state.count);
            state.stats_version = self.snapshot_version;
        }
        let zoom = self.camera.zoom;
        let mut out = Vec::with_capacity(state.stats.len() * 5);
        for (id, stat) in state.stats.iter().enumerate().filter(|(_, s)| s.nodes > 0) {
            let at = self.camera.world_to_screen(stat.centre);
            out.extend([
                at[0],
                at[1],
                id as f32,
                stat.radius * zoom,
                stat.nodes as f32,
            ]);
        }
        out
    }

    /// The clusters of added nodes, checked before a change is made.
    pub(super) fn check_added_clusters(
        &self,
        added: &[u32],
        nodes: usize,
    ) -> Result<(), SceneError> {
        if added.is_empty() {
            return Ok(());
        }
        if added.len() != nodes {
            return Err(invalid(format!(
                "clusters of added nodes need one entry per node ({nodes} expected, got {})",
                added.len()
            )));
        }
        if self.clusters.count == 0 {
            return Err(invalid("there are no clusters to put added nodes in"));
        }
        match added
            .iter()
            .find(|&&id| id != NO_CLUSTER && id as usize >= self.clusters.count)
        {
            Some(id) => Err(invalid(format!(
                "cluster {id} does not exist ({} clusters)",
                self.clusters.count
            ))),
            None => Ok(()),
        }
    }
}
