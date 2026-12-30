//! Collision in space: what `GpuLayout::set_collision` does in the plane.

use super::GpuLayout3;
use crate::context::GpuError;
use crate::layout::collision::{CollidePipelines, Collision, Moving, Now};
use sociogram_core::collision::{check_collision, tiers_in_space, Tier, MAX_TIERS};

/// Looks at another node, by all nodes together, that a step can well afford:
/// no need for more grids to save some of them.
const ENOUGH_WORK: f64 = 8e6;
/// The most looks in a step, in each grid. A graph that is all in one place would
/// need one for every pair of nodes, which can keep the GPU for seconds.
const MOST_WORK: u32 = 100_000_000;
/// One node looks at no more than this many, however few there are of its size:
/// it does so one after the other, and all wait for the last node. A huge node
/// gives way to small ones so little that it does as well with some of them.
const LOOKS: std::ops::RangeInclusive<u32> = 64..=4096;

/// How many others a node of each size may look at in a grid. Every size gets the
/// same part of the work: a few huge nodes have many others around them.
fn looks_for(tiers: &[Tier]) -> [u32; MAX_TIERS] {
    let mut looks = [*LOOKS.end(); MAX_TIERS];
    let part = MOST_WORK / tiers.len().max(1) as u32;
    for (most, tier) in looks.iter_mut().zip(tiers) {
        *most = (part / tier.count.max(1)).clamp(*LOOKS.start(), *LOOKS.end());
    }
    looks
}

impl GpuLayout3 {
    /// Make overlapping nodes push each other apart; see `GpuLayout::set_collision`.
    pub fn set_collision(
        &mut self,
        device: &wgpu::Device,
        radii: &[f32],
        strength: f32,
    ) -> Result<(), GpuError> {
        let nodes = self.node_count as usize;
        if !check_collision(nodes, radii, strength).map_err(|e| GpuError::InvalidInput(e.0))? {
            self.collision = None;
            return Ok(());
        }
        let source = include_str!("../collide3.wgsl");
        let pipelines = self
            .collide
            .get_or_insert_with(|| CollidePipelines::new(device, source));
        let moving = Moving {
            positions: &self.positions,
            velocities: &self.velocities,
            pinned: &self.nodes,
        };
        let grids = tiers_in_space(radii, self.space_half, ENOUGH_WORK);
        let looks = looks_for(&grids.0);
        let on = Collision::new(device, pipelines, grids, looks, (radii, strength), &moving);
        self.collision = Some(on);
        Ok(())
    }

    /// Whether collision is on.
    pub fn has_collision(&self) -> bool {
        self.collision.is_some()
    }

    /// After a buffer was replaced.
    pub(super) fn bind_collision_again(&mut self, device: &wgpu::Device) {
        if let (Some(c), Some(pipelines)) = (&mut self.collision, &self.collide) {
            let moving = Moving {
                positions: &self.positions,
                velocities: &self.velocities,
                pinned: &self.nodes,
            };
            c.bind_again(device, pipelines, &moving);
        }
    }

    /// Record the collision passes (before the step) into `enc`.
    pub(super) fn encode_collision(&self, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder) {
        let (Some(c), Some(pipelines)) = (&self.collision, &self.collide) else {
            return;
        };
        let now = Now {
            nodes: self.node_count,
            held: self.held.map_or(u32::MAX, |(i, _)| i),
            friction: self.config.friction,
            turn: self.steps,
            current: self.current,
        };
        c.encode(queue, enc, pipelines, &now);
    }
}
