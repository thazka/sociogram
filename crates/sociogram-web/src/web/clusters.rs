//! Clusters from JavaScript. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
    /// Put nodes in clusters: one cluster per node (`0xFFFFFFFF` for none),
    /// the number of clusters, two numbers per cluster for a place of its own
    /// (`NaN` for none) and how strongly the layout pulls nodes in.
    pub fn set_clusters(
        &mut self,
        ids: &[u32],
        count: u32,
        fixed: &[f32],
        strength: f32,
    ) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_clusters(&inner.ctx.device, ids, count as usize, fixed, strength)
            .map_err(js_error)
    }

    /// Remove all clusters.
    pub fn clear_clusters(&mut self) -> Result<(), JsError> {
        self.set_clusters(&[], 0, &[], 0.0)
    }

    /// Where clusters are on screen, five numbers each: x, y (drawing-buffer
    /// pixels), the cluster, its radius in pixels and its number of nodes.
    pub fn cluster_labels(&mut self) -> Result<Vec<f32>, JsError> {
        Ok(self.inner_quiet()?.scene.cluster_labels())
    }
}
