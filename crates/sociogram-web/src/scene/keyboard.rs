//! Which node the arrow keys go to, and how large it is on screen.

use super::Scene;
use sociogram_core::direction::{closest_node, node_in_direction};

impl Scene {
    /// The node next to `node` along a direction on screen (y down), from the latest snapshot.
    pub fn node_beside(&mut self, node: usize, dx: f32, dy: f32) -> Option<usize> {
        self.project();
        node_in_direction(&self.snapshot, node, [dx, -dy])
    }

    /// The node closest to the middle of the view.
    pub fn node_at_middle(&mut self) -> Option<usize> {
        self.project();
        closest_node(&self.snapshot, self.camera.center)
    }

    /// Radius of a node on screen, in canvas pixels.
    pub fn node_screen_radius(&self, node: usize) -> f32 {
        if self.space.is_some() {
            return self.screen_radius(node);
        }
        self.style.size_of(node) * self.camera.zoom
    }
}
