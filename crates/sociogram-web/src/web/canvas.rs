//! A view without WebGPU: the host draws the pictures on a 2D canvas.

use super::{js_error, Screen, Sociogram};
use crate::scene::{GraphSize, NewImages, Picture, Scene, SceneError, SceneOptions};
use wasm_bindgen::prelude::*;

/// What to draw; see `Picture`. Every list is copied when it is read.
#[wasm_bindgen]
pub struct CanvasPicture(Picture);

#[wasm_bindgen]
impl CanvasPicture {
    #[wasm_bindgen(getter)]
    pub fn background(&self) -> Vec<f32> {
        self.0.background.to_vec()
    }

    /// `kind, count, together, width, r, g, b, a` per run of items.
    #[wasm_bindgen(getter)]
    pub fn runs(&self) -> Vec<f32> {
        self.0.items.runs.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn items(&self) -> Vec<f32> {
        self.0.items.values.clone()
    }

    /// The same two lists for the sheet of stamps, to be drawn first.
    #[wasm_bindgen(getter)]
    pub fn stamp_runs(&self) -> Vec<f32> {
        self.0.stamps.runs.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn stamp_items(&self) -> Vec<f32> {
        self.0.stamps.values.clone()
    }

    /// Whether the sheet of stamps has to be emptied before.
    #[wasm_bindgen(getter)]
    pub fn new_stamps(&self) -> bool {
        self.0.new_stamps
    }
}

/// Images for the sheet of the host; see `NewImages`.
#[wasm_bindgen]
pub struct CanvasImages(NewImages);

#[wasm_bindgen]
impl CanvasImages {
    #[wasm_bindgen(getter)]
    pub fn cells(&self) -> Option<u32> {
        self.0.cells
    }

    #[wasm_bindgen(getter)]
    pub fn slots(&self) -> Vec<u32> {
        self.0.slots.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn rgba(&self) -> Vec<u8> {
        self.0.rgba.clone()
    }
}

#[wasm_bindgen]
impl Sociogram {
    /// Create a view that needs no GPU, for a canvas of this many pixels.
    pub fn create_on_cpu(width: u32, height: u32) -> Sociogram {
        console_error_panic_hook::set_once();
        let viewport = [width.max(1) as f32, height.max(1) as f32];
        let scene = Scene::new_on_cpu(viewport, SceneOptions::default());
        Self::with(Screen::Host, scene)
    }

    /// Whether the GPU computes and draws.
    pub fn on_gpu(&self) -> bool {
        self.inner
            .as_ref()
            .is_some_and(|i| matches!(i.screen, Screen::Gpu(_)))
    }

    /// Refuse larger graphs from now on.
    pub fn set_size_limit(&mut self, nodes: u32, links: u32) -> Result<(), JsError> {
        self.inner_quiet()?.scene.set_size_limit(Some(GraphSize {
            nodes: nodes as usize,
            links: links as usize,
        }));
        Ok(())
    }

    /// The picture `frame` asked for. Only without a GPU.
    pub fn picture(&mut self) -> Result<CanvasPicture, JsError> {
        self.inner_quiet()?
            .scene
            .picture_on_screen()
            .map(CanvasPicture)
            .ok_or_else(|| JsError::new("this view is drawn by the GPU"))
    }

    /// Images to put on the sheet before drawing the next picture, if any.
    pub fn take_new_images(&mut self) -> Result<Option<CanvasImages>, JsError> {
        let new = self.inner_quiet()?.scene.take_new_images();
        Ok(new.map(CanvasImages))
    }

    /// The same view `scale` times larger and in full detail, for a screenshot.
    /// Only without a GPU.
    pub fn scaled_picture(&mut self, scale: f32) -> Result<CanvasPicture, JsError> {
        self.inner_quiet()?
            .scene
            .picture(scale)
            .map(CanvasPicture)
            .map_err(js_error)
    }
}

/// An error of new or changed data. One about the size limit has a name of its
/// own and the numbers, so that the host can tell it from bad data.
pub(super) fn data_error(e: SceneError) -> JsValue {
    let error = js_sys::Error::new(&e.to_string());
    if let SceneError::TooLarge { size, .. } = e {
        error.set_name("TooLarge");
        for (name, value) in [("nodes", size.nodes), ("links", size.links)] {
            // Fails only for a frozen object, which this is not.
            let _ = js_sys::Reflect::set(&error, &name.into(), &(value as f64).into());
        }
    }
    error.into()
}
