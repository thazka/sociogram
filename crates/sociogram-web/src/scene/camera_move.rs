//! Moving the camera to a target, either at once or as a short animation.
//! The target is worked out when the call is made and does not follow nodes
//! that are still moving. Any input from the user (pan, zoom, drag) ends the
//! animation where it is, so the user always wins and the view never jumps.

use super::interaction::{invalid, MAX_INDEX_LIST};
use super::{bounds, Scene, SceneError};
use sociogram_core::camera::{MAX_ZOOM, MIN_ZOOM};

/// Longest animation accepted, in milliseconds.
pub const MAX_MOVE_MS: f32 = 60_000.0;

/// An animation from one camera position to another.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct CameraMove {
    from_center: [f32; 2],
    from_zoom: f32,
    to_center: [f32; 2],
    to_zoom: f32,
    duration_ms: f64,
    /// Set by the first frame after the call, so a busy page does not eat the animation.
    start_ms: Option<f64>,
}

/// Slow start, fast middle, slow end.
pub(super) fn ease_in_out(t: f32) -> f32 {
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        let u = -2.0 * t + 2.0;
        1.0 - u * u * u / 2.0
    }
}

impl CameraMove {
    pub(super) fn new(
        from_center: [f32; 2],
        from_zoom: f32,
        to_center: [f32; 2],
        to_zoom: f32,
        duration_ms: f32,
    ) -> Self {
        CameraMove {
            from_center,
            from_zoom,
            to_center,
            to_zoom,
            duration_ms: f64::from(duration_ms),
            start_ms: None,
        }
    }

    /// Camera `(center, zoom)` at time `now_ms` and whether the move is over.
    pub(super) fn sample(&mut self, now_ms: f64) -> ([f32; 2], f32, bool) {
        let start = *self.start_ms.get_or_insert(now_ms);
        let t = ((now_ms - start) / self.duration_ms).clamp(0.0, 1.0) as f32;
        if t >= 1.0 {
            return (self.to_center, self.to_zoom, true);
        }
        let e = ease_in_out(t);
        // Zoom moves by a constant factor per unit of time, which is what the eye
        // reads as a steady zoom. The centre follows the same curve in 1/zoom, so
        // a point on the way stays put on screen while only the zoom changes.
        let zoom = self.from_zoom * (self.to_zoom / self.from_zoom).powf(e);
        let (inv0, inv1) = (1.0 / self.from_zoom, 1.0 / self.to_zoom);
        let s = if (inv0 - inv1).abs() > 1e-9 * inv0.max(inv1) {
            ((inv0 - 1.0 / zoom) / (inv0 - inv1)).clamp(0.0, 1.0)
        } else {
            e
        };
        let center = [
            self.from_center[0] + (self.to_center[0] - self.from_center[0]) * s,
            self.from_center[1] + (self.to_center[1] - self.from_center[1]) * s,
        ];
        (center, zoom, false)
    }
}

pub(super) fn check_duration(duration_ms: f32) -> Result<(), SceneError> {
    if !duration_ms.is_finite() || !(0.0..=MAX_MOVE_MS).contains(&duration_ms) {
        return Err(invalid(format!(
            "duration must be between 0 and {MAX_MOVE_MS} milliseconds"
        )));
    }
    Ok(())
}

pub(super) fn check_padding(padding: f32) -> Result<(), SceneError> {
    if !padding.is_finite() || !(0.0..0.5).contains(&padding) {
        return Err(invalid("padding must be at least 0 and less than 0.5"));
    }
    Ok(())
}

/// The positions of these nodes.
fn chosen<T: Copy>(positions: &[T], indices: &[u32]) -> Result<Vec<T>, SceneError> {
    let of = |&i: &u32| {
        let p = positions.get(i as usize).copied();
        p.ok_or_else(|| invalid(format!("node index {i} is out of range")))
    };
    indices.iter().map(of).collect()
}

impl Scene {
    /// True while a camera animation is running.
    pub fn is_camera_moving(&self) -> bool {
        self.camera_move.is_some() || self.space.as_ref().is_some_and(|s| s.is_moving())
    }

    /// Ends a running animation where it is. Called by every user input.
    pub(super) fn cancel_camera_move(&mut self) {
        self.camera_move = None;
    }

    /// Advance a running camera animation to `now_ms` (any monotonic clock, in
    /// milliseconds). Returns whether the camera changed.
    pub fn advance_camera(&mut self, now_ms: f64) -> bool {
        let Some(mut mv) = self.camera_move else {
            return self.advance_camera3(now_ms);
        };
        let (center, zoom, done) = mv.sample(now_ms);
        self.camera.center = center;
        self.camera.zoom = zoom;
        self.camera_move = if done { None } else { Some(mv) };
        self.motion.camera_moved();
        true
    }

    /// The screen is `factor` times denser than before: another monitor, or the
    /// zoom of the browser. What is given in pixels grows along, so that the
    /// graph stays as large as it was. Call [`Scene::resize`] after it.
    pub fn rescale(&mut self, factor: f32) {
        if !factor.is_finite() || factor <= 0.0 {
            return;
        }
        let grown = |zoom: f32| (zoom * factor).clamp(MIN_ZOOM, MAX_ZOOM);
        self.camera.zoom = grown(self.camera.zoom);
        if let Some(mv) = &mut self.camera_move {
            mv.from_zoom = grown(mv.from_zoom);
            mv.to_zoom = grown(mv.to_zoom);
        }
        self.rescale3(factor);
        self.link_fade = self.link_fade.scaled(factor);
    }

    /// Go to `center` and `zoom`. Stops auto-fit; a zero duration jumps there.
    fn move_camera(&mut self, center: [f32; 2], zoom: f32, duration_ms: f32) {
        self.auto_fit = false;
        self.motion.camera_moved();
        let zoom = zoom.clamp(MIN_ZOOM, MAX_ZOOM);
        if duration_ms <= 0.0 {
            self.camera.center = center;
            self.camera.zoom = zoom;
            self.camera_move = None;
        } else {
            self.camera_move = Some(CameraMove::new(
                self.camera.center,
                self.camera.zoom,
                center,
                zoom,
                duration_ms,
            ));
        }
    }

    /// Fit all nodes, leaving `padding` (a fraction of the viewport, 0 to under
    /// 0.5) free on every side. Uses the latest position snapshot.
    pub fn fit_view(&mut self, duration_ms: f32, padding: f32) -> Result<(), SceneError> {
        check_duration(duration_ms)?;
        check_padding(padding)?;
        if let Some(points) = self.positions3().map(<[_]>::to_vec) {
            self.fit3(&points, duration_ms, padding);
        } else if let Some((lo, hi)) = bounds(&self.snapshot) {
            let (center, zoom) = self.camera.fit_target(lo, hi, padding);
            self.move_camera(center, zoom, duration_ms);
        } else {
            self.auto_fit = false;
        }
        Ok(())
    }

    /// Fit these nodes. Fails for an empty list or an unknown index.
    pub fn fit_view_nodes(
        &mut self,
        indices: &[u32],
        duration_ms: f32,
        padding: f32,
    ) -> Result<(), SceneError> {
        check_duration(duration_ms)?;
        check_padding(padding)?;
        if indices.is_empty() {
            return Err(invalid("fit needs at least one node"));
        }
        if indices.len() > MAX_INDEX_LIST {
            return Err(invalid(format!(
                "too many indices ({}, at most {MAX_INDEX_LIST})",
                indices.len()
            )));
        }
        if let Some(positions) = self.positions3() {
            let points = chosen(positions, indices)?;
            self.fit3(&points, duration_ms, padding);
            return Ok(());
        }
        let points = chosen(&self.snapshot, indices)?;
        self.fit_view_points(&points, duration_ms, padding)
    }

    /// Fit these world points. Fails for an empty list or a non-finite value.
    pub fn fit_view_points(
        &mut self,
        points: &[[f32; 2]],
        duration_ms: f32,
        padding: f32,
    ) -> Result<(), SceneError> {
        check_duration(duration_ms)?;
        check_padding(padding)?;
        if points.is_empty() {
            return Err(invalid("fit needs at least one point"));
        }
        if points
            .iter()
            .any(|p| !p[0].is_finite() || !p[1].is_finite())
        {
            return Err(invalid("fit points must be finite numbers"));
        }
        if self.space.is_some() {
            let points: Vec<_> = points.iter().map(|p| [p[0], p[1], 0.0]).collect();
            self.fit3(&points, duration_ms, padding);
            return Ok(());
        }
        let (lo, hi) = bounds(points).ok_or_else(|| invalid("fit needs a point"))?;
        let (center, zoom) = self.camera.fit_target(lo, hi, padding);
        self.move_camera(center, zoom, duration_ms);
        Ok(())
    }

    /// Centre on a node. `zoom` is pixels per world unit; `None` keeps the current one.
    pub fn zoom_to_node(
        &mut self,
        index: u32,
        duration_ms: f32,
        zoom: Option<f32>,
    ) -> Result<(), SceneError> {
        check_duration(duration_ms)?;
        let kept = zoom.is_none();
        let zoom = zoom.unwrap_or(self.camera.zoom);
        if !zoom.is_finite() || zoom <= 0.0 {
            return Err(invalid("zoom must be a positive number"));
        }
        if let Some(positions) = self.positions3() {
            // From here on the camera circles around this node.
            let target = chosen(positions, &[index])?[0];
            self.go_to3(Some(target), (!kept).then_some(zoom), duration_ms);
            return Ok(());
        }
        let p = *self
            .snapshot
            .get(index as usize)
            .ok_or_else(|| invalid(format!("node index {index} is out of range")))?;
        self.move_camera(p, zoom, duration_ms);
        Ok(())
    }

    /// Set the zoom (pixels per world unit) around the middle of the view.
    pub fn set_zoom(&mut self, zoom: f32, duration_ms: f32) -> Result<(), SceneError> {
        check_duration(duration_ms)?;
        if !zoom.is_finite() || zoom <= 0.0 {
            return Err(invalid("zoom must be a positive number"));
        }
        if self.space.is_some() && self.go_to3(None, Some(zoom), duration_ms) {
            return Ok(());
        }
        self.move_camera(self.camera.center, zoom, duration_ms);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mv() -> CameraMove {
        CameraMove::new([0.0, 0.0], 1.0, [100.0, -40.0], 4.0, 200.0)
    }

    #[test]
    fn starts_at_the_first_sample_and_ends_at_the_target() {
        let mut m = mv();
        // The first sample fixes the start time, however late it comes.
        let (c, z, done) = m.sample(5_000.0);
        assert_eq!((c, z, done), ([0.0, 0.0], 1.0, false));
        let (c, z, done) = m.sample(5_200.0);
        assert_eq!((c, z, done), ([100.0, -40.0], 4.0, true));
    }

    #[test]
    fn the_middle_is_between_and_progress_never_goes_back() {
        let mut m = mv();
        m.sample(0.0);
        let mut last = (0.0f32, 1.0f32);
        for ms in (10..200).step_by(10) {
            let (c, z, done) = m.sample(f64::from(ms));
            assert!(!done);
            assert!(c[0] >= last.0 && z >= last.1, "{ms}: {c:?} {z}");
            assert!(c[0] <= 100.0 && z <= 4.0);
            last = (c[0], z);
        }
    }

    #[test]
    fn a_pure_zoom_keeps_the_point_on_the_way_fixed_on_screen() {
        // Zooming 1 -> 8 while the centre moves 0 -> 70. The fixed point of that
        // zoom is world x = 80 (8 * (80 - 70) = 80 = 1 * (80 - 0)): it must stay
        // 80 px right of the middle during the whole move.
        let mut m = CameraMove::new([0.0, 0.0], 1.0, [70.0, 0.0], 8.0, 100.0);
        m.sample(0.0);
        for ms in [10.0, 30.0, 50.0, 80.0] {
            let (c, z, _) = m.sample(ms);
            let screen = (80.0 - c[0]) * z;
            assert!((screen - 80.0).abs() < 0.5, "{ms}: {screen}");
        }
    }

    #[test]
    fn equal_zooms_move_the_centre_along_the_easing() {
        let mut m = CameraMove::new([0.0, 0.0], 2.0, [10.0, 0.0], 2.0, 100.0);
        m.sample(0.0);
        let (c, z, _) = m.sample(50.0);
        assert!((c[0] - 5.0).abs() < 1e-4 && (z - 2.0).abs() < 1e-6);
    }

    #[test]
    fn easing_is_symmetric_and_bounded() {
        assert_eq!(ease_in_out(0.0), 0.0);
        assert_eq!(ease_in_out(1.0), 1.0);
        assert!((ease_in_out(0.5) - 0.5).abs() < 1e-6);
        assert!((ease_in_out(0.25) + ease_in_out(0.75) - 1.0).abs() < 1e-6);
    }
}
