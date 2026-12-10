//! Link hovering and focus for the JavaScript side. The delay and the events
//! are in TypeScript. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use wasm_bindgen::prelude::*;

/// `-1` is no link.
fn index(i: i32) -> Option<usize> {
    usize::try_from(i).ok()
}

#[wasm_bindgen]
impl Sociogram {
    /// The link under a drawing-buffer pixel position, or -1.
    pub fn pick_link(&mut self, x: f32, y: f32) -> Result<i32, JsError> {
        Ok(self
            .inner_quiet()?
            .scene
            .pick_link(x, y)
            .map_or(-1, |i| i as i32))
    }

    /// Search for links with grids from now on (slower to start, much faster after).
    pub fn set_link_index(&mut self, enabled: bool) -> Result<(), JsError> {
        self.inner_quiet()?.scene.set_link_index(enabled);
        Ok(())
    }

    /// The two nodes a link joins, or nothing for an unknown link.
    pub fn link_ends(&mut self, link: u32) -> Result<Vec<u32>, JsError> {
        Ok(self
            .inner_quiet()?
            .scene
            .link_ends(link as usize)
            .map_or_else(Vec::new, |e| e.to_vec()))
    }

    /// Draw this link wider (and in the hover colour); -1 for none.
    pub fn set_hovered_link(&mut self, link: i32) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_hovered_link(&inner.ctx.device, index(link))
            .map_err(js_error)
    }

    /// Draw this link wider; -1 for none.
    pub fn set_focused_link(&mut self, link: i32) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_focused_link(&inner.ctx.device, index(link))
            .map_err(js_error)
    }

    /// The focused link, or -1.
    pub fn focused_link(&mut self) -> Result<i32, JsError> {
        Ok(self
            .inner_quiet()?
            .scene
            .focused_link()
            .map_or(-1, |i| i as i32))
    }

    /// `[r, g, b, a, hover width, focus width]`; the colour `NaN` for the link's own.
    pub fn set_link_emphasis(&mut self, values: &[f32]) -> Result<(), JsError> {
        let [r, g, b, a, hover, focus] = values else {
            return Err(JsError::new("the emphasis has 6 values"));
        };
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_link_emphasis(&inner.ctx.device, [*r, *g, *b, *a], *hover, *focus)
            .map_err(js_error)
    }
}
