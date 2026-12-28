//! Moving the camera around a graph in space, at once or as an animation. Like
//! in the plane, any input from the user ends an animation where it is.

use super::super::camera_move::{check_duration, check_padding, ease_in_out};
use super::super::interaction::invalid;
use super::super::{Scene, SceneError, FIT_PADDING_PX};
use super::{Space, SpaceLook};
use sociogram_core::camera::{MAX_ZOOM, MIN_ZOOM};
use sociogram_core::camera3::nearest_turn;
use sociogram_core::Camera3;

/// The angles from which a graph is seen first: a little from the side and from
/// above, so that its depth can be seen.
const START_YAW: f32 = 0.5;
const START_PITCH: f32 = 0.3;
/// A turn that was let go of has lost about two thirds of its speed after this
/// long, and is over below this speed (pixels per millisecond).
const SPIN_MS: f64 = 300.0;
const SPIN_OVER: f32 = 0.01;
/// A frame that takes longer, like the first one in space with its shaders, holds
/// an animation up instead of making it jump.
const LONGEST_FRAME_MS: f64 = 100.0;
/// How long the depth of the picture takes to appear when nothing animates it.
const RISE_MS: f32 = 400.0;
/// Faster than this is a glitch of the pointer.
const SPIN_MOST: f32 = 10.0;
/// Zooming aims at a node this close to the pointer, in pixels.
const AIM_PX: f32 = 40.0;

impl SpaceLook {
    /// The camera a graph is seen with first.
    pub(super) fn start(&self, viewport: [f32; 2]) -> Camera3 {
        Camera3 {
            yaw: START_YAW,
            pitch: START_PITCH,
            fov: self.fov,
            ..Camera3::new(viewport)
        }
    }
}

/// An animation from one camera to another. Viewport and field of view are
/// always those of the scene.
#[derive(Debug, Clone, Copy)]
pub(super) struct Move {
    from: Camera3,
    pub(super) to: Camera3,
    duration_ms: f64,
    elapsed_ms: f64,
    last_ms: Option<f64>,
    /// Go on in the plane when it is over.
    pub(super) then_flat: bool,
}

impl Move {
    pub(super) fn new(from: Camera3, mut to: Camera3, duration_ms: f32) -> Self {
        to.yaw = nearest_turn(from.yaw, to.yaw);
        Move {
            from,
            to,
            duration_ms: f64::from(duration_ms),
            elapsed_ms: 0.0,
            last_ms: None,
            then_flat: false,
        }
    }

    /// The camera at a time, and whether the move is over.
    fn sample(&mut self, now_ms: f64) -> (Camera3, bool) {
        let step = now_ms - self.last_ms.replace(now_ms).unwrap_or(now_ms);
        self.elapsed_ms += step.clamp(0.0, LONGEST_FRAME_MS);
        let t = (self.elapsed_ms / self.duration_ms).min(1.0) as f32;
        // A duration of 0 divides 0 by 0 and is over at once.
        if t.is_nan() || t >= 1.0 {
            return (self.to, true);
        }
        let (a, b, e) = (self.from, self.to, ease_in_out(t));
        let mix = |a: f32, b: f32, e: f32| a + (b - a) * e;
        // As in the plane: a steady zoom, and the target follows it.
        let zoom = a.zoom * (b.zoom / a.zoom).powf(e);
        let (far, near) = (1.0 / a.zoom, 1.0 / b.zoom);
        let s = if (far - near).abs() > 1e-3 * far.max(near) {
            ((far - 1.0 / zoom) / (far - near)).clamp(0.0, 1.0)
        } else {
            e
        };
        let camera = Camera3 {
            target: std::array::from_fn(|k| mix(a.target[k], b.target[k], s)),
            yaw: mix(a.yaw, b.yaw, e),
            pitch: mix(a.pitch, b.pitch, e),
            zoom,
            relief: mix(a.relief, b.relief, e),
            ..a
        };
        (camera, false)
    }
}

/// A turn that goes on after it was let go of.
#[derive(Debug, Clone, Copy)]
pub(super) struct Spin {
    /// Pixels per millisecond.
    speed: [f32; 2],
    at_ms: Option<f64>,
}

impl Space {
    /// The camera moved: what is on screen has to be worked out again.
    pub(super) fn look_from(&mut self, camera: Camera3) {
        self.camera = Camera3 {
            viewport: self.camera.viewport,
            fov: self.camera.fov,
            ..camera
        };
        self.stale = true;
    }

    /// Follow a running animation or a spin. Returns whether the camera moved
    /// and whether the scene has to go on in the plane now.
    fn advance(&mut self, now_ms: f64) -> (bool, bool) {
        if let Some(mut moving) = self.moving {
            let (camera, over) = moving.sample(now_ms);
            self.look_from(camera);
            self.moving = (!over).then_some(moving);
            return (true, over && moving.then_flat);
        }
        if self.camera.relief < 1.0 {
            // The user cut the change from the plane short: the depth comes on its own.
            let last = self.rising_ms.replace(now_ms).unwrap_or(now_ms);
            let more = (now_ms - last).max(0.0) as f32 / RISE_MS;
            self.camera.relief = (self.camera.relief + more).min(1.0);
            self.stale = true;
            if self.spin.is_none() {
                return (true, false);
            }
        }
        let Some(mut spin) = self.spin else {
            return (false, false);
        };
        let dt = now_ms - *spin.at_ms.get_or_insert(now_ms);
        spin.at_ms = Some(now_ms);
        let left = (-dt.max(0.0) / SPIN_MS).exp() as f32;
        let way = SPIN_MS as f32 * (1.0 - left);
        self.camera
            .turn_by_pixels(spin.speed[0] * way, spin.speed[1] * way);
        self.stale = true;
        spin.speed = spin.speed.map(|v| v * left);
        let going = spin.speed[0].hypot(spin.speed[1]) > SPIN_OVER;
        self.spin = going.then_some(spin);
        (true, false)
    }
}

impl Scene {
    pub fn camera3(&self) -> Option<&Camera3> {
        self.space.as_ref().map(|s| &s.camera)
    }

    pub(in crate::scene) fn advance_camera3(&mut self, now_ms: f64) -> bool {
        let (moved, arrived) = match &mut self.space {
            Some(space) => space.advance(now_ms),
            None => return false,
        };
        if moved {
            self.motion.camera_moved();
        }
        if arrived {
            self.settle_in_plane();
        }
        moved
    }

    /// Input of the user or a call of the host: what the camera was doing by
    /// itself is over. A change to the plane is finished at once, and then
    /// there is no space any more.
    pub(in crate::scene) fn take_camera3(&mut self) -> Option<&mut Space> {
        self.auto_fit = false;
        self.motion.camera_moved();
        self.finish_leaving();
        let space = self.space.as_mut()?;
        space.moving = None;
        space.rising_ms = None;
        space.spin = None;
        space.stale = true;
        Some(space)
    }

    /// See [`Scene::pan_by_pixels`]. Returns false in the plane.
    pub(in crate::scene) fn pan3(&mut self, dx: f32, dy: f32) -> bool {
        let space = self.take_camera3();
        space.map(|s| s.camera.pan_by_pixels(dx, dy)).is_some()
    }

    /// See [`Scene::zoom_at`]. Goes to (or away from) what is at the pointer,
    /// however deep in the graph that is. Returns false in the plane.
    pub(in crate::scene) fn zoom3(&mut self, factor: f32, x: f32, y: f32) -> bool {
        let aim = self.pick3(x, y, AIM_PX);
        let Some(space) = self.take_camera3() else {
            return false;
        };
        let node = aim.and_then(|i| space.camera.project(space.positions[i]));
        let far = node.map_or(space.camera.distance(), |q| q.far);
        let anchor = space.camera.screen_to_world([x, y], far);
        space.camera.zoom_at(factor, anchor);
        true
    }

    /// Turn the graph by a pixel delta of the pointer. Does nothing in the plane.
    pub fn turn_by_pixels(&mut self, dx: f32, dy: f32) {
        if dx.is_finite() && dy.is_finite() && self.space.is_some() {
            if let Some(space) = self.take_camera3() {
                space.camera.turn_by_pixels(dx, dy);
            }
        }
    }

    /// Let go of a turn: it goes on with this speed (pixels per millisecond)
    /// and slows down.
    pub fn spin(&mut self, vx: f32, vy: f32) {
        if !(vx.is_finite() && vy.is_finite()) || self.space.is_none() {
            return;
        }
        let speed = [vx, vy].map(|v| v.clamp(-SPIN_MOST, SPIN_MOST));
        if let Some(space) = self.take_camera3() {
            space.spin = Some(Spin { speed, at_ms: None });
        }
    }

    /// Look from these angles (radians), around the point that is in the middle.
    pub fn set_orbit(&mut self, yaw: f32, pitch: f32, duration_ms: f32) -> Result<(), SceneError> {
        check_duration(duration_ms)?;
        if !(yaw.is_finite() && pitch.is_finite()) {
            return Err(invalid("angles must be finite numbers"));
        }
        let quarter = std::f32::consts::FRAC_PI_2;
        if !(-quarter * 1.0001..=quarter * 1.0001).contains(&pitch) {
            return Err(invalid("the angle up must be from -90 to 90 degrees"));
        }
        self.go(duration_ms, |to| {
            to.yaw = yaw % std::f32::consts::TAU;
            to.pitch = pitch.clamp(-quarter, quarter);
        });
        Ok(())
    }

    /// Move the camera to where `change` puts it.
    fn go(&mut self, duration_ms: f32, change: impl FnOnce(&mut Camera3)) {
        let Some(space) = self.take_camera3() else {
            return;
        };
        let mut to = space.camera;
        to.relief = 1.0;
        change(&mut to);
        to.zoom = to.zoom.clamp(MIN_ZOOM, MAX_ZOOM);
        if duration_ms > 0.0 {
            space.moving = Some(Move::new(space.camera, to, duration_ms));
        } else {
            space.look_from(to);
        }
    }

    /// Go to a target and a zoom, or stay with what is `None`. Returns false in
    /// the plane.
    pub(in crate::scene) fn go_to3(
        &mut self,
        target: Option<[f32; 3]>,
        zoom: Option<f32>,
        duration_ms: f32,
    ) -> bool {
        self.go(duration_ms, |to| {
            to.target = target.unwrap_or(to.target);
            to.zoom = zoom.unwrap_or(to.zoom);
        });
        self.space.is_some()
    }

    /// Fit these points, looking the way the camera looks now.
    pub(in crate::scene) fn fit3(&mut self, points: &[[f32; 3]], duration_ms: f32, padding: f32) {
        self.go(duration_ms, |to| {
            if let Some((target, zoom)) = to.fit_target(points, padding) {
                (to.target, to.zoom) = (target, zoom);
            }
        });
    }

    /// Show the whole graph the way it was seen first. In the plane that is
    /// [`Scene::fit_view`].
    pub fn start_view(&mut self, duration_ms: f32, padding: f32) -> Result<(), SceneError> {
        if self.space.is_none() {
            return self.fit_view(duration_ms, padding);
        }
        check_duration(duration_ms)?;
        check_padding(padding)?;
        let points = self.positions3().map(<[_]>::to_vec).unwrap_or_default();
        self.go(duration_ms, |to| {
            (to.yaw, to.pitch) = (START_YAW, START_PITCH);
            if let Some((target, zoom)) = to.fit_target(&points, padding) {
                (to.target, to.zoom) = (target, zoom);
            }
        });
        Ok(())
    }

    /// Keep a growing graph in view, unless the user moved the camera.
    pub(in crate::scene) fn fit_to_space(&mut self) {
        let Some(space) = &mut self.space else { return };
        // An animation goes to where the graph is by now.
        let moving = space.moving.as_mut();
        let mut camera = moving.as_ref().map_or(space.camera, |m| m.to);
        camera.viewport = space.camera.viewport;
        let side = camera.viewport[0].min(camera.viewport[1]);
        let padding = (FIT_PADDING_PX / side).min(0.3);
        if camera.relief == 0.0 {
            return; // on the way to the plane, which is fitted when it is there
        }
        if let Some((target, zoom)) = camera.fit_target(&space.positions, padding) {
            (camera.target, camera.zoom) = (target, zoom);
            match moving {
                Some(m) => m.to = camera,
                None => space.look_from(camera),
            }
        }
    }

    /// See [`Scene::rescale`].
    pub(in crate::scene) fn rescale3(&mut self, factor: f32) {
        let Some(space) = &mut self.space else { return };
        let grown = |zoom: f32| (zoom * factor).clamp(MIN_ZOOM, MAX_ZOOM);
        space.camera.zoom = grown(space.camera.zoom);
        space.stale = true;
        if let Some(m) = &mut space.moving {
            m.from.zoom = grown(m.from.zoom);
            m.to.zoom = grown(m.to.zoom);
        }
    }

    pub(in crate::scene) fn resize3(&mut self, viewport: [f32; 2]) {
        if let Some(space) = &mut self.space {
            space.camera.viewport = viewport;
            space.stale = true;
        }
    }
}
