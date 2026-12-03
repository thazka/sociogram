//! Node shapes and images for the JavaScript side, which downloads and decodes
//! the pictures. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use sociogram_gpu::ImageLook;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
    /// One shape code per node, or none for circles.
    pub fn set_node_shapes(&mut self, shapes: &[u8]) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_node_shapes(&inner.ctx.device, shapes)
            .map_err(js_error)
    }

    /// Start a batch of images (empty lists remove them); returns its generation.
    pub fn set_node_images(
        &mut self,
        slots: &[i32],
        radii: &[f32],
        slot_count: u32,
        ring: f32,
        badge: bool,
        hide_shape: bool,
    ) -> Result<u32, JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_node_images(
                &inner.ctx.device,
                slots,
                radii,
                slot_count as usize,
                ImageLook {
                    ring,
                    badge,
                    hide_shape,
                },
            )
            .map_err(js_error)
    }

    /// The 64 x 64 RGBA picture of a slot; false for a picture of an older batch.
    pub fn add_image(&mut self, generation: u32, slot: u32, rgba: &[u8]) -> Result<bool, JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .add_image(&inner.ctx.queue, generation, slot as usize, rgba)
            .map_err(js_error)
    }
}
