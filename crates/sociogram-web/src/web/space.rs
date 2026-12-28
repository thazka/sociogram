//! Graphs in space, for the JavaScript side. Angles are radians here and degrees
//! in TypeScript. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use crate::SpaceLook;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
    /// 2 or 3; while it changes, what it changes to.
    pub fn dimensions(&self) -> u32 {
        self.inner.as_ref().map_or(2, |i| i.scene.dimensions())
    }

    /// See `Scene::set_dimensions`; 0 ms jumps.
    pub fn set_dimensions(&mut self, dimensions: u32, duration_ms: f32) -> Result<(), JsError> {
        let scene = &mut self.inner_mut()?.scene;
        scene
            .set_dimensions(dimensions, duration_ms)
            .map_err(js_error)
    }

    /// `[spheres (0 or 1), depth fade (0 to 1), field of view]`.
    pub fn space_look(&self) -> Vec<f32> {
        let look = self.inner.as_ref().map(|i| i.scene.space_look());
        let look = look.unwrap_or_default();
        vec![f32::from(look.spheres), look.depth_fade, look.fov]
    }

    pub fn set_space_look(
        &mut self,
        spheres: bool,
        depth_fade: f32,
        fov: f32,
    ) -> Result<(), JsError> {
        let look = SpaceLook {
            spheres,
            depth_fade,
            fov,
        };
        self.inner_mut()?
            .scene
            .set_space_look(look)
            .map_err(js_error)
    }

    /// Turn the graph by a drag of the pointer (drawing-buffer pixels).
    pub fn turn_by(&mut self, dx: f32, dy: f32) -> Result<(), JsError> {
        self.inner_mut()?.scene.turn_by_pixels(dx, dy);
        Ok(())
    }

    /// Let go of a turn (drawing-buffer pixels per millisecond).
    pub fn spin(&mut self, vx: f32, vy: f32) -> Result<(), JsError> {
        self.inner_mut()?.scene.spin(vx, vy);
        Ok(())
    }

    /// Look from these angles. Does nothing in the plane.
    pub fn set_orbit(&mut self, yaw: f32, pitch: f32, duration_ms: f32) -> Result<(), JsError> {
        let scene = &mut self.inner_mut()?.scene;
        scene.set_orbit(yaw, pitch, duration_ms).map_err(js_error)
    }

    /// Fit all nodes, in space from the angles of the start.
    pub fn start_view(&mut self, duration_ms: f32, padding: f32) -> Result<(), JsError> {
        let scene = &mut self.inner_mut()?.scene;
        scene.start_view(duration_ms, padding).map_err(js_error)
    }
}
