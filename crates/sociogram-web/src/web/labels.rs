//! Label selection for the JavaScript side. Text, measuring and drawing happen
//! in TypeScript; the engine only decides which nodes get a label and where
//! they are on screen. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
    /// Weights that rank nodes for labelling, one finite number per node.
    pub fn set_label_weights(&mut self, weights: &[f32]) -> Result<(), JsError> {
        self.inner_quiet()?
            .scene
            .set_label_weights(weights)
            .map_err(js_error)
    }

    /// The labels to draw, in priority order, as flat
    /// `[index, x, y, dimmed, index, x, y, dimmed, ...]` (positions in
    /// drawing-buffer pixels, `dimmed` 1 outside an active selection).
    pub fn label_picks(
        &mut self,
        forced: &[u32],
        top_n: u32,
        dynamic_count: u32,
        selected_max: u32,
        show_unselected: bool,
    ) -> Result<Vec<f32>, JsError> {
        let picks = self
            .inner_quiet()?
            .scene
            .label_picks(
                forced,
                top_n as usize,
                dynamic_count as usize,
                selected_max as usize,
                show_unselected,
            )
            .map_err(js_error)?;
        let mut flat = Vec::with_capacity(picks.len() * 4);
        for p in picks {
            flat.extend_from_slice(&[p.index as f32, p.x, p.y, if p.dimmed { 1.0 } else { 0.0 }]);
        }
        Ok(flat)
    }
}
