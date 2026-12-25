//! Link hovering and focus for the JavaScript side. The delay and the events
//! are in TypeScript. Input checks live in `Scene`.

use super::{js_error, Sociogram};
use crate::LinkClickSelection;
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

    /// The nodes linked to `node`, each once. An error for a node that does not exist.
    pub fn neighbors(&mut self, node: u32) -> Result<Vec<u32>, JsError> {
        self.inner_quiet()?
            .scene
            .neighbors(node as usize)
            .ok_or_else(|| JsError::new("no such node"))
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

    /// Grey out every link not listed; an empty list greys all of them.
    pub fn set_link_highlight(&mut self, links: &[u32]) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_link_highlight(&inner.ctx.device, &inner.ctx.queue, Some(links))
            .map_err(js_error)
    }

    /// Draw every link normally again.
    pub fn clear_link_highlight(&mut self) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_link_highlight(&inner.ctx.device, &inner.ctx.queue, None)
            .map_err(js_error)
    }

    /// Grey out every link the filters do not leave.
    pub fn set_link_filter(&mut self, links: &[u32]) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_link_filter(&inner.ctx.device, &inner.ctx.queue, Some(links))
            .map_err(js_error)
    }

    /// No filter is about links.
    pub fn clear_link_filter(&mut self) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_link_filter(&inner.ctx.device, &inner.ctx.queue, None)
            .map_err(js_error)
    }

    /// What a click on a link selects: 0 = the link and its nodes, 1 = the
    /// link alone, 2 = nothing.
    pub fn set_link_click_selection(&mut self, mode: u8) -> Result<(), JsError> {
        let mode = match mode {
            0 => LinkClickSelection::WithEnds,
            1 => LinkClickSelection::Only,
            2 => LinkClickSelection::Off,
            _ => return Err(JsError::new("unknown link click mode")),
        };
        self.inner_quiet()?.scene.set_link_click_selection(mode);
        Ok(())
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
