//! Stroke patterns, arrows and the global look of links, and finding the link
//! under the pointer when links are curved.

use super::interaction::invalid;
use super::{Scene, SceneError};
use sociogram_core::links::{nearest_curved_link, Curve, LinkLook, PATTERN_DOTTED};
use sociogram_core::nearest_edge;

impl Scene {
    pub fn link_look(&self) -> LinkLook {
        self.link_look
    }

    /// The look shared by all links; stays when new data is set.
    pub fn set_link_look(&mut self, look: LinkLook) -> Result<(), SceneError> {
        look.validate()?;
        self.link_look = look;
        self.renderer.set_link_look(look);
        Ok(())
    }

    /// One pattern per link (0 solid, 1 dashed, 2 dotted); empty means all solid.
    pub fn set_link_patterns(
        &mut self,
        device: &wgpu::Device,
        patterns: &[u8],
    ) -> Result<(), SceneError> {
        self.check_per_link("link patterns", patterns, PATTERN_DOTTED)?;
        self.style.set_patterns(patterns);
        self.upload_links(device);
        Ok(())
    }

    /// One flag per link (0 no arrow, 1 arrow); empty means no arrows.
    pub fn set_link_arrows(
        &mut self,
        device: &wgpu::Device,
        arrows: &[u8],
    ) -> Result<(), SceneError> {
        self.check_per_link("link arrows", arrows, 1)?;
        self.style.set_arrows(arrows);
        self.upload_links(device);
        Ok(())
    }

    fn check_per_link(&self, what: &str, values: &[u8], highest: u8) -> Result<(), SceneError> {
        if !values.is_empty() && values.len() != self.edge_count() {
            return Err(invalid(format!(
                "{what} need one entry per link ({} expected, got {})",
                self.edge_count(),
                values.len()
            )));
        }
        if values.iter().any(|&v| v > highest) {
            return Err(invalid(format!("{what} may only hold 0 to {highest}")));
        }
        Ok(())
    }

    /// The link (index into the edges) near a world position, following the
    /// curve when links are curved.
    pub(super) fn link_near(&self, world: [f32; 2], radius: f32) -> Option<usize> {
        let edges = self.graph.as_ref()?.edges();
        let look = self.link_look;
        if !look.curved {
            return nearest_edge(&self.snapshot, edges, world, radius);
        }
        let curve = Curve {
            distance: look.curve_distance,
            weight: look.curve_weight,
            segments: look.segments(self.link_count),
        };
        nearest_curved_link(&self.snapshot, edges, world, radius, curve)
    }
}
