//! Simulation controls for a [`Scene`]: pause, start, stop, single step, the
//! on/off switch and the force settings. The state is derived from the flags
//! and the layout energy; it is never stored separately.

use super::{Scene, SceneError};
use sociogram_core::LayoutConfig;
use sociogram_gpu::GpuError;
use std::sync::atomic::Ordering;
use std::sync::Arc;

/// Energy the layout is warmed to when the settings change.
const SETTINGS_HEAT: f32 = 0.3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SimulationState {
    Running,
    Paused,
    Stopped,
}

/// What `frame` should do with the layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StepPlan {
    Idle,
    /// Normal steps (stops early once the layout has cooled down).
    Run,
    /// One requested step.
    Single,
    /// Only the dragged node moves.
    HeldOnly,
}

#[derive(Debug, Default)]
pub(super) struct SimulationControl {
    paused: bool,
    /// Stopped by `stop` or `step_once`.
    halted: bool,
    step_pending: bool,
    ticks: u32,
    /// The host's choice; `None` = automatic.
    choice: Option<bool>,
    /// Facts about the current data, for the automatic choice.
    has_links: bool,
    has_positions: bool,
}

impl SimulationControl {
    fn enabled(&self) -> bool {
        self.choice.unwrap_or(self.has_links || !self.has_positions)
    }

    /// The layout may not step on its own.
    fn frozen(&self) -> bool {
        !self.enabled() || self.paused || self.halted
    }

    fn restart_flags(&mut self) {
        self.paused = false;
        self.halted = false;
        self.step_pending = false;
    }
}

impl Scene {
    /// New data: running again, the host's on/off choice kept.
    pub(super) fn reset_simulation(&mut self, has_links: bool, has_positions: bool) {
        self.simulation = SimulationControl {
            choice: self.simulation.choice,
            has_links,
            has_positions,
            ..Default::default()
        };
    }

    /// The graph changed: warm the layout a little, so added nodes settle
    /// without shaking the rest. A paused or stopped simulation stays so.
    pub(super) fn warm_after_change(
        &mut self,
        has_links: bool,
        energy: f32,
        impulse: Option<f32>,
    ) -> f32 {
        self.simulation.has_links = has_links;
        if self.simulation.paused || self.simulation.halted || !self.simulation.enabled() {
            energy
        } else {
            energy.max(impulse.unwrap_or(SETTINGS_HEAT))
        }
    }

    pub fn simulation_available(&self) -> bool {
        self.layout.is_some() && self.simulation.enabled()
    }

    /// Switch the simulation on or off; `None` returns to the automatic rule
    /// (on when there are links or the data has no positions).
    pub fn set_simulation_enabled(&mut self, choice: Option<bool>) {
        let was = self.simulation.enabled();
        self.simulation.choice = choice;
        if !was && self.simulation.enabled() {
            self.simulation.restart_flags();
            if let Some(l) = &mut self.layout {
                l.set_energy(1.0);
            }
        }
    }

    /// Cooled down. A held node keeps the layout awake only when the drag has heat.
    fn cooled(&self) -> bool {
        self.layout.as_ref().is_none_or(|l| {
            l.alpha() < l.settings().alpha_min
                && !(l.has_hold() && self.interaction.drag_heat > 0.0)
        })
    }

    /// Heat for the drag hold: none while the simulation may not move, so a drag
    /// never raises the energy of a paused, stopped or switched-off layout.
    pub(super) fn hold_heat(&self) -> f32 {
        if self.simulation.frozen() {
            0.0
        } else {
            self.interaction.drag_heat
        }
    }

    pub fn simulation_state(&self) -> SimulationState {
        if self.simulation.paused && self.simulation_available() {
            return SimulationState::Paused;
        }
        if !self.simulation_available() || self.simulation.halted || self.cooled() {
            SimulationState::Stopped
        } else {
            SimulationState::Running
        }
    }

    /// Layout energy (alpha), 0..=1.
    pub fn energy(&self) -> f32 {
        self.layout.as_ref().map_or(0.0, |l| l.alpha())
    }

    /// 0 at full energy, 1 once the layout has cooled down (or cannot run).
    pub fn progress(&self) -> f32 {
        if !self.simulation_available() {
            return 1.0;
        }
        let min = self.layout_settings().alpha_min;
        let energy = self.energy();
        if energy < min {
            return 1.0;
        }
        ((1.0 - energy) / (1.0 - min)).clamp(0.0, 1.0)
    }

    /// Stopped, not just cooled down.
    pub(super) fn is_halted(&self) -> bool {
        self.simulation.halted
    }

    pub fn pause(&mut self) {
        if self.simulation_state() == SimulationState::Running {
            self.simulation.paused = true;
        }
    }

    pub fn resume(&mut self) {
        self.simulation.paused = false;
    }

    /// Run with exactly this energy (0..=1); 0 is over at once.
    pub fn start(&mut self, energy: f32) -> Result<(), SceneError> {
        if !(0.0..=1.0).contains(&energy) {
            return Err(SceneError::Gpu(GpuError::InvalidInput(format!(
                "energy {energy} is not in 0..=1"
            ))));
        }
        if self.simulation_available() {
            self.simulation.restart_flags();
            if let Some(l) = &mut self.layout {
                l.set_energy(energy);
            }
        }
        Ok(())
    }

    /// Restart the layout cooling so the graph moves again.
    pub fn reheat(&mut self) {
        // 1.0 is always valid.
        let _ = self.start(1.0);
    }

    pub fn stop(&mut self) {
        if self.simulation_available() {
            self.simulation.restart_flags();
            self.simulation.halted = true;
            if let Some(l) = &mut self.layout {
                l.set_energy(0.0);
            }
        }
    }

    /// One layout step on the next frame, then stopped. The energy is kept, so
    /// stepping again keeps working. Repeated calls before the frame merge.
    pub fn step_once(&mut self) {
        if self.simulation_available() {
            self.simulation.restart_flags();
            self.simulation.halted = true;
            self.simulation.step_pending = true;
        }
    }

    /// Layout steps taken since the last call.
    pub fn take_ticks(&mut self) -> u32 {
        std::mem::take(&mut self.simulation.ticks)
    }

    pub fn layout_settings(&self) -> LayoutConfig {
        self.layout
            .as_ref()
            .map_or(self.options.layout.base, |l| l.settings())
    }

    /// Change the force settings (kept for later data too). Unless paused or
    /// switched off, the layout is warmed so a settled graph reacts.
    pub fn set_layout_settings(&mut self, settings: LayoutConfig) -> Result<(), SceneError> {
        settings
            .validate()
            .map_err(|e| SceneError::Gpu(GpuError::InvalidInput(e.0)))?;
        // Unchanged values must not warm the layout: hosts (for example a React
        // prop written inline) may apply the same settings over and over.
        if settings == self.layout_settings() {
            return Ok(());
        }
        if let Some(l) = &mut self.layout {
            l.set_settings(settings)?;
        }
        self.options.layout.base = settings;
        self.warm_layout();
        Ok(())
    }

    /// Unless paused or switched off, warm the layout so a settled graph reacts.
    pub(super) fn warm_layout(&mut self) {
        if !self.simulation.paused && self.simulation_available() {
            self.simulation.restart_flags();
            if let Some(l) = &mut self.layout {
                l.set_energy(l.alpha().max(SETTINGS_HEAT));
            }
        }
    }

    /// A drag with heat restarts a paused or stopped simulation.
    pub(super) fn restart_for_drag(&mut self, heat: f32) {
        if heat > 0.0 && self.simulation_available() {
            self.simulation.restart_flags();
        }
    }

    /// Whether the next frame changes the picture by itself: layout steps will
    /// run or a held node is being placed. A still picture needs no new frame
    /// until something else (camera, data, selection, size) changes.
    pub fn is_animating(&self) -> bool {
        self.is_camera_moving() || self.step_plan() != StepPlan::Idle
    }

    /// Whether the picture only waits for a layout step the GPU is still working
    /// on. Drawing now would repeat the last frame, and the next step would have
    /// to queue behind it: on a large graph that slows the layout many times.
    pub fn awaits_layout(&self) -> bool {
        !self.is_camera_moving()
            && self.step_plan() != StepPlan::Idle
            && self.layout_busy.load(Ordering::Acquire)
    }

    pub(super) fn step_plan(&self) -> StepPlan {
        let Some(layout) = &self.layout else {
            return StepPlan::Idle;
        };
        if self.simulation.enabled() && self.simulation.step_pending {
            StepPlan::Single
        } else if self.simulation.frozen() || self.cooled() {
            if layout.has_hold() {
                StepPlan::HeldOnly
            } else {
                StepPlan::Idle
            }
        } else {
            StepPlan::Run
        }
    }

    /// Record that the planned steps ran.
    pub(super) fn steps_taken(&mut self, count: u32) {
        self.simulation.step_pending = false;
        self.simulation.ticks = self.simulation.ticks.saturating_add(count);
    }

    /// Run the layout steps this frame calls for (see [`StepPlan`]).
    pub(super) fn advance_layout(&mut self) {
        let plan = self.step_plan();
        // Back-pressure: never queue a new batch of layout steps while the
        // previous one is still running. Without this the CPU submits work
        // faster than the GPU finishes it, the queue grows without bound and a
        // single frame can stall for many seconds on large graphs.
        if plan == StepPlan::Idle || self.layout_busy.load(Ordering::Acquire) {
            return;
        }
        if self.yields_to_camera() {
            return;
        }
        let (Some(layout), Some(graph)) = (&mut self.layout, &self.graph) else {
            return;
        };
        let mut ticks = 0;
        let mut moved = false;
        match plan {
            StepPlan::Idle => {}
            StepPlan::HeldOnly => {
                layout.step_held_only();
                moved = true;
            }
            StepPlan::Single => {
                layout.step(graph);
                (ticks, moved) = (1, true);
            }
            StepPlan::Run => {
                for _ in 0..self.options.steps_per_frame {
                    if layout.is_settled() {
                        break;
                    }
                    layout.step(graph);
                    (ticks, moved) = (ticks + 1, true);
                }
            }
        }
        if !moved {
            return;
        }
        self.painter.set_positions(layout);
        self.snapshot_stale = true;
        self.layout_busy.store(true, Ordering::Release);
        let busy = Arc::clone(&self.layout_busy);
        self.backend
            .when_done(move || busy.store(false, Ordering::Release));
        self.steps_taken(ticks);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SceneOptions;
    use sociogram_core::GraphData;

    #[test]
    fn a_running_step_leaves_nothing_new_to_draw_unless_the_camera_moves() {
        let Some(ctx) = pollster::block_on(sociogram_gpu::testing::test_context()) else {
            return;
        };
        let format = wgpu::TextureFormat::Rgba8Unorm;
        let mut s = Scene::new(
            &ctx.device,
            &ctx.queue,
            format,
            [200.0, 100.0],
            SceneOptions::default(),
        );
        let data = GraphData {
            node_count: 2,
            edges: vec![[0, 1]],
            ..Default::default()
        };
        s.set_data(data).unwrap();
        assert!(!s.awaits_layout(), "no step was started yet");
        // Set by hand: the GPU may finish so small a step before we look.
        s.layout_busy.store(true, Ordering::Release);
        assert!(s.awaits_layout());
        s.fit_view(200.0, 0.1).unwrap();
        assert!(!s.awaits_layout(), "a moving camera changes the picture");
        s.camera_move = None;
        s.stop();
        assert!(!s.awaits_layout(), "a still picture waits for nothing");
        s.set_drag_heat(0.0).unwrap();
        let at = s.node_screen_position(0).unwrap();
        assert!(s.begin_drag(at[0], at[1]).is_some());
        assert!(s.awaits_layout(), "a held node moves with its next step");
    }
}
