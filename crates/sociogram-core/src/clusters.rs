//! Clusters of nodes: what the layouts accept, and where they are and how big
//! they look, for labelling them.

use crate::grid_layout::ConfigError;

/// Id of a node that belongs to no cluster.
pub const NO_CLUSTER: u32 = u32::MAX;
/// Most clusters one layout holds.
pub const MAX_CLUSTERS: usize = 65_536;
/// Largest cluster strength accepted.
pub const MAX_CLUSTER_STRENGTH: f32 = 1_000.0;

/// Check the clusters given to a layout of `nodes` nodes: `ids` has one entry per
/// node, `fixed` one place per cluster (`NaN` for none) or nothing. A place has
/// `D` coordinates.
pub fn check_clusters<const D: usize>(
    nodes: usize,
    ids: &[u32],
    count: usize,
    fixed: &[[f32; D]],
    strength: f32,
) -> Result<(), ConfigError> {
    if ids.is_empty() {
        return Ok(());
    }
    let bad = |message: String| Err(ConfigError(message));
    if ids.len() != nodes {
        return bad(format!(
            "clusters need one entry per node ({} expected, got {})",
            nodes,
            ids.len()
        ));
    }
    if count == 0 || count > MAX_CLUSTERS {
        return bad(format!(
            "there can be 1 to {MAX_CLUSTERS} clusters, not {count}"
        ));
    }
    if let Some(&id) = ids
        .iter()
        .find(|&&id| id != NO_CLUSTER && id as usize >= count)
    {
        return bad(format!("cluster {id} is out of range ({count} clusters)"));
    }
    if !fixed.is_empty() && fixed.len() != count {
        return bad(format!(
            "cluster places need one entry per cluster ({count} expected, got {})",
            fixed.len()
        ));
    }
    if fixed.iter().flatten().any(|v| v.is_infinite())
        || fixed
            .iter()
            .any(|p| p.iter().any(|v| v.is_nan() != p[0].is_nan()))
    {
        return bad(format!(
            "a cluster place is {D} finite numbers, or all NaN for none"
        ));
    }
    if !strength.is_finite() || !(0.0..=MAX_CLUSTER_STRENGTH).contains(&strength) {
        return bad(format!(
            "cluster strength must be from 0 to {MAX_CLUSTER_STRENGTH}"
        ));
    }
    Ok(())
}

/// A cluster as it is laid out now.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClusterStat {
    /// Mean position of its nodes.
    pub centre: [f32; 2],
    /// Root of the mean squared distance of its nodes to the centre.
    pub radius: f32,
    pub nodes: u32,
}

/// One entry per cluster id `0..count`; a cluster without nodes has `nodes` 0.
/// Ids that are not below `count` (including [`NO_CLUSTER`]) are skipped, and so
/// are positions that are no numbers: nodes that are not on screen.
pub fn cluster_stats(positions: &[[f32; 2]], ids: &[u32], count: usize) -> Vec<ClusterStat> {
    // f64 sums: a million nodes of a large coordinate must not lose the mean.
    let mut sums = vec![([0.0f64; 2], [0.0f64; 2], 0u32); count];
    for (p, &id) in positions.iter().zip(ids) {
        let Some((sum, squares, n)) = sums.get_mut(id as usize) else {
            continue;
        };
        if !(p[0].is_finite() && p[1].is_finite()) {
            continue;
        }
        let (x, y) = (f64::from(p[0]), f64::from(p[1]));
        *sum = [sum[0] + x, sum[1] + y];
        *squares = [squares[0] + x * x, squares[1] + y * y];
        *n += 1;
    }
    sums.into_iter()
        .map(|(sum, squares, n)| {
            if n == 0 {
                return ClusterStat {
                    centre: [0.0; 2],
                    radius: 0.0,
                    nodes: 0,
                };
            }
            let n_f = f64::from(n);
            let mean = [sum[0] / n_f, sum[1] / n_f];
            let variance =
                (squares[0] / n_f - mean[0] * mean[0]) + (squares[1] / n_f - mean[1] * mean[1]);
            ClusterStat {
                centre: [mean[0] as f32, mean[1] as f32],
                radius: variance.max(0.0).sqrt() as f32,
                nodes: n,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centre_radius_and_unclustered_nodes() {
        let p = [
            [0.0, 0.0],
            [10.0, 0.0],
            [100.0, 100.0],
            [5.0, 5.0],
            [7.0, 7.0],
        ];
        let ids = [0, 0, 1, NO_CLUSTER, 7];
        let stats = cluster_stats(&p, &ids, 3);
        assert_eq!(stats[0].centre, [5.0, 0.0]);
        assert_eq!((stats[0].radius, stats[0].nodes), (5.0, 2));
        assert_eq!((stats[1].centre, stats[1].radius), ([100.0, 100.0], 0.0));
        assert_eq!(stats[2].nodes, 0, "a cluster nobody is in");
    }

    #[test]
    fn far_from_the_origin_the_radius_is_still_right() {
        let p = [[1.0e6, 1.0e6], [1.0e6 + 2.0, 1.0e6]];
        let stats = cluster_stats(&p, &[0, 0], 1);
        assert!((stats[0].radius - 1.0).abs() < 0.01, "{}", stats[0].radius);
    }
}
