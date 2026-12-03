//! The look of links for the JavaScript side. Input checks live in `Scene` and
//! `sociogram_core::links`, so every method here is safe against bad input.

use super::{js_error, Sociogram};
use sociogram_core::links::LinkLook;
use wasm_bindgen::prelude::*;

/// Number of values in the flat form of the look.
const LOOK_VALUES: usize = 11;

fn flag(on: bool) -> f32 {
    if on {
        1.0
    } else {
        0.0
    }
}

/// `[curved, segments (0 = automatic), weight, distance, arrow scale, opacity,
/// width scale, scale with zoom, dash length, dash gap, gradient]`.
fn flatten(look: &LinkLook) -> [f32; LOOK_VALUES] {
    [
        flag(look.curved),
        look.curve_segments as f32,
        look.curve_weight,
        look.curve_distance,
        look.arrow_scale,
        look.opacity,
        look.width_scale,
        flag(look.scale_with_zoom),
        look.dash_length,
        look.dash_gap,
        flag(look.gradient),
    ]
}

fn parse(v: &[f32]) -> Result<LinkLook, JsError> {
    if v.len() != LOOK_VALUES {
        return Err(JsError::new(&format!(
            "the link look has {LOOK_VALUES} values, got {}",
            v.len()
        )));
    }
    let segments = v[1];
    if !(0.0..=1000.0).contains(&segments) || segments.fract() != 0.0 {
        return Err(JsError::new("curve segments must be a whole number"));
    }
    Ok(LinkLook {
        curved: v[0] != 0.0,
        curve_segments: segments as u32,
        curve_weight: v[2],
        curve_distance: v[3],
        arrow_scale: v[4],
        opacity: v[5],
        width_scale: v[6],
        scale_with_zoom: v[7] != 0.0,
        dash_length: v[8],
        dash_gap: v[9],
        gradient: v[10] != 0.0,
    })
}

#[wasm_bindgen]
impl Sociogram {
    pub fn link_look(&mut self) -> Result<Vec<f32>, JsError> {
        Ok(flatten(&self.inner_quiet()?.scene.link_look()).to_vec())
    }

    pub fn set_link_look(&mut self, values: &[f32]) -> Result<(), JsError> {
        let look = parse(values)?;
        self.inner_mut()?
            .scene
            .set_link_look(look)
            .map_err(js_error)
    }

    /// One pattern per link (0 solid, 1 dashed, 2 dotted), or none for all solid.
    pub fn set_link_patterns(&mut self, patterns: &[u8]) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_link_patterns(&inner.ctx.device, patterns)
            .map_err(js_error)
    }

    /// One flag per link (1 arrow), or none for no arrows.
    pub fn set_link_arrows(&mut self, arrows: &[u8]) -> Result<(), JsError> {
        let inner = self.inner_mut()?;
        inner
            .scene
            .set_link_arrows(&inner.ctx.device, arrows)
            .map_err(js_error)
    }
}
