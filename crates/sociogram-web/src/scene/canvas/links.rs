//! Links on a 2D canvas: the curve, dashes, arrows and gradients of the link
//! shader, as lines and polygons.

use super::picture::{Look, Picture, LINE, POLYGON};
use super::{CanvasPainter, Simpler, FADE_STEPS};
use sociogram_core::links::{control_point, curve_point, ARROW_BIT, PATTERN_DOTTED, PATTERN_SOLID};
use sociogram_gpu::LinkInstance;

/// Links (and arrows) drawn at once. Where they cross, their colour does not
/// add up as it does on the GPU, so few; but one each is much slower.
const TOGETHER: f32 = 4.0;
/// Dashes drawn at once: about as many as that many links have.
const DASHES_TOGETHER: f32 = 32.0;
/// Dashes that repeat faster than this blend into a fainter line, in pixels.
const FINEST_DASHES_PX: f32 = 2.0;
/// The same for a line with more dashes than any screen shows.
const MOST_DASHES: f32 = 2_000.0;
/// A curve is drawn in as many pieces as keep it this close to its true
/// course, in pixels: in detail, and while a slow picture moves.
const CURVE_ERROR_PX: [f32; 2] = [0.2, 1.0];
/// A piece of a gradient changes a colour by at most this much...
const GRADIENT_STEP: f32 = 0.1;
/// ... but there are no more pieces than this, and none is shorter (in pixels).
const GRADIENT_PIECES: f32 = 8.0;
const GRADIENT_PIECE_PX: f32 = 5.0;

/// The course of a link on screen; `t` goes from 0 to 1 along it.
struct Course {
    a: [f32; 2],
    b: [f32; 2],
    /// The control point and its weight, if it is curved.
    bend: Option<([f32; 2], f32)>,
    /// Straight pieces a curve is drawn with.
    pieces: f32,
}

impl Course {
    fn at(&self, t: f32) -> [f32; 2] {
        match self.bend {
            Some((control, weight)) => curve_point(self.a, control, self.b, weight, t),
            None => [0, 1].map(|k| self.a[k] + (self.b[k] - self.a[k]) * t),
        }
    }

    /// The direction in the middle, as in the shader.
    fn direction(&self) -> [f32; 2] {
        let (from, to) = (self.at(0.49), self.at(0.51));
        let d = [to[0] - from[0], to[1] - from[1]];
        let length = d[0].hypot(d[1]);
        if length > 0.0 {
            [d[0] / length, d[1] / length]
        } else {
            [1.0, 0.0]
        }
    }

    /// The points of the part from `t0` to `t1`.
    fn part(&self, t0: f32, t1: f32) -> Vec<[f32; 2]> {
        let mut points = vec![self.at(t0)];
        let mut k = (t0 * self.pieces).floor() + 1.0;
        while k / self.pieces < t1 {
            if k / self.pieces > t0 {
                points.push(self.at(k / self.pieces));
            }
            k += 1.0;
        }
        points.push(self.at(t1));
        points
    }
}

/// Dashes along a link, in shares of its length.
struct Dashes {
    on: f32,
    period: f32,
}

impl CanvasPainter {
    /// Add a link, and its arrow to `arrows`, which belong on top of the links.
    pub(super) fn add_link(
        &self,
        picture: &mut Picture,
        arrows: &mut Vec<(Look, [[f32; 2]; 3])>,
        screen: &[[f32; 2]],
        link: &LinkInstance,
        shade: usize,
        dim: bool,
    ) {
        let (a, b) = (screen[link.src as usize], screen[link.dst as usize]);
        let ps = self.pixel_scale;
        let mut width = link.width * self.look.width_scale;
        if self.look.scale_with_zoom {
            width *= (self.camera.zoom / ps).sqrt();
        }
        let width = width.max(1.0) * ps;
        let arrow = (link.style & ARROW_BIT != 0 && !self.simpler.no_arrows_or_dashes())
            .then_some((width * 4.0).max(12.0 * ps) * self.look.arrow_scale);
        let course = self.course(a, b);
        let margin = width.max(arrow.unwrap_or(0.0));
        let bend = course.bend.map_or(a, |(control, _)| control);
        if self.outside(&[a, b, bend], margin) {
            return;
        }
        let shown = shade as f32 / FADE_STEPS as f32;
        let dim = if dim { self.dim_alpha[1] } else { 1.0 };
        let mut alpha = link.color[3] * self.look.opacity * shown * dim;
        if alpha <= 0.0 {
            return;
        }
        if let Some(size) = arrow {
            let look = Look {
                kind: POLYGON,
                together: TOGETHER,
                width: 0.0,
                color: self.link_color(link, 0.5, alpha),
            };
            arrows.push((look, arrow_at(&course, size)));
        }
        let length = (b[0] - a[0]).hypot(b[1] - a[1]);
        let dashes = self.dashes(link, width, length, &mut alpha);
        let bands = self.gradient_pieces(link, length);
        for band in 0..bands as u32 {
            let (from, to) = (band as f32 / bands, (band + 1) as f32 / bands);
            let look = Look {
                kind: LINE,
                together: dashes.as_ref().map_or(TOGETHER, |_| DASHES_TOGETHER),
                width,
                color: self.link_color(link, (from + to) / 2.0, alpha),
            };
            let Some(Dashes { on, period }) = dashes else {
                picture.items.add_points(look, &course.part(from, to));
                continue;
            };
            let mut k = (from / period).floor();
            while k * period < to {
                let (start, end) = ((k * period).max(from), (k * period + on).min(to));
                k += 1.0;
                if start < end {
                    let points = course.part(start, end);
                    if !self.outside(&points, width) {
                        picture.items.add_points(look, &points);
                    }
                }
            }
        }
    }

    fn course(&self, a: [f32; 2], b: [f32; 2]) -> Course {
        if !self.look.curved {
            return Course {
                a,
                b,
                bend: None,
                pieces: 1.0,
            };
        }
        let (distance, weight) = (self.look.curve_distance, self.look.curve_weight);
        // On screen y points down, so left and right are the other way round.
        let control = control_point(a, b, -distance);
        let most = self.look.segments(self.links.len()) as f32;
        // How far the curve is from the straight line, and a line of `n` pieces
        // from the curve: `n * n` times less.
        let height = (b[0] - a[0]).hypot(b[1] - a[1]) * distance.abs() * weight / (1.0 + weight);
        let error = CURVE_ERROR_PX[usize::from(self.simpler.is_coarse())] * self.pixel_scale;
        // A heavy control point makes a sharp bend, which that is not true for.
        let pieces = if weight > 2.0 {
            most
        } else {
            (height / error).sqrt().ceil().clamp(1.0, most)
        };
        Course {
            a,
            b,
            bend: Some((control, weight)),
            pieces,
        }
    }

    /// The dashes of a link, or `None` for a solid line. Dashes too fine to see
    /// or left out because the picture moves become a line with as much light.
    fn dashes(
        &self,
        link: &LinkInstance,
        width: f32,
        length: f32,
        alpha: &mut f32,
    ) -> Option<Dashes> {
        let pattern = (link.style & 3) as u8;
        if pattern == PATTERN_SOLID {
            return None;
        }
        let unit = if self.look.scale_with_zoom {
            self.camera.zoom
        } else {
            self.pixel_scale
        };
        let on = if pattern == PATTERN_DOTTED {
            width
        } else {
            self.look.dash_length * unit
        };
        let period = on + self.look.dash_gap * unit;
        let too_fine = period < FINEST_DASHES_PX || length > period * MOST_DASHES;
        if too_fine || self.simpler.no_arrows_or_dashes() {
            *alpha *= on / period;
            return None;
        }
        // A link without a length has no dashes; nothing is drawn for it.
        (length > 0.0).then_some(Dashes {
            on: on / length,
            period: period / length,
        })
    }

    /// How many pieces of one colour a link needs.
    fn gradient_pieces(&self, link: &LinkInstance, length: f32) -> f32 {
        if !self.look.gradient || self.simpler.is_coarse() {
            return 1.0;
        }
        let (from, to) = (self.node_color(link.src), self.node_color(link.dst));
        let change = (0..3).map(|k| (from[k] - to[k]).abs()).fold(0.0, f32::max);
        let room = length / (GRADIENT_PIECE_PX * self.pixel_scale);
        let pieces = (change / GRADIENT_STEP).min(room).ceil();
        pieces.clamp(1.0, GRADIENT_PIECES)
    }

    /// The same for links that look the same in a coarse picture.
    pub(super) fn coarse_look(&self, link: usize, dim: bool) -> [u32; 6] {
        let link = &self.links[link];
        let [r, g, b, a] = self.link_color(link, 0.5, link.color[3]);
        [f32::from(u8::from(dim)), link.width, a, r, g, b].map(f32::to_bits)
    }

    fn node_color(&self, node: u32) -> [f32; 4] {
        self.nodes[node as usize].color
    }

    fn link_color(&self, link: &LinkInstance, t: f32, alpha: f32) -> [f32; 4] {
        let [mut r, mut g, mut b, _] = link.color;
        if self.look.gradient {
            let (from, to) = (self.node_color(link.src), self.node_color(link.dst));
            [r, g, b] = [0, 1, 2].map(|k| from[k] + (to[k] - from[k]) * t);
        }
        [r, g, b, alpha]
    }
}

impl Simpler {
    fn no_arrows_or_dashes(self) -> bool {
        self >= Simpler::Plain
    }

    fn is_coarse(self) -> bool {
        self >= Simpler::Coarse
    }
}

/// An arrow in the middle of a link, pointing at the target.
fn arrow_at(course: &Course, size: f32) -> [[f32; 2]; 3] {
    let ([x, y], [dx, dy]) = (course.at(0.5), course.direction());
    let back = [x - dx * size * 0.4, y - dy * size * 0.4];
    let side = [-dy * size * 0.45, dx * size * 0.45];
    [
        [x + dx * size * 0.6, y + dy * size * 0.6],
        [back[0] + side[0], back[1] + side[1]],
        [back[0] - side[0], back[1] - side[1]],
    ]
}
