//! Collision: nodes that overlap push each other apart while the layout runs.
//! The settings are kept for later data; the radii come from the node sizes
//! as they are now, so they are worked out again when the sizes change.

use super::interaction::invalid;
use super::{Scene, SceneError};
use sociogram_gpu::MAX_COLLISION_STRENGTH;

/// Largest radius or padding accepted, in world units.
const MAX_LENGTH: f32 = 1e9;

/// How nodes keep apart. `strength` 0 is off (and costs nothing).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct CollisionSettings {
    /// Share of an overlap undone, 0 to 1.
    pub strength: f32,
    /// One radius for every node; 0 takes each node's own size.
    pub radius: f32,
    /// Added to every radius, so nodes keep a gap of twice this.
    pub padding: f32,
}

impl CollisionSettings {
    pub fn validate(&self) -> Result<(), SceneError> {
        if !self.strength.is_finite() || !(0.0..=MAX_COLLISION_STRENGTH).contains(&self.strength) {
            return Err(invalid(format!(
                "collision must be from 0 to {MAX_COLLISION_STRENGTH}"
            )));
        }
        for (name, v) in [("radius", self.radius), ("padding", self.padding)] {
            if !v.is_finite() || !(0.0..=MAX_LENGTH).contains(&v) {
                return Err(invalid(format!(
                    "collision {name} must be from 0 to {MAX_LENGTH}"
                )));
            }
        }
        Ok(())
    }
}

impl Scene {
    pub fn collision_settings(&self) -> CollisionSettings {
        self.collision
    }

    /// Change the collision settings (kept for later data too). Unless paused
    /// or switched off, the layout is warmed so a settled graph reacts.
    pub fn set_collision_settings(
        &mut self,
        device: &wgpu::Device,
        settings: CollisionSettings,
    ) -> Result<(), SceneError> {
        settings.validate()?;
        if settings == self.collision {
            return Ok(());
        }
        let before = self.collision;
        self.collision = settings;
        if let Err(e) = self.sync_collision(device) {
            self.collision = before;
            return Err(e);
        }
        self.warm_layout();
        Ok(())
    }

    /// Give the layout the radii of the nodes as they are now.
    pub(super) fn sync_collision(&mut self, device: &wgpu::Device) -> Result<(), SceneError> {
        let Some(layout) = &mut self.layout else {
            return Ok(());
        };
        let c = self.collision;
        if c.strength == 0.0 && !layout.has_collision() {
            return Ok(());
        }
        let radii: Vec<f32> = if c.strength == 0.0 {
            Vec::new()
        } else {
            self.style
                .node_sizes()
                .iter()
                .map(|&size| (if c.radius > 0.0 { c.radius } else { size }) + c.padding)
                .collect()
        };
        layout.set_collision(device, &radii, c.strength)?;
        Ok(())
    }
}
