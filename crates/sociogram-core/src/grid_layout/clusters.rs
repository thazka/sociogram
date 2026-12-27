//! Clusters in the layout on the CPU, as in `layout.wgsl`: every node of a
//! cluster is pulled to the centre of mass of its nodes or to a fixed place.

use super::{ConfigError, GridLayout};
use crate::clusters::check_clusters;

/// The sums are in the same fixed point as in the shader.
const CLUSTER_SCALE: f32 = 1024.0;

#[derive(Debug, Clone)]
pub(super) struct Clusters {
    ids: Vec<u32>,
    /// The place of each cluster that has a fixed one.
    fixed: Vec<Option<[f32; 2]>>,
    strength: f32,
}

impl GridLayout {
    /// Give the nodes their clusters: `ids` has one entry per node, a cluster
    /// number below `count` or [`NO_CLUSTER`](crate::clusters::NO_CLUSTER).
    /// `fixed` holds a place per cluster (`NaN` for none), or nothing. Empty
    /// `ids` take all nodes out of clusters. On error nothing changes.
    pub fn set_clusters(
        &mut self,
        ids: &[u32],
        count: usize,
        fixed: &[[f32; 2]],
        strength: f32,
    ) -> Result<(), ConfigError> {
        check_clusters(self.node_count(), ids, count, fixed, strength)?;
        self.clusters = (!ids.is_empty()).then(|| Clusters {
            ids: ids.to_vec(),
            fixed: (0..count)
                .map(|i| fixed.get(i).copied().filter(|p| !p[0].is_nan()))
                .collect(),
            strength,
        });
        Ok(())
    }
}

impl Clusters {
    pub(super) fn pulls(&self) -> bool {
        self.strength > 0.0
    }

    /// Where each cluster pulls its nodes to with these positions.
    pub(super) fn places(&self, positions: &[[f32; 2]], half: f32) -> Vec<[f32; 2]> {
        let mut sums = vec![[0u64; 3]; self.fixed.len()];
        for (p, &id) in positions.iter().zip(&self.ids) {
            if let Some(sum) = sums.get_mut(id as usize) {
                sum[0] += 1;
                sum[1] += ((p[0] / half + 1.0) * CLUSTER_SCALE) as u64;
                sum[2] += ((p[1] / half + 1.0) * CLUSTER_SCALE) as u64;
            }
        }
        let places = sums.iter().zip(&self.fixed).map(|(sum, fixed)| {
            let nodes = sum[0] as f32;
            // Half a unit per node undoes the truncation of the sums.
            let mean = |s: u64| ((s as f32 + 0.5 * nodes) / (nodes * CLUSTER_SCALE) - 1.0) * half;
            fixed.unwrap_or_else(|| [mean(sum[1]), mean(sum[2])])
        });
        places.collect()
    }

    /// Added to the velocity of `node`, which is at `p`.
    pub(super) fn pull(
        &self,
        places: &[[f32; 2]],
        node: usize,
        p: [f32; 2],
        alpha: f32,
    ) -> [f32; 2] {
        // A node outside any cluster has a number past the last place.
        places.get(self.ids[node] as usize).map_or([0.0; 2], |to| {
            [0, 1].map(|k| (to[k] - p[k]) * self.strength * alpha)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clusters::NO_CLUSTER;
    use crate::{Graph, GraphData, GridLayoutConfig, LayoutConfig};

    #[test]
    fn clusters_gather_at_their_place_or_their_centre_of_mass() {
        let start = vec![
            [-90.0, 0.0],
            [-10.0, 40.0],
            [0.0, 0.0],
            [80.0, 0.0],
            [5.0, 5.0],
        ];
        let graph = Graph::new(GraphData {
            node_count: 5,
            positions: Some(start.clone()),
            ..Default::default()
        })
        .unwrap();
        let config = GridLayoutConfig {
            base: LayoutConfig {
                gravity: 0.0,
                center: 0.0,
                repulsion: 0.0,
                alpha_decay: 0.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut l = GridLayout::new(&graph, config).unwrap();
        let ids = [0, 0, 2, 2, NO_CLUSTER];
        let none = [f32::NAN; 2];
        // Cluster 1 has no nodes.
        l.set_clusters(&ids, 3, &[none, none, [30.0, -60.0]], 0.5)
            .unwrap();
        // Refused, so the good ones stay.
        assert!(l.set_clusters(&ids, 2, &[], 0.5).is_err());
        for _ in 0..200 {
            l.step(&graph);
        }
        let p = l.positions();
        // The sums are in steps of about 1 in this space.
        let near = |a: [f32; 2], b: [f32; 2]| (a[0] - b[0]).hypot(a[1] - b[1]) < 3.0;
        assert!(
            near(p[0], [-50.0, 20.0]) && near(p[1], [-50.0, 20.0]),
            "{p:?}"
        );
        assert!(
            near(p[2], [30.0, -60.0]) && near(p[3], [30.0, -60.0]),
            "{p:?}"
        );
        assert_eq!(p[4], start[4]);
        // Taken out again, nothing pulls.
        let mut l = GridLayout::new(&graph, config).unwrap();
        l.set_clusters(&ids, 3, &[], 0.5).unwrap();
        l.set_clusters(&[], 0, &[], 0.0).unwrap();
        l.step(&graph);
        assert_eq!(l.positions(), start);
    }
}
