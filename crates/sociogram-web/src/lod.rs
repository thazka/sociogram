//! Level-of-detail rules that keep large graphs fast and readable: link fading by
//! on-screen length, its frame-time controller and the layout space size.

/// How links are faded out by on-screen length. Long links dominate the cost of
/// drawing large graphs (fill rate) while adding little to the picture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LinkFade {
    /// Draw every link at full strength.
    Off,
    /// Off for small graphs; for graphs with at least
    /// [`LINK_FADE_AUTO_MIN_LINKS`] links, links fade out between 1/8 and 3/8
    /// of the larger viewport side.
    Auto,
    /// Fade between `start` and `end` pixels of on-screen length (drawing-buffer
    /// pixels). Invalid ranges behave like `Off`.
    Px { start: f32, end: f32 },
}

impl LinkFade {
    /// The same fade on a picture that is `factor` times larger.
    pub fn scaled(self, factor: f32) -> Self {
        match self {
            LinkFade::Px { start, end } => LinkFade::Px {
                start: start * factor,
                end: end * factor,
            },
            other => other,
        }
    }
}

/// Graphs with fewer links than this are never faded by [`LinkFade::Auto`].
pub const LINK_FADE_AUTO_MIN_LINKS: usize = 50_000;

/// Strictest fade scale the adaptive controller will use (1.0 = unscaled range).
pub const LOD_MIN_SCALE: f32 = 0.05;
/// A single frame slower than this is treated as a hitch (hidden tab, GC), not load.
const LOD_OUTLIER_MS: f32 = 250.0;

/// Finds the fade scale at which frames are fast enough.
///
/// Slow frames shrink the scale by 15% (fast response, the page is already
/// janky); fast frames grow it a little (slow recovery, avoids flip-flopping at
/// the edge). Between the two thresholds nothing changes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FrameBudget {
    /// Smoothed frame time (ms) above which the scale shrinks, and below which it grows.
    slow_ms: f32,
    fast_ms: f32,
    growth: f32,
    smoothed: Option<f32>,
    scale: f32,
}

impl FrameBudget {
    /// For a moving camera: 60 frames per second. A screen that shows no more
    /// than that gives no sign of headroom, so the scale grows by trial, slowly.
    pub fn for_camera() -> Self {
        Self::new(18.0, 17.2, 1.01)
    }

    /// For a running layout, whose steps take a share of every frame.
    pub fn for_layout() -> Self {
        Self::new(40.0, 22.0, 1.03)
    }

    fn new(slow_ms: f32, fast_ms: f32, growth: f32) -> Self {
        FrameBudget {
            slow_ms,
            fast_ms,
            growth,
            smoothed: None,
            scale: 1.0,
        }
    }

    pub fn scale(&self) -> f32 {
        self.scale
    }

    /// One more frame took `ms`. Invalid samples are ignored.
    pub fn report(&mut self, ms: f32) {
        if !ms.is_finite() || ms <= 0.0 {
            return;
        }
        let ms = ms.min(LOD_OUTLIER_MS);
        let smoothed = self.smoothed.map_or(ms, |s| s * 0.8 + ms * 0.2);
        self.smoothed = Some(smoothed);
        if smoothed > self.slow_ms {
            self.scale = (self.scale * 0.85).max(LOD_MIN_SCALE);
            // Judge the new scale by new frames, not by the slow ones before it.
            self.smoothed = Some((self.slow_ms + self.fast_ms) / 2.0);
        } else if smoothed < self.fast_ms {
            self.scale = (self.scale * self.growth).min(1.0);
        }
    }
}

/// Largest layout half-size chosen automatically (float precision stays fine).
pub const MAX_AUTO_SPACE_HALF: f32 = 32_768.0;

/// Half-size of the layout space for a graph of `node_count` nodes.
///
/// Repulsion falls off as 1/distance and gravity grows linearly, so a roughly
/// uniform graph settles at radius `sqrt(repulsion * n / gravity)`. The space
/// must be larger than that, or nodes are squeezed against its walls. `minimum`
/// is returned for small graphs and whenever the forces give no estimate
/// (repulsion or gravity off).
pub fn auto_space_half(
    node_count: usize,
    base: &sociogram_core::LayoutConfig,
    minimum: f32,
) -> f32 {
    if !(base.repulsion > 0.0 && base.gravity > 0.0) || node_count == 0 {
        return minimum;
    }
    let radius = (base.repulsion * node_count as f32 / base.gravity).sqrt();
    (1.6 * radius).clamp(minimum, MAX_AUTO_SPACE_HALF.max(minimum))
}
