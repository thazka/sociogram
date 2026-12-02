//! Camera control: animated fits, zoom and coordinate conversion. Distances
//! are in drawing-buffer pixels here; the TypeScript layer converts from CSS
//! pixels. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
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

    /// Drawing-buffer pixel position of a world point, as `[x, y]`.
    pub fn world_to_screen(&mut self, x: f32, y: f32) -> Result<Vec<f32>, JsError> {
        let s = self.inner_quiet()?.scene.camera().world_to_screen([x, y]);
        Ok(vec![s[0], s[1]])
    }
}
