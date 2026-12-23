//! The numeric passes under the colour and size strategies: percentiles, scales,
//! palettes, degrees, link directions and the grouping of parallel links.

use super::{check_len, invalid, Aggregate, Color, StyleError};
use crate::graph::Graph;

/// The value at percentile `p` (0 to 100) of the finite entries, interpolated
/// between neighbours; `None` when there are none.
pub fn percentile(values: &[f32], p: f32) -> Option<f32> {
    let mut finite: Vec<f32> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if finite.is_empty() {
        return None;
    }
    finite.sort_unstable_by(f32::total_cmp);
    let pos = (p.clamp(0.0, 100.0) / 100.0) * (finite.len() - 1) as f32;
    let (lo, hi) = (pos.floor() as usize, pos.ceil() as usize);
    Some(finite[lo] + (finite[hi] - finite[lo]) * (pos - lo as f32))
}

/// The outlier bounds of the strategies that clamp by default, as quantiles.
pub const DEFAULT_QUANTILES: [f32; 2] = [0.05, 0.95];

/// The ends of a scale over the finite values: the smallest and the largest, or
/// the values at two quantiles (0..=1). `None` when nothing is finite.
pub fn extent(values: &[f32], quantiles: Option<[f32; 2]>) -> Option<[f32; 2]> {
    if let Some([low, high]) = quantiles {
        return Some([
            percentile(values, low * 100.0)?,
            percentile(values, high * 100.0)?,
        ]);
    }
    let finite = || values.iter().copied().filter(|v| v.is_finite());
    Some([
        finite().min_by(f32::total_cmp)?,
        finite().max_by(f32::total_cmp)?,
    ])
}

/// `sign(v) * ln(1 + |v|)`, the compression of large values.
pub fn symlog_of(v: f32) -> f32 {
    v.signum() * v.abs().ln_1p()
}

/// The value that [`symlog_of`] maps to `v`.
pub fn symlog_back(v: f32) -> f32 {
    v.signum() * v.abs().exp_m1()
}

/// Map values to 0..=1 (`NaN` stays `NaN`). `symlog` compresses large values
/// first, `clamp` cuts the outliers below the 5th and above the 95th percentile.
/// When every value is the same the result is 0.5.
pub fn normalise(values: &[f32], symlog: bool, clamp: bool) -> Vec<f32> {
    normalise_within(values, symlog, clamp.then_some(DEFAULT_QUANTILES))
}

/// [`normalise`] with chosen outlier bounds.
pub fn normalise_within(values: &[f32], symlog: bool, quantiles: Option<[f32; 2]>) -> Vec<f32> {
    let scaled: Vec<f32> = values
        .iter()
        .map(|&v| match (v.is_finite(), symlog) {
            (false, _) => f32::NAN,
            (true, true) => symlog_of(v),
            (true, false) => v,
        })
        .collect();
    let Some([lo, hi]) = extent(&scaled, quantiles) else {
        return vec![f32::NAN; values.len()];
    };
    scaled
        .iter()
        .map(|&v| {
            if !v.is_finite() {
                f32::NAN
            } else if hi <= lo {
                0.5
            } else {
                (v.clamp(lo, hi) - lo) / (hi - lo)
            }
        })
        .collect()
}

/// The colour at `t` (0..=1) along the palette, blended linearly in RGB.
pub fn sample_palette(palette: &[Color], t: f32) -> Color {
    let last = palette.len() - 1;
    let pos = t.clamp(0.0, 1.0) * last as f32;
    let i = (pos.floor() as usize).min(last);
    let j = (i + 1).min(last);
    let f = pos - i as f32;
    std::array::from_fn(|k| palette[i][k] + (palette[j][k] - palette[i][k]) * f)
}

/// Number of links (both directions, not counting self-loops) of every node.
pub fn degrees(graph: &Graph) -> Vec<f32> {
    (0..graph.node_count())
        .map(|i| graph.degree(i) as f32)
        .collect()
}

/// For every node: 0 source only, 1 both, 2 target only, `NaN` without links.
/// Self-loops do not count.
pub fn link_direction(graph: &Graph) -> Vec<f32> {
    let mut role = vec![0u8; graph.node_count()];
    for &[s, d] in graph.edges() {
        if s != d {
            role[s as usize] |= 1;
            role[d as usize] |= 2;
        }
    }
    role.iter()
        .map(|&r| match r {
            1 => 0.0,
            3 => 1.0,
            2 => 2.0,
            _ => f32::NAN,
        })
        .collect()
}

/// One number per edge: the sum, the average (of the finite values) or the
/// count over all edges between the same two nodes, in either direction.
/// `values` is required for `Sum` and `Average`; a group without a finite
/// value gives `NaN`.
///
/// Edges are first bucketed by their smaller node (a counting sort, linear in
/// nodes plus edges); a node has few links, so ordering each bucket by the
/// other node is cheap. Sorting all pairs instead was four times slower.
pub fn aggregate_parallel(
    edges: &[[u32; 2]],
    values: Option<&[f32]>,
    how: Aggregate,
) -> Result<Vec<f32>, StyleError> {
    if how != Aggregate::Count {
        let Some(v) = values else {
            return invalid("this strategy needs one value per link");
        };
        check_len("values", edges.len(), v.len())?;
    }
    let nodes = edges
        .iter()
        .flatten()
        .copied()
        .max()
        .map_or(0, |m| m as usize + 1);
    let mut start = vec![0u32; nodes + 1];
    for &[a, b] in edges {
        start[a.min(b) as usize + 1] += 1;
    }
    for i in 0..nodes {
        start[i + 1] += start[i];
    }
    let mut next = start.clone();
    let mut order = vec![0u32; edges.len()];
    for (i, &[a, b]) in edges.iter().enumerate() {
        let k = a.min(b) as usize;
        order[next[k] as usize] = i as u32;
        next[k] += 1;
    }
    let larger = |i: &u32| edges[*i as usize][0].max(edges[*i as usize][1]);
    let mut out = vec![f32::NAN; edges.len()];
    for node in 0..nodes {
        let bucket = &mut order[start[node] as usize..start[node + 1] as usize];
        bucket.sort_unstable_by_key(larger);
        let mut from = 0;
        while from < bucket.len() {
            let key = larger(&bucket[from]);
            let mut to = from + 1;
            while to < bucket.len() && larger(&bucket[to]) == key {
                to += 1;
            }
            let group = &bucket[from..to];
            let result = match (how, values) {
                (Aggregate::Count, _) => group.len() as f32,
                (_, Some(v)) => {
                    let (mut sum, mut seen) = (0.0f32, 0u32);
                    for &i in group {
                        let x = v[i as usize];
                        if x.is_finite() {
                            sum += x;
                            seen += 1;
                        }
                    }
                    match (how, seen) {
                        (_, 0) => f32::NAN,
                        (Aggregate::Sum, _) => sum,
                        _ => sum / seen as f32,
                    }
                }
                _ => f32::NAN,
            };
            for &i in group {
                out[i as usize] = result;
            }
            from = to;
        }
    }
    Ok(out)
}
