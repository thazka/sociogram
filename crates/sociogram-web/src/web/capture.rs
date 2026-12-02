//! Offscreen pictures of the current view (screenshots).

use super::{js_error, Sociogram};
use wasm_bindgen::prelude::*;

/// A rendered picture: tightly packed RGBA8, top row first.
#[wasm_bindgen]
pub struct ImageCapture {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

#[wasm_bindgen]
impl ImageCapture {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.width
    }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.height
    }

    /// RGBA pixels (a copy).
    #[wasm_bindgen(getter)]
    pub fn rgba(&self) -> Vec<u8> {
        self.rgba.clone()
    }
}

#[wasm_bindgen]
impl Sociogram {
    /// Render the current view offscreen, `scale` times larger than on screen,
    /// and start copying it to the CPU. Collect it with `poll_capture`. Throws
    /// if a capture is already running or the size is out of range.
    pub fn request_capture(&mut self, scale: f32) -> Result<(), JsError> {
        let inner = self.inner_quiet()?;
        inner
            .scene
            .request_capture_scaled(&inner.ctx.device, &inner.ctx.queue, scale)
            .map_err(js_error)
    }

    /// The finished capture, or `undefined` while it is still in flight.
    pub fn poll_capture(&mut self) -> Result<Option<ImageCapture>, JsError> {
        Ok(self
            .inner_quiet()?
            .scene
            .poll_capture()
            .map(|c| ImageCapture {
                width: c.width,
                height: c.height,
                rgba: c.rgba,
            }))
    }
}
