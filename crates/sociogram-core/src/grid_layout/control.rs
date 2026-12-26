//! Steering a running [`GridLayout`]: energy, settings, pinned nodes and a node
//! held by a drag. It behaves like the layout on the GPU, call for call.

use super::{ConfigError, GridLayout};
use crate::layout::LayoutConfig;

/// A node held at a world position, and the energy kept while it is.
#[derive(Debug, Clone, Copy)]
pub(super) struct Hold {
    pub(super) node: usize,
    pub(super) world: [f32; 2],
    heat: f32,
}

impl GridLayout {
    pub fn node_count(&self) -> usize {
        self.positions.len()
    }

    /// Half the side of the square the layout works in.
    pub fn space_half(&self) -> f32 {
        self.config.space_half
    }

    pub fn alpha(&self) -> f32 {
        self.alpha
    }

    /// Cooled down, and nothing is held.
    pub fn is_settled(&self) -> bool {
        self.held.is_none() && self.alpha < self.config.base.alpha_min
    }

    /// Set the layout energy (alpha), clamped to 0..=1.
    pub fn set_energy(&mut self, energy: f32) {
        self.alpha = if energy.is_nan() {
            0.0
        } else {
            energy.clamp(0.0, 1.0)
        };
    }

    /// The force settings in use.
    pub fn settings(&self) -> LayoutConfig {
        self.config.base
    }

    /// Replace the force settings; used from the next step. On error nothing changes.
    pub fn set_settings(&mut self, settings: LayoutConfig) -> Result<(), ConfigError> {
        settings.validate()?;
        self.config.base = settings;
        Ok(())
    }

    /// Pin exactly these nodes (an empty slice unpins everything). Pinned nodes
    /// do not move from the forces but still push and pull the others.
    pub fn set_pinned(&mut self, nodes: &[u32]) -> Result<(), ConfigError> {
        let n = self.node_count();
        if let Some(bad) = nodes.iter().find(|&&i| i as usize >= n) {
            return Err(ConfigError(format!(
                "pinned node {bad} is out of range ({n} nodes)"
            )));
        }
        self.pinned.fill(false);
        for &i in nodes {
            self.pinned[i as usize] = true;
        }
        Ok(())
    }

    /// Hold one node at `world` (a drag). Alpha is raised to at least `heat`
    /// (0..=1) and kept there until [`GridLayout::release`].
    pub fn hold(&mut self, node: u32, world: [f32; 2], heat: f32) -> Result<(), ConfigError> {
        let n = self.node_count();
        if node as usize >= n {
            return Err(ConfigError(format!(
                "held node {node} is out of range ({n} nodes)"
            )));
        }
        if !(world[0].is_finite() && world[1].is_finite()) {
            return Err(ConfigError("held position is not finite".into()));
        }
        if !(0.0..=1.0).contains(&heat) {
            return Err(ConfigError(format!("drag heat {heat} is not in 0..=1")));
        }
        self.held = Some(Hold {
            node: node as usize,
            world,
            heat,
        });
        self.alpha = self.alpha.max(heat);
        Ok(())
    }

    /// End a hold: the node obeys the forces again (unless it is pinned).
    pub fn release(&mut self) {
        self.held = None;
    }

    pub fn has_hold(&self) -> bool {
        self.held.is_some()
    }

    /// Move only the held node to its target; everything else, the energy and
    /// all other velocities stay as they are. Does nothing without a hold.
    pub fn step_held_only(&mut self) {
        if let Some(hold) = self.held {
            self.place_held(hold);
        }
    }

    pub(super) fn place_held(&mut self, hold: Hold) {
        let half = self.config.space_half;
        self.positions[hold.node] = hold.world.map(|v| v.clamp(-half, half));
        self.velocities[hold.node] = [0.0; 2];
    }

    pub(super) fn cool(&mut self) {
        self.alpha *= 1.0 - self.config.base.alpha_decay;
        if let Some(hold) = self.held {
            self.alpha = self.alpha.max(hold.heat);
        }
    }

    /// Copy the positions and velocities of the nodes of `old` into this new
    /// layout. `runs` are `(old_start, new_start, length)` blocks of nodes that stay.
    pub fn carry_over(&mut self, old: &GridLayout, runs: &[(usize, usize, usize)]) {
        for &(from, to, len) in runs {
            self.positions[to..to + len].copy_from_slice(&old.positions[from..from + len]);
            self.velocities[to..to + len].copy_from_slice(&old.velocities[from..from + len]);
        }
    }
}
