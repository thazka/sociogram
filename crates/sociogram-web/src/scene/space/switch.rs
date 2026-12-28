//! Changing between the plane and space. The picture never jumps: a scene
//! enters space seen from the front and without depth, which looks like the
//! plane, and turns from there; it leaves the same way.

use super::super::camera_move::check_duration;
use super::super::interaction::invalid;
use super::super::simulation::SimulationState;
use super::super::{bounds, Layout, Scene, SceneError, FIT_PADDING_PX};
use super::{joined, thin, Move, Space};
use sociogram_core::{Camera, Camera3, PickIndex};

/// How thick a flat graph is, as a share of its size, when the layout is to
/// spread it in space: enough to unfold without folds.
const THICKNESS: f32 = 0.1;

impl Scene {
    /// 2 or 3; while it changes, what it changes to.
    pub fn dimensions(&self) -> u32 {
        match &self.space {
            Some(space) if !space.is_leaving() => 3,
            _ => 2,
        }
    }

    /// Show the graph in the plane (2) or in space (3), with an animation. The
    /// layout starts again with the new dimension unless it is paused, stopped
    /// or switched off. Fails for 3 without a GPU.
    pub fn set_dimensions(&mut self, dimensions: u32, duration_ms: f32) -> Result<(), SceneError> {
        check_duration(duration_ms)?;
        if dimensions != 2 && dimensions != 3 {
            return Err(invalid("a graph has 2 or 3 dimensions"));
        }
        if dimensions == 3 && !self.on_gpu() {
            return Err(invalid("three dimensions need WebGPU"));
        }
        if dimensions == self.dimensions() {
            return Ok(());
        }
        self.end_drag();
        self.motion.camera_moved();
        if dimensions == 2 {
            self.leave_space(duration_ms);
            return Ok(());
        }
        if self.space.is_none() {
            self.enter_space()?;
        }
        // Also when it was on its way out: it turns round.
        let Some(space) = &mut self.space else {
            return Ok(());
        };
        let to = Camera3 {
            target: space.camera.target,
            zoom: space.camera.zoom,
            ..self.space_look.start(space.camera.viewport)
        };
        space.moving = Some(Move::new(space.camera, to, duration_ms));
        if self.auto_fit {
            self.fit_to_space();
        }
        Ok(())
    }

    /// From the plane into space, without any change to the picture.
    fn enter_space(&mut self) -> Result<(), SceneError> {
        self.camera_move = None;
        let camera = Camera3 {
            target: [self.camera.center[0], self.camera.center[1], 0.0],
            zoom: self.camera.zoom,
            fov: self.space_look.fov,
            relief: 0.0,
            ..Camera3::new(self.camera.viewport)
        };
        let mut positions = Vec::new();
        if let (Some(graph), Some(old)) = (&self.graph, &self.layout) {
            let depths = if self.depths.len() == self.snapshot.len() {
                std::mem::take(&mut self.depths)
            } else {
                let moves = self.simulation_available();
                thin(&self.snapshot, if moves { THICKNESS } else { 0.001 })
            };
            positions = joined(&self.snapshot, &depths);
            let layout = self.new_layout3(graph, &positions, old.space_half())?;
            self.replace_layout(layout)?;
        }
        self.space = Some(Space::new(camera, positions));
        self.readback = None;
        self.project();
        Ok(())
    }

    /// Turn to the front, take the depth away and go on in the plane.
    fn leave_space(&mut self, duration_ms: f32) {
        let auto_fit = self.auto_fit;
        let Some(space) = &mut self.space else { return };
        let mut to = Camera3 {
            yaw: 0.0,
            pitch: 0.0,
            relief: 0.0,
            ..space.camera
        };
        if auto_fit {
            // Where the plane will fit it.
            let flat: Vec<_> = space.positions.iter().map(|p| [p[0], p[1]]).collect();
            if let Some((lo, hi)) = bounds(&flat) {
                let mut camera = Camera::new(space.camera.viewport);
                camera.fit_bounds(lo, hi, FIT_PADDING_PX);
                to.target = [camera.center[0], camera.center[1], 0.0];
                to.zoom = camera.zoom;
            }
        }
        space.spin = None;
        let mut leaving = Move::new(space.camera, to, duration_ms);
        leaving.then_flat = true;
        space.moving = Some(leaving);
    }

    /// Be in the plane at once if the scene is on its way there.
    pub(in crate::scene) fn finish_leaving(&mut self) {
        if self.space.as_ref().is_some_and(Space::is_leaving) {
            self.settle_in_plane();
        }
    }

    /// The end of leaving: the same picture, but in the plane.
    pub(super) fn settle_in_plane(&mut self) {
        let Some(space) = self.space.take() else {
            return;
        };
        let end = space.moving.map_or(space.camera, |m| m.to);
        self.camera = Camera {
            center: [end.target[0], end.target[1]],
            zoom: end.zoom,
            viewport: space.camera.viewport,
        };
        self.depths = space.positions.iter().map(|p| p[2]).collect();
        self.snapshot = space.positions.iter().map(|p| [p[0], p[1]]).collect();
        self.snapshot_version += 1;
        self.pick = PickIndex::build(&self.snapshot, 16.0);
        self.pick_state = Default::default();
        self.readback = None;
        self.painter.leave_space();
        if let Err(e) = self.flat_layout() {
            // It fails only for what the same graph was not refused for before.
            debug_assert!(false, "no layout in the plane: {e}");
        }
    }

    fn flat_layout(&mut self) -> Result<(), SceneError> {
        let (Some(graph), Some(old)) = (&mut self.graph, &self.layout) else {
            return Ok(());
        };
        graph.set_positions(self.snapshot.clone())?;
        let mut config = self.options.layout;
        if self.options.auto_space {
            config.space_half = old.space_half();
        }
        let mut layout = self.backend.new_layout(graph, config)?;
        let clusters = &self.clusters;
        if clusters.count > 0 {
            layout.set_clusters(
                &clusters.ids,
                clusters.count,
                &clusters.fixed,
                clusters.strength,
            )?;
        }
        self.replace_layout(layout)?;
        self.sync_collision()
    }

    /// Go on with a layout of the same graph in other dimensions.
    fn replace_layout(&mut self, mut layout: Layout) -> Result<(), SceneError> {
        layout.set_pinned(&self.interaction.pinned)?;
        // A settled graph has to find its place again too; one that the host or
        // the user keeps still stays as it is.
        let energy = if self.moves_by_itself() {
            1.0
        } else {
            self.energy()
        };
        layout.set_energy(energy);
        self.painter.set_positions(&layout);
        self.layout = Some(layout);
        Ok(())
    }

    fn moves_by_itself(&self) -> bool {
        self.simulation_available()
            && !self.is_halted()
            && self.simulation_state() != SimulationState::Paused
    }
}
