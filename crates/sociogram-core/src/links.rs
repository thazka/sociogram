//! How links are drawn: stroke pattern, arrows, curves and the global look.
//! The curve here is the same one the link shader draws, so that clicking a
//! curved link works.

use crate::style::StyleError;

/// Stroke pattern codes of a link.
pub const PATTERN_SOLID: u8 = 0;
pub const PATTERN_DASHED: u8 = 1;
pub const PATTERN_DOTTED: u8 = 2;
/// Bit of a link's style word that asks for an arrow (the low two bits hold the pattern).
pub const ARROW_BIT: u32 = 4;

pub const MIN_CURVE_SEGMENTS: u32 = 2;
pub const MAX_CURVE_SEGMENTS: u32 = 64;
/// Segments of a curve on a small graph.
pub const FULL_CURVE_SEGMENTS: u32 = 19;

/// The look shared by all links.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LinkLook {
    pub curved: bool,
    /// 0 chooses by the number of links, see [`auto_segments`].
    pub curve_segments: u32,
    /// Weight of the control point of the rational quadratic curve.
    pub curve_weight: f32,
    /// Distance of the control point from the middle of the link, in link lengths.
    pub curve_distance: f32,
    pub arrow_scale: f32,
    pub opacity: f32,
    pub width_scale: f32,
    /// Widths follow the square root of the zoom (like node sizes) and dash
    /// lengths are measured in world units.
    pub scale_with_zoom: bool,
    pub dash_length: f32,
    pub dash_gap: f32,
    /// Colour links from the colour of their source node to that of their target.
    pub gradient: bool,
}

impl Default for LinkLook {
    fn default() -> Self {
        LinkLook {
            curved: false,
            curve_segments: 0,
            curve_weight: 0.8,
            curve_distance: 0.5,
            arrow_scale: 1.0,
            opacity: 1.0,
            width_scale: 1.0,
            scale_with_zoom: false,
            dash_length: 8.0,
            dash_gap: 4.0,
            gradient: false,
        }
    }
}

impl LinkLook {
    pub fn validate(&self) -> Result<(), StyleError> {
        let bad = |what: &str| Err(StyleError::Invalid(what.to_string()));
        let in_range = |v: f32, lo: f32, hi: f32| v.is_finite() && v >= lo && v <= hi;
        if self.curve_segments != 0
            && !(MIN_CURVE_SEGMENTS..=MAX_CURVE_SEGMENTS).contains(&self.curve_segments)
        {
            return bad("curve segments must be 2 to 64, or automatic");
        }
        if !in_range(self.curve_weight, 0.0, 100.0) {
            return bad("curve weight must be from 0 to 100");
        }
        if !in_range(self.curve_distance, -10.0, 10.0) {
            return bad("curve distance must be from -10 to 10");
        }
        if !in_range(self.arrow_scale, 0.0, 100.0) {
            return bad("arrow scale must be from 0 to 100");
        }
        if !in_range(self.opacity, 0.0, 1.0) {
            return bad("link opacity must be from 0 to 1");
        }
        if !in_range(self.width_scale, 0.0, 100.0) {
            return bad("link width scale must be from 0 to 100");
        }
        if !in_range(self.dash_length, 0.1, 10_000.0) || !in_range(self.dash_gap, 0.0, 10_000.0) {
            return bad("dash length must be from 0.1 and dash gap from 0, both up to 10000");
        }
        Ok(())
    }

    /// Segments one link is drawn with: 1 when straight.
    pub fn segments(&self, link_count: usize) -> u32 {
        match (self.curved, self.curve_segments) {
            (false, _) => 1,
            (true, 0) => auto_segments(link_count),
            (true, n) => n,
        }
    }
}

/// Segments of a curve when the host leaves it to the engine: many links are
/// each short on screen, so fewer segments look the same and cost far less.
pub fn auto_segments(link_count: usize) -> u32 {
    match link_count {
        0..=20_000 => FULL_CURVE_SEGMENTS,
        20_001..=50_000 => 14,
        50_001..=100_000 => 10,
        _ => 6,
    }
}

/// The control point of the curve from `a` to `b`: off the middle of the link,
/// to the left of the direction of travel, `distance` link lengths away. A link
/// back from `b` to `a` therefore bends to the other side.
pub fn control_point(a: [f32; 2], b: [f32; 2], distance: f32) -> [f32; 2] {
    let d = [b[0] - a[0], b[1] - a[1]];
    [
        (a[0] + b[0]) * 0.5 - d[1] * distance,
        (a[1] + b[1]) * 0.5 + d[0] * distance,
    ]
}

/// The point at `t` (0 to 1) of the rational quadratic curve.
pub fn curve_point(a: [f32; 2], control: [f32; 2], b: [f32; 2], weight: f32, t: f32) -> [f32; 2] {
    let u = 1.0 - t;
    let (ka, kc, kb) = (u * u, 2.0 * u * t * weight, t * t);
    let total = ka + kc + kb;
    std::array::from_fn(|i| (ka * a[i] + kc * control[i] + kb * b[i]) / total)
}

/// The curve the links follow, for picking.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Curve {
    pub distance: f32,
    pub weight: f32,
    pub segments: u32,
}

fn distance2_to_segment(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let ab = [b[0] - a[0], b[1] - a[1]];
    let ap = [p[0] - a[0], p[1] - a[1]];
    let len2 = ab[0] * ab[0] + ab[1] * ab[1];
    let t = if len2 <= f32::EPSILON {
        0.0
    } else {
        ((ap[0] * ab[0] + ap[1] * ab[1]) / len2).clamp(0.0, 1.0)
    };
    let d = [p[0] - (a[0] + ab[0] * t), p[1] - (a[1] + ab[1] * t)];
    d[0] * d[0] + d[1] * d[1]
}

/// Index (into `edges`) of the curved link closest to `p` within `max_dist`.
/// Self-loops are not drawn and never found.
pub fn nearest_curved_link(
    positions: &[[f32; 2]],
    edges: &[[u32; 2]],
    p: [f32; 2],
    max_dist: f32,
    curve: Curve,
) -> Option<usize> {
    let mut best = None;
    let mut best_d2 = max_dist * max_dist;
    let segments = curve.segments.max(1);
    for (k, &[s, t]) in edges.iter().enumerate() {
        if s == t {
            continue;
        }
        let (Some(&a), Some(&b)) = (positions.get(s as usize), positions.get(t as usize)) else {
            continue;
        };
        let c = control_point(a, b, curve.distance);
        // The curve stays inside the triangle of its three points: skip the rest.
        let outside = (0..2).any(|i| {
            p[i] < a[i].min(b[i]).min(c[i]) - max_dist || p[i] > a[i].max(b[i]).max(c[i]) + max_dist
        });
        if outside {
            continue;
        }
        let mut from = a;
        for step in 1..=segments {
            let to = curve_point(a, c, b, curve.weight, step as f32 / segments as f32);
            let d2 = distance2_to_segment(p, from, to);
            if d2 <= best_d2 {
                best_d2 = d2;
                best = Some(k);
            }
            from = to;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: [f32; 2], b: [f32; 2]) -> bool {
        (a[0] - b[0]).abs() < 1e-4 && (a[1] - b[1]).abs() < 1e-4
    }

    #[test]
    fn the_default_look_is_valid_and_straight() {
        let look = LinkLook::default();
        assert!(look.validate().is_ok());
        assert_eq!(look.segments(1_000_000), 1);
    }

    #[test]
    fn automatic_segments_fall_as_graphs_grow() {
        assert_eq!(auto_segments(0), 19);
        assert_eq!(auto_segments(20_000), 19);
        assert_eq!(auto_segments(20_001), 14);
        assert_eq!(auto_segments(100_000), 10);
        assert_eq!(auto_segments(300_000), 6);
        let mut look = LinkLook {
            curved: true,
            ..Default::default()
        };
        assert_eq!(look.segments(300_000), 6);
        look.curve_segments = 32;
        assert_eq!(look.segments(300_000), 32, "a chosen number is kept");
    }

    #[test]
    fn bad_looks_are_refused() {
        let bad = |change: fn(&mut LinkLook)| {
            let mut look = LinkLook::default();
            change(&mut look);
            look.validate().is_err()
        };
        assert!(bad(|l| l.curve_segments = 1));
        assert!(bad(|l| l.curve_segments = 65));
        assert!(bad(|l| l.curve_weight = -0.1));
        assert!(bad(|l| l.curve_weight = f32::NAN));
        assert!(bad(|l| l.curve_distance = f32::INFINITY));
        assert!(bad(|l| l.arrow_scale = -1.0));
        assert!(bad(|l| l.opacity = 1.5));
        assert!(bad(|l| l.width_scale = -1.0));
        assert!(bad(|l| l.dash_length = 0.0));
        assert!(bad(|l| l.dash_gap = -1.0));
    }

    #[test]
    fn the_curve_starts_and_ends_at_the_nodes_and_bends_to_the_left() {
        let (a, b) = ([0.0, 0.0], [10.0, 0.0]);
        let c = control_point(a, b, 0.5);
        assert!(close(c, [5.0, 5.0]), "{c:?}");
        assert!(close(curve_point(a, c, b, 0.8, 0.0), a));
        assert!(close(curve_point(a, c, b, 0.8, 1.0), b));
        let middle = curve_point(a, c, b, 0.8, 0.5);
        // Middle of a rational quadratic: weight / (1 + weight) of the way to the control point.
        assert!(close(middle, [5.0, 5.0 * 0.8 / 1.8]), "{middle:?}");
        let back = control_point(b, a, 0.5);
        assert!(close(back, [5.0, -5.0]), "the way back bends the other way");
    }

    #[test]
    fn a_weight_of_zero_gives_a_straight_line() {
        let (a, b) = ([0.0, 0.0], [10.0, 0.0]);
        let p = curve_point(a, control_point(a, b, 0.5), b, 0.0, 0.3);
        assert!((p[1]).abs() < 1e-6);
    }

    #[test]
    fn picking_follows_the_curve_not_the_straight_line() {
        let positions = [[0.0, 0.0], [100.0, 0.0]];
        let curve = Curve {
            distance: 0.5,
            weight: 1.0,
            segments: 19,
        };
        // The top of the curve is at y = 25 for weight 1.
        let on_curve = nearest_curved_link(&positions, &[[0, 1]], [50.0, 25.0], 2.0, curve);
        assert_eq!(on_curve, Some(0));
        let on_chord = nearest_curved_link(&positions, &[[0, 1]], [50.0, 0.0], 2.0, curve);
        assert_eq!(on_chord, None);
        let far = nearest_curved_link(&positions, &[[0, 1]], [500.0, 500.0], 2.0, curve);
        assert_eq!(far, None);
    }

    #[test]
    fn the_closest_of_two_opposite_links_wins_and_self_loops_never() {
        let positions = [[0.0, 0.0], [100.0, 0.0]];
        let curve = Curve {
            distance: 0.5,
            weight: 1.0,
            segments: 19,
        };
        let edges = [[0, 0], [0, 1], [1, 0]];
        assert_eq!(
            nearest_curved_link(&positions, &edges, [50.0, 24.0], 3.0, curve),
            Some(1)
        );
        assert_eq!(
            nearest_curved_link(&positions, &edges, [50.0, -24.0], 3.0, curve),
            Some(2)
        );
        assert_eq!(
            nearest_curved_link(&positions, &[[0, 0]], [0.0, 0.0], 3.0, curve),
            None
        );
    }
}
