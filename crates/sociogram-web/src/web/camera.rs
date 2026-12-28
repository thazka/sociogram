//! Camera control: animated fits, zoom and coordinate conversion. Distances
//! are in drawing-buffer pixels here; the TypeScript layer converts from CSS
//! pixels. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use crate::Scene;
use wasm_bindgen::prelude::*;

/// Two numbers in the plane, three in space.
fn in_world(scene: &Scene, p: [f32; 3]) -> Vec<f32> {
    let numbers = if scene.camera3().is_some() { 3 } else { 2 };
    p[..numbers].to_vec()
}

#[wasm_bindgen]
impl Sociogram {
    /// `[center_x, center_y, zoom]`, and in space also `z, yaw, pitch`.
    pub fn camera(&self) -> Vec<f32> {
        let Some(scene) = self.inner.as_ref().map(|i| &i.scene) else {
            return Vec::new();
        };
        if let Some(c) = scene.camera3() {
            let [x, y, z] = c.target;
            return vec![x, y, c.zoom, z, c.yaw, c.pitch];
        }
        let c = scene.camera();
        vec![c.center[0], c.center[1], c.zoom]
    }

    /// Fit all nodes. `duration_ms` 0 jumps; `padding` is the free fraction of
    /// the viewport on each side (0 up to, not including, 0.5).
    pub fn fit_view(&mut self, duration_ms: f32, padding: f32) -> Result<(), JsError> {
        self.inner_mut()?
            .scene
            .fit_view(duration_ms, padding)
            .map_err(js_error)
    }

    pub fn fit_view_nodes(
        &mut self,
        indices: &[u32],
        duration_ms: f32,
        padding: f32,
    ) -> Result<(), JsError> {
        self.inner_mut()?
            .scene
            .fit_view_nodes(indices, duration_ms, padding)
            .map_err(js_error)
    }

    /// `xy` is flat world `x, y, x, y, ...`.
    pub fn fit_view_points(
        &mut self,
        xy: &[f32],
        duration_ms: f32,
        padding: f32,
    ) -> Result<(), JsError> {
        if !xy.len().is_multiple_of(2) {
            return Err(JsError::new(
                "points need x, y pairs (odd number of values)",
            ));
        }
        let points: Vec<[f32; 2]> = xy.as_chunks::<2>().0.to_vec();
        self.inner_mut()?
            .scene
            .fit_view_points(&points, duration_ms, padding)
            .map_err(js_error)
    }

    /// Centre on a node. A negative `zoom` keeps the current zoom.
    pub fn zoom_to_node(&mut self, index: u32, duration_ms: f32, zoom: f32) -> Result<(), JsError> {
        let zoom = if zoom < 0.0 { None } else { Some(zoom) };
        self.inner_mut()?
            .scene
            .zoom_to_node(index, duration_ms, zoom)
            .map_err(js_error)
    }

    /// Set the zoom (drawing-buffer pixels per world unit) around the view centre.
    pub fn set_zoom(&mut self, zoom: f32, duration_ms: f32) -> Result<(), JsError> {
        self.inner_mut()?
            .scene
            .set_zoom(zoom, duration_ms)
            .map_err(js_error)
    }

    /// Whether a camera animation is running.
    pub fn camera_moving(&mut self) -> Result<bool, JsError> {
        Ok(self.inner_quiet()?.scene.is_camera_moving())
    }

    /// Drawing-buffer pixel position of a world point, as `[x, y]`; empty for
    /// one behind the camera. `z` counts only in space.
    pub fn world_to_screen(&mut self, x: f32, y: f32, z: f32) -> Result<Vec<f32>, JsError> {
        let at = self.inner_quiet()?.scene.world_to_screen3([x, y, z]);
        Ok(at.map_or_else(Vec::new, |p| p.to_vec()))
    }

    /// World position under a drawing-buffer pixel, as `[x, y]`, in space
    /// `[x, y, z]` (see `Scene::screen_to_world3`).
    pub fn screen_to_world(&mut self, x: f32, y: f32) -> Result<Vec<f32>, JsError> {
        let scene = &self.inner_quiet()?.scene;
        Ok(in_world(scene, scene.screen_to_world3([x, y])))
    }

    /// Where a node is in the world, like `screen_to_world`; empty for an unknown one.
    pub fn node_position(&mut self, index: u32) -> Result<Vec<f32>, JsError> {
        let scene = &self.inner_quiet()?.scene;
        let at = scene.node_position(index as usize);
        Ok(at.map_or_else(Vec::new, |p| in_world(scene, p)))
    }
}
