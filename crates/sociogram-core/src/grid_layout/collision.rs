//! Collision in the layout on the CPU: the same grids and the same push as in
//! `collide.wgsl`, where both are explained.

use super::{ConfigError, GridLayout};
use crate::collision::{check_collision, tiers_for, Tier, MIN_FRICTION};

/// Looks at another node, by all nodes together, that a step can well afford
/// (1 to 2 ms).
const ENOUGH_WORK: f64 = 1e6;

#[derive(Debug, Clone)]
pub(super) struct Collision {
    radii: Vec<f32>,
    strength: f32,
    tiers: Vec<Tier>,
    /// Where the nodes of each cell begin in `sorted`, and the end of the last.
    starts: Vec<u32>,
    sorted: Vec<Body>,
}

#[derive(Debug, Clone, Copy, Default)]
struct Body {
    at: [f32; 2],
    radius: f32,
    node: u32,
}

impl GridLayout {
    /// Make overlapping nodes push each other apart. `radii` has one entry per
    /// node (two nodes overlap when closer than the sum of theirs), `strength`
    /// is the share of an overlap undone per step, 0 to 1. Empty `radii` or a
    /// strength of 0 switch collision off. On error nothing changes.
    pub fn set_collision(&mut self, radii: &[f32], strength: f32) -> Result<(), ConfigError> {
        let on = check_collision(self.node_count(), radii, strength)?;
        self.collision = on.then(|| {
            let (tiers, cells) = tiers_for(radii, self.config.space_half, ENOUGH_WORK);
            Collision {
                radii: radii.to_vec(),
                strength,
                tiers,
                starts: vec![0; cells as usize + 1],
                sorted: vec![Body::default(); radii.len()],
            }
        });
        Ok(())
    }

    pub fn has_collision(&self) -> bool {
        self.collision.is_some()
    }

    /// Give nodes in contact the velocity that parts them.
    pub(super) fn collide(&mut self, positions: &[[f32; 2]]) {
        let Some(c) = &mut self.collision else {
            return;
        };
        c.sort(positions);
        // Friction is what stops a node again: never count on none.
        let friction = self.config.base.friction.max(MIN_FRICTION);
        let gain = c.strength * friction / (1.0 - friction);
        // The last push counts most, so the sizes take turns at being last.
        let turned = self.steps & 1 == 1;
        for body in &c.sorted {
            let i = body.node as usize;
            if self.pinned[i] || self.held.is_some_and(|h| h.node == i) {
                continue;
            }
            let v = &mut self.velocities[i];
            for t in 0..c.tiers.len() {
                let t = if turned { c.tiers.len() - 1 - t } else { t };
                c.for_near(&c.tiers[t], body, |other| push(v, body, other, gain));
            }
        }
    }
}

impl Collision {
    /// Put the nodes in the order of their cells.
    fn sort(&mut self, positions: &[[f32; 2]]) {
        let (tiers, radii) = (&self.tiers, &self.radii);
        let cell_of = |i: usize| {
            let mut near = tiers.iter().filter(|t| radii[i] <= t.widest);
            let tier = near.next().unwrap_or(&tiers[tiers.len() - 1]);
            let [x, y] = positions[i].map(|v| (v / tier.cell).floor() as i32 as u32);
            let mask = tier.side - 1;
            (tier.first + (y & mask) * tier.side + (x & mask)) as usize
        };
        self.starts.fill(0);
        for i in 0..positions.len() {
            self.starts[cell_of(i)] += 1;
        }
        let mut sum = 0;
        for end in &mut self.starts {
            sum += *end;
            *end = sum;
        }
        // From the end of each run, which leaves its beginning in `starts`.
        for (i, &at) in positions.iter().enumerate() {
            let slot = &mut self.starts[cell_of(i)];
            *slot -= 1;
            self.sorted[*slot as usize] = Body {
                at,
                radius: radii[i],
                node: i as u32,
            };
        }
    }

    /// Every node of this grid that could touch `body`, and some others.
    fn for_near(&self, tier: &Tier, body: &Body, mut visit: impl FnMut(&Body)) {
        let mask = tier.side as i32 - 1;
        let far = body.radius + tier.widest;
        let lo = body.at.map(|v| ((v - far) / tier.cell).floor() as i32);
        // Never more than once round.
        let hi = |k: usize| (((body.at[k] + far) / tier.cell).floor() as i32).min(lo[k] + mask);
        let (x0, x1) = ((lo[0] & mask) as usize, (hi(0) & mask) as usize);
        for y in lo[1]..=hi(1) {
            let row = (tier.first + (y & mask) as u32 * tier.side) as usize;
            let mut run = |from: usize, to: usize| {
                let (a, b) = (self.starts[row + from], self.starts[row + to]);
                self.sorted[a as usize..b as usize]
                    .iter()
                    .for_each(&mut visit);
            };
            // The cells of a row are one run of nodes, or two where the row wraps.
            if x1 < x0 {
                run(x0, tier.side as usize);
                run(0, x1 + 1);
            } else {
                run(x0, x1 + 1);
            }
        }
    }
}

/// Raise the velocity `v` of `body` to what parts it from `other`.
fn push(v: &mut [f32; 2], body: &Body, other: &Body, gain: f32) {
    let (ri, rj) = (body.radius, other.radius);
    let reach = ri + rj;
    let mut d = [body.at[0] - other.at[0], body.at[1] - other.at[1]];
    let mut d2 = d[0] * d[0] + d[1] * d[1];
    if d2 >= reach * reach || other.node == body.node {
        return;
    }
    if d2 < 1e-8 {
        // On top of each other: part along a direction taken from the numbers.
        let a = ((body.node ^ other.node) & 255) as f32 * (std::f32::consts::TAU / 256.0);
        let way = if body.node < other.node { -1e-2 } else { 1e-2 };
        d = [a.cos() * way, a.sin() * way];
        d2 = d[0] * d[0] + d[1] * d[1];
    }
    let dist = d2.sqrt();
    // The lighter node gives way more, as in d3-force.
    let share = rj * rj / (ri * ri + rj * rj).max(1e-12);
    let n = [d[0] / dist, d[1] / dist];
    let wanted = (reach - dist) * gain * share;
    let have = v[0] * n[0] + v[1] * n[1];
    if have < wanted {
        v[0] += n[0] * (wanted - have);
        v[1] += n[1] * (wanted - have);
    }
}

#[cfg(test)]
mod tests {
    use super::super::GridLayoutConfig;
    use super::*;
    use crate::rng::Rng;
    use crate::{Graph, GraphData, LayoutConfig};

    /// Only collision moves nodes; `enough_work` 0 gives as many grids as possible.
    fn layout(positions: Vec<[f32; 2]>, radii: &[f32], enough_work: f64) -> (GridLayout, Graph) {
        let graph = Graph::new(GraphData {
            node_count: positions.len(),
            positions: Some(positions),
            ..Default::default()
        })
        .unwrap();
        let config = GridLayoutConfig {
            base: LayoutConfig {
                gravity: 0.0,
                center: 0.0,
                repulsion: 0.0,
                link_spring: 0.0,
                friction: 0.2,
                alpha_decay: 0.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut l = GridLayout::new(&graph, config).unwrap();
        l.set_collision(radii, 1.0).unwrap();
        if let Some(c) = &mut l.collision {
            let (tiers, cells) = tiers_for(radii, config.space_half, enough_work);
            c.tiers = tiers;
            c.starts = vec![0; cells as usize + 1];
        }
        (l, graph)
    }

    fn scattered(n: usize, half: f32) -> Vec<[f32; 2]> {
        let mut rng = Rng::new(5);
        let mut at = || (rng.next_f32() * 2.0 - 1.0) * half;
        (0..n).map(|_| [at(), at()]).collect()
    }

    fn dist(a: [f32; 2], b: [f32; 2]) -> f32 {
        (a[0] - b[0]).hypot(a[1] - b[1])
    }

    #[test]
    fn every_contact_is_found_exactly_once_in_any_grid() {
        // Some reach further than their grid is wide.
        let radii: Vec<f32> = (0..400)
            .map(|i| match i {
                0..4 => 700.0,
                4..40 => 30.0,
                _ => 0.5 + (i % 7) as f32,
            })
            .collect();
        // Up to the edges, where cells wrap round.
        let positions = scattered(400, 1000.0);
        for (enough_work, tiers) in [(f64::MAX, 1), (0.0, 3)] {
            let (mut l, _) = layout(positions.clone(), &radii, enough_work);
            let c = l.collision.as_mut().unwrap();
            assert_eq!(c.tiers.len(), tiers);
            c.sort(&positions);
            for body in &c.sorted {
                let touches = |j: usize| {
                    dist(positions[j], positions[body.node as usize]) < radii[j] + body.radius
                };
                let mut found = Vec::new();
                for tier in &c.tiers {
                    c.for_near(tier, body, |other| found.push(other.node as usize));
                }
                found.retain(|&j| touches(j));
                found.sort_unstable();
                let expected: Vec<usize> = (0..400).filter(|&j| touches(j)).collect();
                assert_eq!(found, expected, "node {}", body.node);
            }
        }
    }

    #[test]
    fn the_sizes_take_turns_at_the_last_push() {
        // Node 0 is small, squeezed by a small one below and a huge one on the right.
        let positions = vec![[0.0, 0.0], [1.0, -1.0], [101.0, 0.0]];
        let (mut l, graph) = layout(positions.clone(), &[2.0, 2.0, 100.0], 0.0);
        assert_eq!(l.collision.as_ref().unwrap().tiers.len(), 2);
        // What the huge one asks for is fully there only if it pushed last.
        let gain = 0.2 / 0.8;
        let wanted = 1.0 * gain * 10_000.0 / 10_004.0;
        l.collide(&positions);
        assert!(
            (-l.velocities[0][0] - wanted).abs() < 1e-5,
            "{:?} {wanted}",
            l.velocities[0]
        );
        let even = l.velocities[0];
        l.velocities.fill([0.0; 2]);
        l.steps = 1;
        l.collide(&positions);
        assert_ne!(l.velocities[0], even);
        // Now the other small one was last: what it asks for is there exactly.
        let n = [-0.5f32.sqrt(), 0.5f32.sqrt()];
        let have = l.velocities[0][0] * n[0] + l.velocities[0][1] * n[1];
        let small = (4.0 - 2f32.sqrt()) * gain * 0.5;
        assert!((have - small).abs() < 1e-5, "{have} {small}");
        l.step(&graph);
        assert_eq!(l.steps, 2, "every step changes the turn");
    }

    #[test]
    fn a_crowd_is_spread_until_nothing_overlaps_much() {
        let radii: Vec<f32> = (0..150).map(|i| 1.0 + (i % 5) as f32 * 2.0).collect();
        for enough_work in [f64::MAX, 0.0] {
            let (mut l, graph) = layout(scattered(150, 100.0), &radii, enough_work);
            l.collision.as_mut().unwrap().strength = 0.5;
            for _ in 0..600 {
                l.step(&graph);
            }
            let p = l.positions();
            for i in 0..p.len() {
                for j in i + 1..p.len() {
                    let reach = radii[i] + radii[j];
                    let overlap = (reach - dist(p[i], p[j])) / reach;
                    assert!(overlap < 0.1, "{i} and {j} overlap by {overlap}");
                }
            }
        }
    }

    #[test]
    fn nodes_on_top_of_each_other_part_and_pinned_and_held_ones_stay() {
        let at = vec![[7.0, 7.0]; 4];
        let (mut l, graph) = layout(at.clone(), &[5.0; 4], 0.0);
        l.set_pinned(&[1]).unwrap();
        l.hold(2, [7.0, 7.0], 0.5).unwrap();
        for _ in 0..200 {
            l.step(&graph);
        }
        let p = l.positions();
        assert_eq!([p[1], p[2]], [at[1], at[2]]);
        assert!(dist(p[0], at[0]) > 9.0 && dist(p[3], at[3]) > 9.0, "{p:?}");
        assert!(dist(p[0], p[3]) > 9.0, "{p:?}");
    }

    #[test]
    fn bad_settings_change_nothing_and_no_strength_switches_it_off() {
        let (mut l, graph) = layout(vec![[0.0, 0.0], [5.0, 0.0]], &[5.0; 2], 0.0);
        for (radii, strength) in [
            (&[5.0; 3][..], 1.0),
            (&[5.0, f32::NAN], 1.0),
            (&[5.0, -1.0], 1.0),
            (&[5.0; 2], 1.5),
            (&[5.0; 2], f32::NAN),
        ] {
            assert!(l.set_collision(radii, strength).is_err());
            assert!(l.has_collision());
        }
        for (radii, strength) in [(&[5.0; 2][..], 0.0), (&[], 1.0), (&[0.0; 2], 1.0)] {
            l.set_collision(&[5.0; 2], 1.0).unwrap();
            l.set_collision(radii, strength).unwrap();
            assert!(!l.has_collision());
        }
        l.step(&graph);
        assert_eq!(l.positions(), graph.positions());
    }
}
