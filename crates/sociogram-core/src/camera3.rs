//! The camera of a graph in space: it circles around a target. Angles are in
//! radians. With both angles 0 it looks straight at the plane of x and y, the
//! way [`Camera`](crate::Camera) does; without `relief` the picture is then
//! the same as in two dimensions, which is where changing between the two
//! starts and ends.

use crate::camera::{MAX_ZOOM, MIN_ZOOM};
use std::f32::consts::{FRAC_PI_2, PI, TAU};

/// Vertical field of view without a choice of the host, in radians.
pub const DEFAULT_FOV: f32 = 45.0 * PI / 180.0;
pub const MIN_FOV: f32 = 10.0 * PI / 180.0;
pub const MAX_FOV: f32 = 120.0 * PI / 180.0;
/// What is nearer than this share of the way to the target is not drawn.
const NEAR: f32 = 0.05;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Camera3 {
    /// The point in the middle of the view, which the camera circles around.
    pub target: [f32; 3],
    /// The way around: positive moves the camera to the right.
    pub yaw: f32,
    /// The way up, from -90 to 90 degrees.
    pub pitch: f32,
    /// Pixels per world unit at the target.
    pub zoom: f32,
    pub viewport: [f32; 2],
    /// Vertical field of view.
    pub fov: f32,
    /// How much of the depth is there: 0 is flat, 1 all of it.
    pub relief: f32,
}

/// The directions of a camera in the world: right, up and towards the viewer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Axes {
    pub right: [f32; 3],
    pub up: [f32; 3],
    pub back: [f32; 3],
}

/// Where a point is on screen.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Projected {
    /// Pixels from the middle of the view, y up.
    pub at: [f32; 2],
    /// How far away it is, along the view. Larger is further.
    pub far: f32,
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The angle nearest to `from` that is the same direction as `to`.
pub fn nearest_turn(from: f32, to: f32) -> f32 {
    to + ((from - to) / TAU).round() * TAU
}

impl Camera3 {
    pub fn new(viewport: [f32; 2]) -> Self {
        Camera3 {
            target: [0.0; 3],
            yaw: 0.0,
            pitch: 0.0,
            zoom: 1.0,
            viewport,
            fov: DEFAULT_FOV,
            relief: 1.0,
        }
    }

    /// Distance from the eye to the screen, in pixels.
    pub fn focal(&self) -> f32 {
        self.viewport[1] * 0.5 / (self.fov * 0.5).tan()
    }

    /// Distance from the eye to the target.
    pub fn distance(&self) -> f32 {
        self.focal() / self.zoom
    }

    /// Nothing nearer than this is on screen.
    pub fn near(&self) -> f32 {
        self.distance() * NEAR
    }

    pub fn axes(&self) -> Axes {
        let (sy, cy) = self.yaw.sin_cos();
        let (sp, cp) = self.pitch.sin_cos();
        Axes {
            right: [cy, 0.0, -sy],
            up: [-sp * sy, cp, -sp * cy],
            back: [sy * cp, sp, cy * cp],
        }
    }

    /// The projection as a function, for many points.
    pub fn projector(&self) -> impl Fn([f32; 3]) -> Option<Projected> {
        let (axes, focal, near) = (self.axes(), self.focal(), self.near());
        let (target, relief, distance) = (self.target, self.relief, self.distance());
        move |p| {
            let d = [
                p[0] - target[0],
                p[1] - target[1],
                (p[2] - target[2]) * relief,
            ];
            let far = distance - dot(d, axes.back);
            let scale = focal / far;
            (far > near).then(|| Projected {
                at: [dot(d, axes.right) * scale, dot(d, axes.up) * scale],
                far,
            })
        }
    }

    /// Where a point is on screen; `None` behind the camera or too near to it.
    pub fn project(&self, p: [f32; 3]) -> Option<Projected> {
        self.projector()(p)
    }

    /// The same in pixels from the top left, y down.
    pub fn world_to_screen(&self, p: [f32; 3]) -> Option<[f32; 2]> {
        self.project(p).map(|q| self.to_screen(q.at))
    }

    pub fn to_screen(&self, at: [f32; 2]) -> [f32; 2] {
        [
            self.viewport[0] * 0.5 + at[0],
            self.viewport[1] * 0.5 - at[1],
        ]
    }

    /// The point under a screen position that is `far` away.
    pub fn screen_to_world(&self, screen: [f32; 2], far: f32) -> [f32; 3] {
        let scale = far / self.focal();
        let x = (screen[0] - self.viewport[0] * 0.5) * scale;
        let y = (self.viewport[1] * 0.5 - screen[1]) * scale;
        let z = self.distance() - far;
        let a = self.axes();
        std::array::from_fn(|k| self.target[k] + a.right[k] * x + a.up[k] * y + a.back[k] * z)
    }

    /// Drag the content by a pixel delta; what is as far as the target follows exactly.
    pub fn pan_by_pixels(&mut self, dx: f32, dy: f32) {
        let a = self.axes();
        for k in 0..3 {
            self.target[k] += (a.up[k] * dy - a.right[k] * dx) / self.zoom;
        }
    }

    /// Turn as if the graph were a ball that is dragged by a pixel delta: once
    /// over the height of the view is half a turn.
    pub fn turn_by_pixels(&mut self, dx: f32, dy: f32) {
        let per_pixel = PI / self.viewport[1];
        self.yaw = (self.yaw - dx * per_pixel) % TAU;
        self.pitch = (self.pitch + dy * per_pixel).clamp(-FRAC_PI_2, FRAC_PI_2);
    }

    /// Go nearer to `anchor` (or away from it), which stays where it is on
    /// screen. Factors that are not finite and positive are ignored.
    pub fn zoom_at(&mut self, factor: f32, anchor: [f32; 3]) {
        if !factor.is_finite() || factor <= 0.0 {
            return;
        }
        let zoom = (self.zoom * factor).clamp(MIN_ZOOM, MAX_ZOOM);
        let factor = zoom / self.zoom;
        self.zoom = zoom;
        for (t, a) in self.target.iter_mut().zip(anchor) {
            *t = a + (*t - a) / factor;
        }
    }

    /// Target and zoom that show all points with `padding` (a fraction of the
    /// viewport, 0 to under 0.5) free on every side, looking the way the camera
    /// looks now with all of the depth. `None` without points.
    pub fn fit_target(&self, points: &[[f32; 3]], padding: f32) -> Option<([f32; 3], f32)> {
        let first = *points.first()?;
        let (mut lo, mut hi) = (first, first);
        for p in points {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        let target = std::array::from_fn(|k| (lo[k] + hi[k]) * 0.5);
        let free = 1.0 - 2.0 * padding.clamp(0.0, 0.499);
        let focal = self.focal();
        // Tangents of half the angles that may be filled.
        let wide = (self.viewport[0] * free).max(1.0) * 0.5 / focal;
        let high = (self.viewport[1] * free).max(1.0) * 0.5 / focal;
        let a = self.axes();
        let distance = points
            .iter()
            .map(|p| {
                let d: [f32; 3] = std::array::from_fn(|k| p[k] - target[k]);
                let across = (dot(d, a.right).abs() / wide).max(dot(d, a.up).abs() / high);
                across + dot(d, a.back)
            })
            .fold(1e-6, f32::max);
        Some((target, (focal / distance).clamp(MIN_ZOOM, MAX_ZOOM)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Camera;

    fn camera() -> Camera3 {
        Camera3 {
            target: [10.0, -20.0, 30.0],
            yaw: 0.7,
            pitch: -0.4,
            zoom: 2.5,
            ..Camera3::new([800.0, 600.0])
        }
    }

    fn close(a: [f32; 2], b: [f32; 2], within: f32) {
        let gap = (a[0] - b[0]).hypot(a[1] - b[1]);
        assert!(gap < within, "{a:?} is not {b:?}");
    }

    #[test]
    fn without_relief_it_is_the_flat_camera() {
        let flat = Camera {
            center: [12.0, -7.0],
            zoom: 3.0,
            viewport: [800.0, 600.0],
        };
        let c = Camera3 {
            target: [12.0, -7.0, 40.0],
            zoom: 3.0,
            relief: 0.0,
            ..Camera3::new(flat.viewport)
        };
        for p in [[0.0, 0.0, 0.0], [50.0, 20.0, -300.0], [-9.0, 4.0, 900.0]] {
            let there = c.world_to_screen(p).unwrap();
            close(there, flat.world_to_screen([p[0], p[1]]), 1e-2);
        }
    }

    #[test]
    fn axes_are_a_right_handed_frame() {
        let a = camera().axes();
        for (u, v) in [(a.right, a.up), (a.up, a.back), (a.back, a.right)] {
            assert!(dot(u, v).abs() < 1e-6 && (dot(u, u) - 1.0).abs() < 1e-6);
        }
        // right x up = back
        let cross = [
            a.right[1] * a.up[2] - a.right[2] * a.up[1],
            a.right[2] * a.up[0] - a.right[0] * a.up[2],
            a.right[0] * a.up[1] - a.right[1] * a.up[0],
        ];
        assert!((dot(cross, a.back) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn a_screen_position_and_a_distance_give_the_point_back() {
        let c = camera();
        for p in [[0.0, 0.0, 0.0], [60.0, -50.0, 90.0], [-40.0, 10.0, 5.0]] {
            let q = c.project(p).unwrap();
            let back = c.screen_to_world(c.to_screen(q.at), q.far);
            for k in 0..3 {
                assert!((back[k] - p[k]).abs() < 1e-2, "{back:?} is not {p:?}");
            }
        }
    }

    #[test]
    fn nearer_things_are_larger_and_none_are_behind_the_camera() {
        let c = Camera3::new([800.0, 600.0]);
        let d = c.distance();
        let x = |z: f32| c.project([10.0, 0.0, z]).unwrap().at[0];
        assert!(x(d * 0.5) > x(0.0) && x(0.0) > x(-d));
        assert!((x(0.0) - 10.0).abs() < 1e-3, "at the target the zoom holds");
        assert!((x(d * 0.5) - 20.0).abs() < 1e-3);
        assert_eq!(c.project([0.0, 0.0, d]), None);
        assert_eq!(c.project([0.0, 0.0, d * 2.0]), None);
    }

    #[test]
    fn panning_moves_the_target_plane_with_the_pointer() {
        let mut c = camera();
        let p = c.screen_to_world([300.0, 200.0], c.distance());
        c.pan_by_pixels(35.0, -12.0);
        close(c.world_to_screen(p).unwrap(), [335.0, 188.0], 0.05);
    }

    #[test]
    fn zooming_keeps_the_anchor_still_wherever_it_is() {
        for far in [0.6, 1.0, 1.8] {
            let mut c = camera();
            let anchor = c.screen_to_world([620.0, 130.0], c.distance() * far);
            c.zoom_at(3.0, anchor);
            assert!((c.zoom - 7.5).abs() < 1e-4);
            close(c.world_to_screen(anchor).unwrap(), [620.0, 130.0], 0.1);
            c.zoom_at(1.0 / 3.0, anchor);
            close(c.target[..2].try_into().unwrap(), [10.0, -20.0], 1e-2);
        }
        let mut c = camera();
        for bad in [0.0, -1.0, f32::NAN, f32::INFINITY] {
            c.zoom_at(bad, [0.0; 3]);
        }
        assert_eq!(c, camera());
        c.zoom_at(1e30, [0.0; 3]);
        assert_eq!(c.zoom, MAX_ZOOM);
    }

    #[test]
    fn dragging_right_and_down_brings_the_front_along() {
        let mut c = Camera3::new([800.0, 600.0]);
        let front = [0.0, 0.0, 50.0];
        c.turn_by_pixels(30.0, 0.0);
        assert!(c.project(front).unwrap().at[0] > 1.0);
        let mut c = Camera3::new([800.0, 600.0]);
        c.turn_by_pixels(0.0, 30.0);
        assert!(c.project(front).unwrap().at[1] < -1.0);
        c.turn_by_pixels(0.0, 1e6);
        assert_eq!(c.pitch, FRAC_PI_2, "it does not go over the top");
    }

    #[test]
    fn a_fit_shows_every_point_and_touches_the_edge() {
        let mut rng = crate::rng::Rng::new(5);
        let mut r = |s: f32| (rng.next_f32() - 0.5) * s;
        let points: Vec<[f32; 3]> = (0..500)
            .map(|_| [r(900.0) + 70.0, r(300.0), r(500.0)])
            .collect();
        let mut c = camera();
        (c.target, c.zoom) = c.fit_target(&points, 0.1).unwrap();
        let (mut wide, mut high) = (0.0f32, 0.0f32);
        for &p in &points {
            let at = c.project(p).expect("in front of the camera").at;
            (wide, high) = (wide.max(at[0].abs()), high.max(at[1].abs()));
        }
        assert!(wide <= 320.1 && high <= 240.1, "{wide} x {high}");
        assert!(wide > 319.0 || high > 239.0, "{wide} x {high}");
        assert_eq!(c.fit_target(&[], 0.1), None);
        let (at, zoom) = c.fit_target(&[[1.0, 2.0, 3.0]], 0.1).unwrap();
        assert_eq!((at, zoom), ([1.0, 2.0, 3.0], MAX_ZOOM));
    }

    #[test]
    fn a_turn_takes_the_short_way() {
        assert!((nearest_turn(6.0, 0.0) - TAU).abs() < 1e-6);
        assert!((nearest_turn(-6.0, 0.1) - (0.1 - TAU)).abs() < 1e-5);
        assert_eq!(nearest_turn(0.5, 0.2), 0.2);
    }
}
