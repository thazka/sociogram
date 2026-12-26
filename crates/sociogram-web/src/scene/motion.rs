//! How much of a large graph is drawn. A still picture shows every link it
//! should. While the picture moves, long links are left out as far as needed to
//! keep it moving smoothly; once it rests, it is drawn once more in full.

use super::simulation::StepPlan;
use super::Scene;
use crate::lod::{FrameBudget, LinkFade, LINK_FADE_AUTO_MIN_LINKS};

/// The camera counts as moving this long after its last change, in milliseconds:
/// longer than the pause between two notches of a mouse wheel.
const CAMERA_REST_MS: f64 = 200.0;
/// While the camera moves and drawing is a strain, only one frame in this many
/// makes a layout step: a step can take the GPU as long as a frame.
const FRAMES_PER_STEP: u32 = 3;

/// Why the picture changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Pace {
    #[default]
    Still,
    Camera,
    Layout,
}

pub(super) struct Motion {
    /// The time of the host's last call to [`Scene::set_time`].
    now_ms: f64,
    /// When the camera last moved, unless by following the layout.
    camera_at: Option<f64>,
    camera: FrameBudget,
    layout: FrameBudget,
    /// What the last frame was drawn for, and whether it left out links that a
    /// still picture shows.
    drawn: Pace,
    coarse: bool,
    frames_since_step: u32,
}

impl Default for Motion {
    fn default() -> Self {
        Motion {
            now_ms: 0.0,
            camera_at: None,
            camera: FrameBudget::for_camera(),
            layout: FrameBudget::for_layout(),
            drawn: Pace::Still,
            coarse: false,
            frames_since_step: 0,
        }
    }
}

impl Motion {
    /// The camera was moved by the user or the host.
    pub(super) fn camera_moved(&mut self) {
        self.camera_at = Some(self.now_ms);
    }

    /// Forget what was learned about the speed of the previous graph.
    pub(super) fn reset(&mut self, on_gpu: bool) {
        let layout = if on_gpu {
            FrameBudget::for_layout()
        } else {
            FrameBudget::for_layout_on_cpu()
        };
        *self = Motion {
            now_ms: self.now_ms,
            layout,
            ..Default::default()
        };
    }
}

impl Scene {
    /// Tell the scene the time (any monotonic clock, in milliseconds) before
    /// asking whether there is something to draw.
    pub fn set_time(&mut self, now_ms: f64) {
        self.motion.now_ms = now_ms;
    }

    fn pace(&self) -> Pace {
        let m = &self.motion;
        let recent = |at: f64| m.now_ms - at < CAMERA_REST_MS;
        if self.is_camera_moving() || m.camera_at.is_some_and(recent) {
            Pace::Camera
        } else if self.step_plan() != StepPlan::Idle {
            Pace::Layout
        } else {
            Pace::Still
        }
    }

    /// Whether the picture came to rest but still lacks links that were left out
    /// while it moved: it is worth drawing once more.
    pub fn lacks_detail(&self) -> bool {
        self.motion.coarse && self.pace() == Pace::Still
    }

    /// Tell the scene how long the last frame took (milliseconds between
    /// presented frames). In [`LinkFade::Auto`] mode large graphs get a stricter
    /// link fade while a moving picture is slow and a more generous one when
    /// there is headroom, so the page stays interactive on weaker GPUs.
    pub fn report_frame_time(&mut self, ms: f32) {
        match self.motion.drawn {
            Pace::Still => {}
            Pace::Camera => self.motion.camera.report(ms),
            Pace::Layout => self.motion.layout.report(ms),
        }
    }

    /// The adaptive fade scale of the next frame: 1 (the whole range) for a still
    /// picture, down to [`LOD_MIN_SCALE`](crate::LOD_MIN_SCALE) for a moving one.
    pub fn link_lod_scale(&self) -> f32 {
        match self.pace() {
            Pace::Still => 1.0,
            Pace::Camera => self.motion.camera.scale(),
            Pace::Layout => self.motion.layout.scale(),
        }
    }

    /// Choose how links fade out by on-screen length; see [`LinkFade`].
    pub fn set_link_fade(&mut self, mode: LinkFade) {
        self.link_fade = mode;
    }

    /// Set the link fade for the next frame on screen.
    pub(super) fn begin_frame(&mut self) {
        let detail = self.link_lod_scale();
        self.motion.drawn = self.pace();
        self.motion.coarse = detail < 1.0 && self.fades_by_itself(detail);
        let [width, height] = self.camera.viewport;
        self.apply_link_fade(width.max(height), 1.0, detail);
    }

    /// Whether `Auto` leaves out long links. Without a GPU that also helps small
    /// graphs, but only while they move.
    fn fades_by_itself(&self, detail: f32) -> bool {
        self.link_fade == LinkFade::Auto
            && (self.link_count >= LINK_FADE_AUTO_MIN_LINKS || (!self.on_gpu() && detail < 1.0))
    }

    /// Push the effective fade range to the renderer. `side` is the longer side
    /// of the picture, `scale` its size relative to the screen (1 on screen) and
    /// `detail` the share of the range that `Auto` uses.
    pub(super) fn apply_link_fade(&mut self, side: f32, scale: f32, detail: f32) {
        let (start, end) = match self.link_fade {
            LinkFade::Px { start, end } => (start * scale, end * scale),
            LinkFade::Auto if self.fades_by_itself(detail) => {
                (side * 0.125 * detail, side * 0.375 * detail)
            }
            LinkFade::Off | LinkFade::Auto => (0.0, 0.0),
        };
        self.painter.set_link_fade(start, end);
    }

    /// Whether this frame leaves the GPU to the moving camera instead of making
    /// a layout step. Only asked when a step could be made.
    pub(super) fn yields_to_camera(&mut self) -> bool {
        let strained = self.motion.camera.scale() < 1.0;
        self.motion.frames_since_step += 1;
        if self.pace() == Pace::Camera
            && strained
            && self.motion.frames_since_step < FRAMES_PER_STEP
        {
            return true;
        }
        self.motion.frames_since_step = 0;
        false
    }
}
