//! Which node labels to show. Pure logic over positions, weights and a camera,
//! so it is tested without a GPU or a browser. The caller measures text and
//! removes labels that overlap; this only decides priority and visibility.

use crate::camera::Camera;
use std::cmp::Ordering;

/// What to show. Counts are upper limits.
#[derive(Debug, Clone, Default)]
pub struct LabelRequest<'a> {
    /// Nodes that are labelled whenever they are on screen: fixed ids, the hovered
    /// and the focused node. Earlier entries have priority.
    pub forced: &'a [u32],
    /// The heaviest nodes on screen.
    pub top_n: usize,
    /// Extra labels spread evenly over the screen (the heaviest node of each cell).
    pub dynamic_count: usize,
    /// While a selection is active: most selected nodes labelled.
    pub selected_max: usize,
    /// While a selection is active: also label nodes outside it (dimmed).
    pub show_unselected: bool,
}

/// A label to draw: the node, its position in drawing-buffer pixels, and whether
/// it is outside an active selection (drawn dimmed).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LabelPick {
    pub index: u32,
    pub x: f32,
    pub y: f32,
    pub dimmed: bool,
}

/// Highest weight first, lower index on a tie, and a weight that is not a
/// number sorts last, so the result never depends on the input order.
fn by_priority(a: &(u32, f32), b: &(u32, f32)) -> Ordering {
    let key = |w: f32| if w.is_nan() { f32::NEG_INFINITY } else { w };
    key(b.1).total_cmp(&key(a.1)).then(a.0.cmp(&b.0))
}

/// The `n` highest priority entries, in priority order.
fn heaviest(mut nodes: Vec<(u32, f32)>, n: usize) -> Vec<(u32, f32)> {
    if n == 0 {
        return Vec::new();
    }
    if nodes.len() > n {
        nodes.select_nth_unstable_by(n - 1, by_priority);
        nodes.truncate(n);
    }
    nodes.sort_unstable_by(by_priority);
    nodes
}

/// The labels chosen so far, in priority order.
struct Picker<'a> {
    out: Vec<LabelPick>,
    /// One flag per node.
    taken: Vec<bool>,
    selected: Option<&'a [bool]>,
}

impl Picker<'_> {
    fn is_selected(&self, i: usize) -> bool {
        self.selected
            .is_none_or(|flags| flags.get(i).copied().unwrap_or(false))
    }

    fn push(&mut self, i: u32, s: [f32; 2]) {
        if !std::mem::replace(&mut self.taken[i as usize], true) {
            let dimmed = !self.is_selected(i as usize);
            self.out.push(LabelPick {
                index: i,
                x: s[0],
                y: s[1],
                dimmed,
            });
        }
    }

    /// Add these nodes (positions from `screen`), skipping ones already chosen.
    fn take(&mut self, list: Vec<(u32, f32)>, screen: &impl Fn(u32) -> Option<[f32; 2]>) {
        for (i, _) in list {
            if let Some(s) = screen(i) {
                self.push(i, s);
            }
        }
    }

    fn without_taken(&self, list: Vec<(u32, f32)>) -> Vec<(u32, f32)> {
        list.into_iter()
            .filter(|&(i, _)| !self.taken[i as usize])
            .collect()
    }
}

/// Choose labels, in priority order. `weights` has one entry per position.
/// `selected` is `Some` while a selection is active (one flag per node).
/// Nodes outside the viewport and positions that are not finite are never chosen.
pub fn choose_labels(
    positions: &[[f32; 2]],
    weights: &[f32],
    selected: Option<&[bool]>,
    camera: &Camera,
    request: &LabelRequest<'_>,
) -> Vec<LabelPick> {
    let n = positions.len().min(weights.len());
    let (width, height) = (camera.viewport[0], camera.viewport[1]);
    let screen = |i: u32| -> Option<[f32; 2]> {
        let p = *positions.get(i as usize)?;
        if !p[0].is_finite() || !p[1].is_finite() {
            return None;
        }
        let s = camera.world_to_screen(p);
        (s[0] >= 0.0 && s[0] <= width && s[1] >= 0.0 && s[1] <= height).then_some(s)
    };
    let mut picker = Picker {
        out: Vec::new(),
        taken: vec![false; n],
        selected,
    };

    for &f in request.forced {
        if (f as usize) < n {
            if let Some(s) = screen(f) {
                picker.push(f, s);
            }
        }
    }

    // Everything on screen, once: (index, weight).
    let visible: Vec<(u32, f32)> = (0..n as u32)
        .filter(|&i| screen(i).is_some())
        .map(|i| (i, weights[i as usize]))
        .collect();

    let (group, spread_too) = if selected.is_some() {
        let (inside, outside): (Vec<_>, Vec<_>) = visible
            .into_iter()
            .partition(|&(i, _)| picker.is_selected(i as usize));
        picker.take(heaviest(inside, request.selected_max), &screen);
        (outside, request.show_unselected)
    } else {
        (visible, true)
    };
    if spread_too {
        picker.take(heaviest(group.clone(), request.top_n), &screen);
        let rest = picker.without_taken(group);
        picker.take(
            spread_evenly(rest, &screen, camera, request.dynamic_count),
            &screen,
        );
    }
    picker.out
}

/// The heaviest node of each cell of a grid sized for about `count` cells,
/// heaviest cells first, at most `count`.
fn spread_evenly(
    nodes: Vec<(u32, f32)>,
    screen: &impl Fn(u32) -> Option<[f32; 2]>,
    camera: &Camera,
    count: usize,
) -> Vec<(u32, f32)> {
    if count == 0 || nodes.is_empty() {
        return Vec::new();
    }
    let cell = ((camera.viewport[0] * camera.viewport[1]) / count as f32)
        .sqrt()
        .max(1.0);
    // Positions are on the screen, borders included.
    let columns = (camera.viewport[0] / cell) as usize + 1;
    let rows = (camera.viewport[1] / cell) as usize + 1;
    let mut best: Vec<Option<(u32, f32)>> = vec![None; columns * rows];
    for entry in nodes {
        let Some(s) = screen(entry.0) else {
            continue;
        };
        let at = &mut best[(s[1] / cell) as usize * columns + (s[0] / cell) as usize];
        if at.is_none_or(|b| by_priority(&entry, &b) == Ordering::Less) {
            *at = Some(entry);
        }
    }
    heaviest(best.into_iter().flatten().collect(), count)
}

#[cfg(test)]
mod tests;
