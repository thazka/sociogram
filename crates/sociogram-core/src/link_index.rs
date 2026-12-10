//! Grids over the links, so that finding the link under the pointer looks at
//! the few links near it instead of all of them. The answer is exactly that of
//! [`nearest_link`]: both measure with the same function and break ties the
//! same way.
//!
//! A link is entered in every cell its centre line passes through. Short links
//! go to a fine grid; a link that would need too many cells there goes to a grid
//! with cells 8 times as wide, and then to one 8 times wider again. What is
//! longer than that is kept in a short list that every search looks at. The
//! grids are only valid for the positions and the curve they were built from;
//! the owner rebuilds them when either changes.

use crate::links::{control_point, curve_point, link_gap, Curve, Slack};

/// Links that cross more cells than this move on to the next, coarser grid.
pub const MAX_CELLS_PER_LINK: usize = 24;
/// The finest grid is sized for about this many links in a cell.
const LINKS_PER_CELL: f32 = 2.0;
/// Cells along a side of a grid, at most.
const MAX_SIDE: u32 = 4096;
/// Each grid has cells this many times as wide as the one before.
const COARSEN: f32 = 8.0;
const LEVELS: usize = 3;

/// One grid: the entries of cell `c` are `items[starts[c]..starts[c + 1]]`.
struct Level {
    cell: f32,
    cols: u32,
    rows: u32,
    starts: Vec<u32>,
    items: Vec<u32>,
}

pub struct LinkIndex {
    origin: [f32; 2],
    levels: Vec<Level>,
    /// Links too long for every grid.
    long: Vec<u32>,
    curve: Option<Curve>,
}

fn finite(p: [f32; 2]) -> bool {
    p[0].is_finite() && p[1].is_finite()
}

/// The points of the centre line of a link, to walk through a grid.
fn polyline(a: [f32; 2], b: [f32; 2], curve: Option<Curve>) -> Vec<[f32; 2]> {
    match curve {
        None => vec![a, b],
        Some(c) => {
            let control = control_point(a, b, c.distance);
            let n = c.segments.max(1);
            (0..=n)
                .map(|i| curve_point(a, control, b, c.weight, i as f32 / n as f32))
                .collect()
        }
    }
}

impl Level {
    fn new(extent: [f32; 2], cell: f32) -> Level {
        let cols = ((extent[0] / cell).floor() as u32 + 1).min(MAX_SIDE);
        let rows = ((extent[1] / cell).floor() as u32 + 1).min(MAX_SIDE);
        Level {
            cell,
            cols,
            rows,
            starts: Vec::new(),
            items: Vec::new(),
        }
    }

    /// The column and row of a point, clamped into the grid.
    fn cell_of(&self, origin: [f32; 2], p: [f32; 2]) -> (i64, i64) {
        let col = ((p[0] - origin[0]) / self.cell).floor() as i64;
        let row = ((p[1] - origin[1]) / self.cell).floor() as i64;
        (
            col.clamp(0, i64::from(self.cols) - 1),
            row.clamp(0, i64::from(self.rows) - 1),
        )
    }

    /// How many cells the line through these points passes through, at most:
    /// every step of the walk enters one new cell.
    fn cells_along(&self, origin: [f32; 2], points: &[[f32; 2]]) -> usize {
        let mut total = 1;
        for pair in points.windows(2) {
            let (c0, r0) = self.cell_of(origin, pair[0]);
            let (c1, r1) = self.cell_of(origin, pair[1]);
            total += ((c1 - c0).abs() + (r1 - r0).abs()) as usize;
        }
        total
    }

    /// Add every cell the segment from `a` to `b` passes through.
    fn trace(&self, origin: [f32; 2], a: [f32; 2], b: [f32; 2], out: &mut Vec<u32>) {
        let (c0, r0) = self.cell_of(origin, a);
        let (c1, r1) = self.cell_of(origin, b);
        let (mut col, mut row) = (c0, r0);
        let cols = i64::from(self.cols);
        out.push((row * cols + col) as u32);
        if (c0, r0) == (c1, r1) {
            return;
        }
        // Walk from cell to cell along the segment, always into the neighbour
        // the segment leaves through first.
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let step = (dx.signum() as i64, dy.signum() as i64);
        let cell = f64::from(self.cell);
        let first = |c: i64, s: i64, origin: f32, from: f32, d: f32| {
            if s == 0 || d == 0.0 {
                f64::INFINITY
            } else {
                let edge = f64::from(origin) + (c + i64::from(s > 0)) as f64 * cell;
                (edge - f64::from(from)) / f64::from(d)
            }
        };
        let per = |d: f32| {
            if d == 0.0 {
                f64::INFINITY
            } else {
                cell / f64::from(d.abs())
            }
        };
        let mut t_x = first(col, step.0, origin[0], a[0], dx);
        let mut t_y = first(row, step.1, origin[1], a[1], dy);
        let (d_x, d_y) = (per(dx), per(dy));
        let limit = (c1 - c0).abs() + (r1 - r0).abs() + 2;
        for _ in 0..limit {
            if (col, row) == (c1, r1) {
                break;
            }
            if t_x < t_y {
                col += step.0;
                t_x += d_x;
            } else {
                row += step.1;
                t_y += d_y;
            }
            let inside = (
                col.clamp(0, cols - 1),
                row.clamp(0, i64::from(self.rows) - 1),
            );
            out.push((inside.1 * cols + inside.0) as u32);
        }
    }
}

impl LinkIndex {
    /// The grids for these links, or `None` when there is nothing to find.
    pub fn build(positions: &[[f32; 2]], edges: &[[u32; 2]], curve: Option<Curve>) -> Option<Self> {
        Self::build_with(positions, edges, curve, MAX_CELLS_PER_LINK)
    }

    pub(crate) fn build_with(
        positions: &[[f32; 2]],
        edges: &[[u32; 2]],
        curve: Option<Curve>,
        max_cells: usize,
    ) -> Option<Self> {
        let ends = |k: usize| -> Option<([f32; 2], [f32; 2])> {
            let &[s, t] = edges.get(k)?;
            let (&a, &b) = (positions.get(s as usize)?, positions.get(t as usize)?);
            (s != t && finite(a) && finite(b)).then_some((a, b))
        };
        // The box of everything that is drawn.
        let (mut lo, mut hi) = ([f32::INFINITY; 2], [f32::NEG_INFINITY; 2]);
        let mut remaining: Vec<u32> = Vec::new();
        for k in 0..edges.len() {
            let Some((a, b)) = ends(k) else { continue };
            remaining.push(k as u32);
            let control = curve.map(|c| control_point(a, b, c.distance));
            for p in [Some(a), Some(b), control].into_iter().flatten() {
                for i in 0..2 {
                    lo[i] = lo[i].min(p[i]);
                    hi[i] = hi[i].max(p[i]);
                }
            }
        }
        if remaining.is_empty() || !finite(lo) || !finite(hi) {
            return None;
        }
        let extent = [(hi[0] - lo[0]).max(1e-3), (hi[1] - lo[1]).max(1e-3)];
        let wanted = (extent[0] * extent[1] / (remaining.len() as f32 / LINKS_PER_CELL)).sqrt();
        let finest = wanted
            .max(extent[0].max(extent[1]) / (MAX_SIDE - 1) as f32)
            .max(1e-3);

        let mut levels = Vec::with_capacity(LEVELS);
        let mut cells: Vec<u32> = Vec::new();
        for level in 0..LEVELS {
            if remaining.is_empty() {
                break;
            }
            let mut grid = Level::new(extent, finest * COARSEN.powi(level as i32));
            // Links that fit this grid are entered; the others move on.
            let mut pairs: Vec<(u32, u32)> = Vec::new();
            let mut longer: Vec<u32> = Vec::new();
            for &k in &remaining {
                let (a, b) = ends(k as usize).expect("checked above");
                // A straight link needs no list of points; a curve does.
                let straight = [a, b];
                let curved;
                let points: &[[f32; 2]] = match curve {
                    None => &straight,
                    Some(_) => {
                        curved = polyline(a, b, curve);
                        &curved
                    }
                };
                if grid.cells_along(lo, points) > max_cells {
                    longer.push(k);
                    continue;
                }
                cells.clear();
                for pair in points.windows(2) {
                    grid.trace(lo, pair[0], pair[1], &mut cells);
                }
                cells.sort_unstable();
                cells.dedup();
                pairs.extend(cells.iter().map(|&c| (c, k)));
            }
            // Counting sort of the (cell, link) pairs into one list per cell.
            let count = grid.cols as usize * grid.rows as usize;
            let mut starts = vec![0u32; count + 1];
            for &(c, _) in &pairs {
                starts[c as usize + 1] += 1;
            }
            for c in 0..count {
                starts[c + 1] += starts[c];
            }
            let mut next = starts.clone();
            let mut items = vec![0u32; pairs.len()];
            for &(c, k) in &pairs {
                items[next[c as usize] as usize] = k;
                next[c as usize] += 1;
            }
            grid.starts = starts;
            grid.items = items;
            levels.push(grid);
            remaining = longer;
        }
        Some(LinkIndex {
            origin: lo,
            levels,
            long: remaining,
            curve,
        })
    }

    /// Whether this index was built for `curve` (it must be rebuilt otherwise).
    pub fn is_for(&self, curve: Option<Curve>) -> bool {
        self.curve == curve
    }

    /// The same answer as [`crate::links::nearest_link`] for the positions and
    /// the curve the index was built from.
    pub fn nearest(
        &self,
        positions: &[[f32; 2]],
        edges: &[[u32; 2]],
        p: [f32; 2],
        max_dist: f32,
        slack: Option<Slack<'_>>,
    ) -> Option<usize> {
        let max_half = slack.map_or(0.0, |s| s.max_width * s.world_per_width);
        let mut best: Option<usize> = None;
        let mut best_gap = max_dist;
        let mut consider = |k: u32| {
            if let Some(gap) =
                link_gap(positions, edges, k as usize, p, best_gap, slack, self.curve)
            {
                // The same tie break as the scan, whatever the order of the cells.
                if gap < best_gap || (gap == best_gap && best.is_none_or(|b| k as usize > b)) {
                    best_gap = gap;
                    best = Some(k as usize);
                }
            }
        };
        for grid in &self.levels {
            // One cell more on every side: the nearest point of a link can sit
            // just across a cell border from where the walk entered it.
            let reach = max_dist + max_half + grid.cell;
            let (c_lo, r_lo) = grid.cell_of(self.origin, [p[0] - reach, p[1] - reach]);
            let (c_hi, r_hi) = grid.cell_of(self.origin, [p[0] + reach, p[1] + reach]);
            for row in r_lo..=r_hi {
                let base = (row * i64::from(grid.cols)) as usize;
                let (from, to) = (
                    grid.starts[base + c_lo as usize],
                    grid.starts[base + c_hi as usize + 1],
                );
                grid.items[from as usize..to as usize]
                    .iter()
                    .for_each(|&k| consider(k));
            }
        }
        self.long.iter().for_each(|&k| consider(k));
        best
    }

    /// How many links each grid holds, and how many are in the list scanned every time.
    #[cfg(test)]
    pub(crate) fn sizes(&self) -> (Vec<usize>, usize) {
        (
            self.levels.iter().map(|l| l.items.len()).collect(),
            self.long.len(),
        )
    }
}

#[cfg(test)]
mod tests;
