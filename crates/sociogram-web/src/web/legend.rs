//! The JavaScript side of the legend queries; see `Scene::legend`.

use super::style::quantiles_of;
use super::{js_error, Sociogram};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
    /// The scale of one style as a flat array; `NaN` for "not given".
    #[allow(clippy::too_many_arguments)]
    pub fn legend(
        &mut self,
        channel: u8,
        mode: u8,
        values: &[f32],
        palette: &[f32],
        min: f32,
        max: f32,
        low: f32,
        high: f32,
    ) -> Result<Vec<f32>, JsError> {
        self.inner_quiet()?
            .scene
            .legend(
                channel,
                mode,
                values,
                palette,
                [min, max],
                quantiles_of(low, high),
            )
            .map_err(js_error)
    }

    /// Links of every node.
    pub fn degrees(&mut self) -> Result<Vec<u32>, JsError> {
        Ok(self.inner_quiet()?.scene.degrees())
    }

    /// The nodes at either end of these links.
    pub fn nodes_of_links(&mut self, links: &[u32]) -> Result<Vec<u32>, JsError> {
        self.inner_quiet()?
            .scene
            .nodes_of_links(links)
            .map_err(js_error)
    }
}
