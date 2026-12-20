//! Adding and removing nodes and links of a graph. Pure bookkeeping: which
//! items stay, what their new indices are, and where new nodes start.

use std::fmt;

/// In an index map: the item was removed.
pub const REMOVED: u32 = u32::MAX;

/// What to change. All indices are those the graph has *before* the change;
/// the k-th added node is `node_count + k` in `add_edges`.
#[derive(Debug, Clone, Default)]
pub struct GraphChange<'a> {
    pub add_nodes: usize,
    pub add_edges: &'a [[u32; 2]],
    pub remove_nodes: &'a [u32],
    pub remove_edges: &'a [u32],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChangeError {
    NodeOutOfRange { index: u32, len: usize },
    EdgeOutOfRange { index: u32, len: usize },
    LinkToRemovedNode { link: usize, node: u32 },
    TooLarge,
}

impl fmt::Display for ChangeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ChangeError::NodeOutOfRange { index, len } => {
                write!(f, "node {index} is out of range ({len} nodes)")
            }
            ChangeError::EdgeOutOfRange { index, len } => {
                write!(f, "link {index} is out of range ({len} links)")
            }
            ChangeError::LinkToRemovedNode { link, node } => {
                write!(f, "added link {link} joins node {node}, which is removed")
            }
            ChangeError::TooLarge => write!(f, "the graph would be too large"),
        }
    }
}

impl std::error::Error for ChangeError {}

/// The graph after a change. Kept items keep their order and come first;
/// added ones follow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangePlan {
    /// New index of every old node, or [`REMOVED`].
    pub node_map: Vec<u32>,
    /// New index of every old link, or [`REMOVED`].
    pub edge_map: Vec<u32>,
    pub kept_nodes: usize,
    pub kept_edges: usize,
    pub node_count: usize,
    /// All links of the new graph, with new node indices.
    pub edges: Vec<[u32; 2]>,
}

/// Work out the new graph. Removing a node removes its links. Removing the
/// same item twice is the same as once.
pub fn plan_change(
    node_count: usize,
    edges: &[[u32; 2]],
    change: &GraphChange,
) -> Result<ChangePlan, ChangeError> {
    let total = node_count
        .checked_add(change.add_nodes)
        .filter(|&t| t < REMOVED as usize)
        .ok_or(ChangeError::TooLarge)?;

    let mut gone = vec![false; node_count];
    for &index in change.remove_nodes {
        *gone
            .get_mut(index as usize)
            .ok_or(ChangeError::NodeOutOfRange {
                index,
                len: node_count,
            })? = true;
    }
    let mut cut = vec![false; edges.len()];
    for &index in change.remove_edges {
        *cut.get_mut(index as usize)
            .ok_or(ChangeError::EdgeOutOfRange {
                index,
                len: edges.len(),
            })? = true;
    }

    let mut next = 0u32;
    let node_map: Vec<u32> = gone
        .iter()
        .map(|&removed| {
            if removed {
                REMOVED
            } else {
                next += 1;
                next - 1
            }
        })
        .collect();
    let kept_nodes = next as usize;
    // Index before the change (added nodes included) to index after it.
    let renumber = |node: u32| -> u32 {
        match node_map.get(node as usize) {
            Some(&new) => new,
            None => (kept_nodes + node as usize - node_count) as u32,
        }
    };

    let mut new_edges = Vec::with_capacity(edges.len() + change.add_edges.len());
    let mut edge_map = vec![REMOVED; edges.len()];
    for (i, &[a, b]) in edges.iter().enumerate() {
        let (a, b) = (renumber(a), renumber(b));
        if !cut[i] && a != REMOVED && b != REMOVED {
            edge_map[i] = new_edges.len() as u32;
            new_edges.push([a, b]);
        }
    }
    let kept_edges = new_edges.len();
    for (link, ends) in change.add_edges.iter().enumerate() {
        let mut new = [0u32; 2];
        for (slot, &node) in new.iter_mut().zip(ends) {
            if node as usize >= total {
                return Err(ChangeError::NodeOutOfRange {
                    index: node,
                    len: total,
                });
            }
            *slot = renumber(node);
            if *slot == REMOVED {
                return Err(ChangeError::LinkToRemovedNode { link, node });
            }
        }
        new_edges.push(new);
    }

    Ok(ChangePlan {
        node_count: kept_nodes + change.add_nodes,
        node_map,
        edge_map,
        kept_nodes,
        kept_edges,
        edges: new_edges,
    })
}

/// Move per-item values to their new places: kept ones keep their value, the
/// rest of the `len` items get `added(index)`.
pub fn carry<T: Clone>(
    old: &[T],
    map: &[u32],
    len: usize,
    mut added: impl FnMut(usize) -> T,
) -> Vec<T> {
    let mut out = Vec::with_capacity(len);
    for (value, &new) in old.iter().zip(map) {
        if new != REMOVED {
            out.push(value.clone());
        }
    }
    for i in out.len()..len {
        out.push(added(i));
    }
    out
}

/// Runs `(old_start, new_start, length)` of kept items, for block copies.
pub fn kept_runs(map: &[u32]) -> Vec<(usize, usize, usize)> {
    let mut runs: Vec<(usize, usize, usize)> = Vec::new();
    for (old, &new) in map.iter().enumerate() {
        if new == REMOVED {
            continue;
        }
        match runs.last_mut() {
            Some((start, _, len)) if *start + *len == old => *len += 1,
            _ => runs.push((old, new as usize, 1)),
        }
    }
    runs
}

/// Give added nodes (those from `first_new` on) a starting place: in the middle
/// of the neighbours that already have one, else in the middle of the graph.
/// Each is set off by up to `spread` so that none lie on top of each other.
pub fn place_added(positions: &mut [[f32; 2]], first_new: usize, edges: &[[u32; 2]], spread: f32) {
    let added = positions.len().saturating_sub(first_new);
    if added == 0 {
        return;
    }
    let mut middle = [0.0f64; 2];
    for p in &positions[..first_new] {
        middle = [middle[0] + f64::from(p[0]), middle[1] + f64::from(p[1])];
    }
    let n = first_new.max(1) as f64;
    let middle = [(middle[0] / n) as f32, (middle[1] / n) as f32];

    // Sum of the neighbours that have a place before each added node gets one.
    let mut sums = vec![([0.0f32; 2], 0u32); added];
    let mut waiting: Vec<(usize, usize)> = Vec::new();
    for &[a, b] in edges {
        let (lo, hi) = (a.min(b) as usize, a.max(b) as usize);
        if lo == hi || hi < first_new || hi >= positions.len() {
            continue;
        }
        if lo < first_new {
            let (sum, count) = &mut sums[hi - first_new];
            *sum = [sum[0] + positions[lo][0], sum[1] + positions[lo][1]];
            *count += 1;
        } else {
            waiting.push((hi, lo));
        }
    }
    waiting.sort_unstable();
    let mut next = 0;
    for i in first_new..positions.len() {
        let (mut sum, mut count) = sums[i - first_new];
        while next < waiting.len() && waiting[next].0 == i {
            let other = positions[waiting[next].1];
            sum = [sum[0] + other[0], sum[1] + other[1]];
            count += 1;
            next += 1;
        }
        let base = if count > 0 {
            [sum[0] / count as f32, sum[1] / count as f32]
        } else {
            middle
        };
        // Golden-angle spiral: deterministic, and no two offsets coincide.
        let k = (i - first_new) as f32;
        let angle = k * 2.399_963;
        let radius = spread * (0.5 + 0.5 * (k + 1.0).sqrt().fract());
        positions[i] = [
            base[0] + radius * angle.cos(),
            base[1] + radius * angle.sin(),
        ];
    }
}

#[cfg(test)]
#[path = "update/tests.rs"]
mod tests;
