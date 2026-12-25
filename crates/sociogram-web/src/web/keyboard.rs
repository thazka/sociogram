//! Going from node to node for the JavaScript side; the keys are in TypeScript.

use super::Sociogram;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
    /// The node next to `node` in a direction on screen (y down), or -1.
    pub fn node_beside(&mut self, node: u32, dx: f32, dy: f32) -> Result<i32, JsError> {
        let found = self.inner_quiet()?.scene.node_beside(node as usize, dx, dy);
        Ok(found.map_or(-1, |i| i as i32))
    }

    /// The node closest to the middle of the view, or -1 without nodes.
    pub fn node_at_middle(&mut self) -> Result<i32, JsError> {
        let found = self.inner_quiet()?.scene.node_at_middle();
        Ok(found.map_or(-1, |i| i as i32))
    }

    /// Radius of a node in drawing-buffer pixels.
    pub fn node_screen_radius(&mut self, node: u32) -> Result<f32, JsError> {
        Ok(self.inner_quiet()?.scene.node_screen_radius(node as usize))
    }
}
