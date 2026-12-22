//! wasm methods for the simulation controls and layout settings. Validation
//! lives in `Scene`; these only translate types.

use super::{js_error, Sociogram};
use crate::{CollisionSettings, SimulationState};
use sociogram_core::LayoutConfig;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl Sociogram {
    pub fn sim_pause(&mut self) -> Result<(), JsError> {
        self.inner_mut()?.scene.pause();
        Ok(())
    }

    pub fn sim_resume(&mut self) -> Result<(), JsError> {
        self.inner_mut()?.scene.resume();
        Ok(())
    }

    pub fn sim_start(&mut self, energy: f32) -> Result<(), JsError> {
        self.inner_mut()?.scene.start(energy).map_err(js_error)
    }

    pub fn sim_stop(&mut self) -> Result<(), JsError> {
        self.inner_mut()?.scene.stop();
        Ok(())
    }

    pub fn sim_step(&mut self) -> Result<(), JsError> {
        self.inner_mut()?.scene.step_once();
        Ok(())
    }

    /// 0 running, 1 paused, 2 stopped.
    pub fn simulation_state(&mut self) -> Result<u8, JsError> {
        Ok(match self.inner_quiet()?.scene.simulation_state() {
            SimulationState::Running => 0,
            SimulationState::Paused => 1,
            SimulationState::Stopped => 2,
        })
    }

    pub fn simulation_progress(&mut self) -> Result<f32, JsError> {
        Ok(self.inner_quiet()?.scene.progress())
    }

    pub fn simulation_energy(&mut self) -> Result<f32, JsError> {
        Ok(self.inner_quiet()?.scene.energy())
    }

    pub fn simulation_available(&mut self) -> Result<bool, JsError> {
        Ok(self.inner_quiet()?.scene.simulation_available())
    }

    /// 0 automatic, 1 on, 2 off.
    pub fn set_simulation_enabled(&mut self, mode: u8) -> Result<(), JsError> {
        let choice = match mode {
            0 => None,
            1 => Some(true),
            2 => Some(false),
            other => return Err(JsError::new(&format!("unknown simulation mode {other}"))),
        };
        self.inner_mut()?.scene.set_simulation_enabled(choice);
        Ok(())
    }

    pub fn take_ticks(&mut self) -> Result<u32, JsError> {
        Ok(self.inner_quiet()?.scene.take_ticks())
    }

    /// `[gravity, center, repulsion, link_spring, link_distance, friction, decay,
    /// collision, collision_radius, collision_padding]`.
    pub fn layout_settings(&mut self) -> Result<Vec<f32>, JsError> {
        let scene = &self.inner_quiet()?.scene;
        let (c, k) = (scene.layout_settings(), scene.collision_settings());
        Ok(vec![
            c.gravity,
            c.center,
            c.repulsion,
            c.link_spring,
            c.link_distance,
            c.friction,
            c.alpha_decay,
            k.strength,
            k.radius,
            k.padding,
        ])
    }

    /// Ten values in the order of `layout_settings`. Both groups are checked
    /// before either is applied.
    pub fn set_layout_settings(&mut self, values: &[f32]) -> Result<(), JsError> {
        let &[gravity, center, repulsion, link_spring, link_distance, friction, alpha_decay, collision, collision_radius, collision_padding] =
            values
        else {
            return Err(JsError::new("layout settings need exactly 10 values"));
        };
        let inner = self.inner_mut()?;
        let settings = LayoutConfig {
            gravity,
            center,
            repulsion,
            link_spring,
            link_distance,
            friction,
            alpha_decay,
            ..inner.scene.layout_settings()
        };
        let collision = CollisionSettings {
            strength: collision,
            radius: collision_radius,
            padding: collision_padding,
        };
        settings.validate().map_err(|e| JsError::new(&e.0))?;
        collision.validate().map_err(js_error)?;
        inner
            .scene
            .set_layout_settings(settings)
            .map_err(js_error)?;
        inner
            .scene
            .set_collision_settings(&inner.ctx.device, collision)
            .map_err(js_error)
    }
}
