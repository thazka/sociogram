use crate::graph::Graph;
use crate::layout::LayoutConfig;
use core::fmt;

/// Fixed-point scale for the per-cell center-of-mass accumulation (12 bits of
/// sub-cell precision). Integer sums are order independent, which makes the
/// GPU accumulation deterministic and lets the CPU reproduce it exactly.
pub const FIXED_SCALE: f32 = 4096.0;

/// Distances below this are clamped when computing repulsion strength.
const MIN_DIST2: f32 = 1.0;

pub const MIN_GRID_DIM: u32 = 4;
pub const MAX_GRID_DIM: u32 = 256;

#[derive(Debug, Clone, PartialEq)]
pub struct ConfigError(pub String);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid layout config: {}", self.0)
    }
}

impl std::error::Error for ConfigError {}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GridLayoutConfig {
    pub base: LayoutConfig,
    /// Cells per axis of the finest repulsion grid. Must be a power of two in
    /// `MIN_GRID_DIM..=MAX_GRID_DIM`. Coarser levels halve this down to 4.
    pub grid_dim: u32,
    /// Half the side of the square layout space; positions are clamped to
    /// `[-space_half, space_half]` on both axes.
    pub space_half: f32,
}

impl Default for GridLayoutConfig {
    fn default() -> Self {
        GridLayoutConfig {
            base: LayoutConfig::default(),
            grid_dim: 128,
            space_half: 1024.0,
        }
    }
}

impl GridLayoutConfig {
    pub fn validate(&self) -> Result<(), ConfigError> {
        let g = self.grid_dim;
        if !g.is_power_of_two() || !(MIN_GRID_DIM..=MAX_GRID_DIM).contains(&g) {
            return Err(ConfigError(format!(
                "grid_dim must be a power of two in {MIN_GRID_DIM}..={MAX_GRID_DIM}, got {g}"
            )));
        }
        if !(self.space_half.is_finite() && self.space_half > 0.0) {
            return Err(ConfigError(
                "space_half must be a positive finite number".into(),
            ));
        }
        self.base.validate()?;
        Ok(())
    }
}

/// Number of grid levels: dims `grid_dim, grid_dim/2, ..., 4`.
pub fn level_count(grid_dim: u32) -> u32 {
    grid_dim.trailing_zeros() - 1
}

/// Total cells over all levels (finest level first).
pub fn total_cells(grid_dim: u32) -> usize {
    (0..level_count(grid_dim))
        .map(|l| {
            let d = (grid_dim >> l) as usize;
            d * d
        })
        .sum()
}

/// Visit every cell a node in finest cell `c0` interacts with, in a fixed
/// order, as rows of neighbouring cells `(level, y, x range)`. Together with the
/// node's own cell (visited once at level 0) the visited cells partition all
/// nodes exactly once:
///
/// * level 0: the 6x6 block of cells whose parents neighbor the node's parent
///   (this contains the 3x3 near field),
/// * levels 1.. below the top: the same block, minus cells that touch the
///   node's own cell at that level (those are covered by finer levels),
/// * top level: every cell not touching the node's own cell.
///
/// This is a fixed-grid Barnes-Hut style approximation: about 150 cells per
/// node instead of one per node. The shader implements the same traversal.
pub fn visit_interactions(
    grid_dim: u32,
    c0: [i32; 2],
    mut f: impl FnMut(u32, usize, std::ops::Range<usize>),
) {
    let levels = level_count(grid_dim);
    for level in 0..levels {
        let d = (grid_dim >> level) as i32;
        let c = [c0[0] >> level, c0[1] >> level];
        let top = level == levels - 1;
        // The ends are exclusive.
        let (mut x_lo, mut x_hi, mut y_lo, mut y_hi) = (0, d, 0, d);
        if !top {
            let px = c[0] >> 1;
            let py = c[1] >> 1;
            x_lo = (2 * (px - 1)).max(0);
            x_hi = (2 * (px + 1) + 2).min(d);
            y_lo = (2 * (py - 1)).max(0);
            y_hi = (2 * (py + 1) + 2).min(d);
        }
        for y in y_lo..y_hi {
            let mut row = |from: i32, to: i32| {
                if from < to {
                    f(level, y as usize, from as usize..to as usize);
                }
            };
            if level != 0 && (y - c[1]).abs() <= 1 {
                row(x_lo, c[0] - 1);
                row(c[0] + 2, x_hi);
            } else {
                row(x_lo, x_hi);
            }
        }
    }
}

/// Finest-level cell coordinates and the continuous coordinates `u0` in
/// finest-cell units.
fn locate0(p: [f32; 2], cfg: &GridLayoutConfig) -> ([i32; 2], [f32; 2]) {
    let g = cfg.grid_dim as f32;
    let cell_size = 2.0 * cfg.space_half / g;
    let mut c0 = [0i32; 2];
    let mut u0 = [0f32; 2];
    for k in 0..2 {
        u0[k] = (p[k] + cfg.space_half) / cell_size;
        c0[k] = u0[k].floor().clamp(0.0, g - 1.0) as i32;
    }
    (c0, u0)
}

/// Fixed-point in-cell offset of a node at `level`. Coarse cell coordinates
/// are derived from the finest ones by shifting, never recomputed from floats,
/// so a node is always in exactly the cell the traversal thinks it is in.
fn level_fixed(c0: [i32; 2], u0: [f32; 2], level: u32) -> [i32; 2] {
    let scale = (1u32 << level) as f32;
    let mut fixed = [0i32; 2];
    for k in 0..2 {
        let c = (c0[k] >> level) as f32;
        let f = (u0[k] / scale - c).clamp(0.0, 1.0);
        fixed[k] = (f * FIXED_SCALE) as i32;
    }
    fixed
}

/// The nodes of a cell, as one body.
#[derive(Clone, Copy)]
struct Centre {
    at: [f32; 2],
    nodes: f32,
}

impl Centre {
    /// From the sums of the cell at `x, y` of a level with `d` cells a side.
    fn of(cell: [i32; 3], [x, y]: [usize; 2], d: usize, half: f32) -> Self {
        if cell[0] == 0 {
            let at = [0.0; 2];
            return Centre { at, nodes: 0.0 };
        }
        let cell_size = 2.0 * half / d as f32;
        let nodes = cell[0] as f32;
        let fc = nodes * FIXED_SCALE;
        Centre {
            at: [
                (x as f32 + cell[1] as f32 / fc) * cell_size - half,
                (y as f32 + cell[2] as f32 / fc) * cell_size - half,
            ],
            nodes,
        }
    }
}

fn level_start(grid_dim: u32, level: u32) -> usize {
    (0..level)
        .map(|l| {
            let d = (grid_dim >> l) as usize;
            d * d
        })
        .sum()
}

/// The layout on the CPU: same algorithm, same traversal order and the same
/// fixed-point accumulation as the GPU shader. It runs graphs in browsers
/// without WebGPU and checks the shader in tests.
#[derive(Debug, Clone)]
pub struct GridLayout {
    positions: Vec<[f32; 2]>,
    velocities: Vec<[f32; 2]>,
    alpha: f32,
    config: GridLayoutConfig,
    /// Pinned nodes ignore the forces.
    pinned: Vec<bool>,
    held: Option<Hold>,
    clusters: Option<Clusters>,
    collision: Option<Collision>,
    steps: u32,
}

impl GridLayout {
    pub fn new(graph: &Graph, config: GridLayoutConfig) -> Result<Self, ConfigError> {
        config.validate()?;
        Ok(GridLayout {
            positions: graph.positions().to_vec(),
            velocities: vec![[0.0; 2]; graph.node_count()],
            alpha: 1.0,
            config,
            pinned: vec![false; graph.node_count()],
            held: None,
            clusters: None,
            collision: None,
            steps: 0,
        })
    }

    pub fn positions(&self) -> &[[f32; 2]] {
        &self.positions
    }

    /// `[count, sum_x, sum_y]` per cell over all levels.
    fn accumulate(&self, old: &[[f32; 2]]) -> Vec<[i32; 3]> {
        let cfg = &self.config;
        let levels = level_count(cfg.grid_dim);
        let mut cells = vec![[0i32; 3]; total_cells(cfg.grid_dim)];
        for p in old {
            let (c0, u0) = locate0(*p, cfg);
            for level in 0..levels {
                let d = (cfg.grid_dim >> level) as usize;
                let (cx, cy) = ((c0[0] >> level) as usize, (c0[1] >> level) as usize);
                let fixed = level_fixed(c0, u0, level);
                let cell = &mut cells[level_start(cfg.grid_dim, level) + cy * d + cx];
                cell[0] += 1;
                cell[1] += fixed[0];
                cell[2] += fixed[1];
            }
        }
        cells
    }

    /// Run one iteration. `graph` is the one the layout was made for.
    pub fn step(&mut self, graph: &Graph) {
        let cfg = self.config;
        let c = cfg.base;
        let a = self.alpha;
        let half = cfg.space_half;
        let old = self.positions.clone();
        self.collide(&old);
        let cells = self.accumulate(&old);
        let starts: Vec<usize> = (0..level_count(cfg.grid_dim))
            .map(|l| level_start(cfg.grid_dim, l))
            .collect();

        // Centre of mass from the coarsest level, as the shader computes it.
        let com = if c.center != 0.0 && !old.is_empty() {
            let top = level_count(cfg.grid_dim) - 1;
            let d = cfg.grid_dim >> top;
            let cell_size = 2.0 * half / d as f32;
            let mut sum = [0.0f32; 2];
            for y in 0..d {
                for x in 0..d {
                    let cell = cells[starts[top as usize] + (y * d + x) as usize];
                    if cell[0] == 0 {
                        continue;
                    }
                    let fc = cell[0] as f32 * FIXED_SCALE;
                    // The sums are truncated to 1/4096 of a cell. Adding half a unit
                    // per node removes the bias, which would otherwise drag the
                    // whole graph towards -x, -y step after step.
                    let bias = 0.5 * cell[0] as f32;
                    let p = [
                        (x as f32 + (cell[1] as f32 + bias) / fc) * cell_size - half,
                        (y as f32 + (cell[2] as f32 + bias) / fc) * cell_size - half,
                    ];
                    sum[0] += p[0] * cell[0] as f32;
                    sum[1] += p[1] * cell[0] as f32;
                }
            }
            [sum[0] / old.len() as f32, sum[1] / old.len() as f32]
        } else {
            [0.0; 2]
        };

        // Worked out once per cell: every cell pushes many nodes.
        let mut centres = Vec::with_capacity(cells.len());
        for level in 0..starts.len() {
            let d = (cfg.grid_dim >> level) as usize;
            let of_level = &cells[starts[level]..][..d * d];
            centres.extend(
                (of_level.iter().enumerate()).map(|(i, &c)| Centre::of(c, [i % d, i / d], d, half)),
            );
        }
        let strength = c.repulsion * a;
        let clusters = self.clusters.as_ref().filter(|c| c.pulls());
        let places = clusters.map_or(Vec::new(), |c| c.places(&old, half));

        for i in 0..old.len() {
            if self.held.is_some_and(|h| h.node == i) {
                continue;
            }
            if self.pinned[i] {
                self.velocities[i] = [0.0; 2];
                continue;
            }
            let p = old[i];
            let (c0, u0) = locate0(p, &cfg);
            let own_fixed = level_fixed(c0, u0, 0);
            let mut v = self.velocities[i];

            if c.repulsion != 0.0 {
                let mut push = |centre: &Centre| {
                    let dv = [p[0] - centre.at[0], p[1] - centre.at[1]];
                    let d2 = dv[0] * dv[0] + dv[1] * dv[1];
                    // No branches: most cells are empty, but not predictably.
                    // An empty one pushes with 0.
                    let nodes = if d2 < 1e-6 { 0.0 } else { centre.nodes };
                    let k = strength * nodes / d2.max(MIN_DIST2);
                    v[0] += dv[0] * k;
                    v[1] += dv[1] * k;
                };
                let own = [c0[0] as usize, c0[1] as usize];
                visit_interactions(cfg.grid_dim, c0, |level, y, xs| {
                    let d = (cfg.grid_dim >> level) as usize;
                    let row = &centres[starts[level as usize] + y * d..][..d];
                    if level == 0 && y == own[1] {
                        // Its own cell, without the node itself.
                        let mut cell = cells[y * d + own[0]];
                        cell[0] -= 1;
                        cell[1] -= own_fixed[0];
                        cell[2] -= own_fixed[1];
                        row[xs.start..own[0]].iter().for_each(&mut push);
                        push(&Centre::of(cell, own, d, half));
                        row[own[0] + 1..xs.end].iter().for_each(&mut push);
                    } else {
                        row[xs].iter().for_each(&mut push);
                    }
                });
            }

            for &j in graph.neighbors_of(i) {
                let q = old[j as usize];
                let d = [q[0] - p[0], q[1] - p[1]];
                let dist = (d[0] * d[0] + d[1] * d[1]).sqrt().max(1e-3);
                let k = (dist - c.link_distance) / dist * c.link_spring * a * 0.5;
                v[0] += d[0] * k;
                v[1] += d[1] * k;
            }

            v[0] -= p[0] * c.gravity * a;
            v[1] -= p[1] * c.gravity * a;
            if let Some(clusters) = clusters {
                let add = clusters.pull(&places, i, p, a);
                v[0] += add[0];
                v[1] += add[1];
            }
            if c.center != 0.0 {
                v[0] += (com[0] - p[0]) * c.center * a;
                v[1] += (com[1] - p[1]) * c.center * a;
            }
            v[0] *= 1.0 - c.friction;
            v[1] *= 1.0 - c.friction;
            self.velocities[i] = v;
            self.positions[i] = [
                (p[0] + v[0]).clamp(-half, half),
                (p[1] + v[1]).clamp(-half, half),
            ];
        }

        if let Some(hold) = self.held {
            self.place_held(hold);
        }
        self.steps = self.steps.wrapping_add(1);
        self.cool();
    }
}

mod clusters;
mod collision;
mod control;
use clusters::Clusters;
use collision::Collision;
use control::Hold;

#[cfg(test)]
mod tests;
