//! Colour and size strategies for the JavaScript side. The host turns its data
//! into numbers and colours; the engine does the numeric work (degrees,
//! percentiles, parallel links, scales, palettes) and writes the GPU buffers.
//! Strategy codes are those of `sociogram_core::style`. Colours are flat RGBA.
//! Input checks live in `Scene`, so every method here is safe against bad input.

use super::{js_error, Sociogram};
use wasm_bindgen::prelude::*;

/// `NaN` means "not given".
fn given(v: f32) -> Option<f32> {
    (!v.is_nan()).then_some(v)
}

pub(super) fn quantiles_of(low: f32, high: f32) -> Option<[f32; 2]> {
    (!(low.is_nan() && high.is_nan())).then_some([low, high])
}

#[wasm_bindgen]
impl Sociogram {
    /// Number of links of the current graph (self-loops included).
    pub fn edge_count(&mut self) -> Result<u32, JsError> {
        Ok(self.inner_quiet()?.scene.edge_count() as u32)
    }

    /// Node sizes by strategy. `min` and `max` both `NaN` use the default range,
    /// `default` `NaN` the default size.
    #[allow(clippy::too_many_arguments)]
    pub fn style_node_sizes(
        &mut self,
        mode: u8,
        values: &[f32],
        min: f32,
        max: f32,
        default: f32,
        low: f32,
        high: f32,
    ) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .style_node_sizes_within(
                &inner.ctx.device,
                mode,
                values,
                [min, max],
                given(default),
                quantiles_of(low, high),
            )
            .map_err(js_error)
    }

    /// Node colours by strategy. `direct` is one RGBA per node, `palette` any
    /// number of RGBA colours (none: the built-in palette), `unknown` and
    /// `default` one RGBA colour or nothing.
    #[allow(clippy::too_many_arguments)]
    pub fn style_node_colors(
        &mut self,
        mode: u8,
        values: &[f32],
        direct: &[f32],
        palette: &[f32],
        unknown: &[f32],
        default: &[f32],
        low: f32,
        high: f32,
    ) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .style_node_colors_within(
                &inner.ctx.device,
                mode,
                values,
                direct,
                palette,
                unknown,
                default,
                quantiles_of(low, high),
            )
            .map_err(js_error)
    }

    /// Link colours by strategy, one value or colour per link.
    pub fn style_link_colors(
        &mut self,
        mode: u8,
        values: &[f32],
        direct: &[f32],
        palette: &[f32],
        unknown: &[f32],
        default: &[f32],
    ) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .style_link_colors(
                &inner.ctx.device,
                mode,
                values,
                direct,
                palette,
                unknown,
                default,
            )
            .map_err(js_error)
    }

    /// Link widths by strategy, one value per link.
    pub fn style_link_widths(
        &mut self,
        mode: u8,
        values: &[f32],
        min: f32,
        max: f32,
        default: f32,
    ) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .style_link_widths(&inner.ctx.device, mode, values, [min, max], given(default))
            .map_err(js_error)
    }

    pub fn reset_node_sizes(&mut self) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner.scene.reset_node_sizes(&inner.ctx.device);
        Ok(())
    }

    pub fn reset_node_colors(&mut self) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner.scene.reset_node_colors(&inner.ctx.device);
        Ok(())
    }

    pub fn reset_link_colors(&mut self) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner.scene.reset_link_colors(&inner.ctx.device);
        Ok(())
    }

    pub fn reset_link_widths(&mut self) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner.scene.reset_link_widths(&inner.ctx.device);
        Ok(())
    }
}
