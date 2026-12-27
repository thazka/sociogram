//! The outlines of the node shapes and icons in the shader, as polygons. A node
//! spans -1 to 1 with y up, as it does there.

use sociogram_core::shapes::{SHAPE_MEDIA, SHAPE_ORGANIZATION, SHAPE_PERSON};
use std::f32::consts::{PI, TAU};

type Point = [f32; 2];

/// The inner edge of a frame is round, in pieces of at most this angle.
const FRAME_TURN: f32 = 0.2;

/// The outline of shape `code` for a node of `r` pixels, `inset` pixels further
/// in than its edge; `None` for the round ones. In pixels from the middle of the
/// node, with y up.
pub(super) fn outline(code: u8, r: f32, inset: f32) -> Option<Vec<Point>> {
    // The edges of these are all as far from the middle.
    let regular = |corners: u32, middle: Point| {
        let reach = (r - inset / (PI / corners as f32).cos()).max(0.0);
        (0..corners)
            .map(|k| {
                let a = TAU * k as f32 / corners as f32;
                [
                    middle[0] * r + a.sin() * reach,
                    middle[1] * r + a.cos() * reach,
                ]
            })
            .collect()
    };
    Some(match code {
        1 => {
            let s = (0.82 * r - inset).max(0.0);
            vec![[-s, s], [s, s], [s, -s], [-s, -s]]
        }
        2 => regular(3, [0.0, -0.12]),
        3 => regular(4, [0.0, 0.0]),
        4 => regular(5, [0.0, 0.0]),
        5 => regular(6, [0.0, 0.0]),
        6 => (0..20)
            .map(|k| {
                // From a tip (1) to the next (1) over the notch between them (0).
                let tip = (k % 4 - 2i32).abs() as f32 / 2.0;
                let reach = star_reach(tip, r, inset);
                let a = TAU * k as f32 / 20.0;
                [a.sin() * reach, a.cos() * reach]
            })
            .collect(),
        7 => {
            let (long, half) = ((0.95 * r - inset).max(0.0), (0.32 * r - inset).max(0.0));
            vec![
                [-half, long],
                [half, long],
                [half, half],
                [long, half],
                [long, -half],
                [half, -half],
                [half, -long],
                [-half, -long],
                [-half, -half],
                [-long, -half],
                [-long, half],
                [-half, half],
            ]
        }
        _ => return None,
    })
}

/// An outline without the part of it that is closer than `inner` to the middle.
pub(super) fn frame(outline: &[Point], inner: f32) -> Vec<Point> {
    // All shapes can be seen in full from their middle, so every point of the
    // outline has one further in. The next one is where the outline comes back.
    let mut points = Vec::new();
    for (i, a) in outline.iter().chain(&outline[..1]).enumerate() {
        if i > 0 {
            let from = outline[i - 1];
            let turn = (from[0] * a[1] - from[1] * a[0]).atan2(from[0] * a[0] + from[1] * a[1]);
            let pieces = (turn.abs() / FRAME_TURN).ceil().max(1.0);
            for k in 1..pieces as u32 {
                let t = k as f32 / pieces;
                points.push([0, 1].map(|c| from[c] + (a[c] - from[c]) * t));
            }
        }
        points.push(*a);
    }
    for i in (0..points.len()).rev() {
        let p = points[i];
        points.push(p.map(|v| v * (inner / p[0].hypot(p[1])).min(1.0)));
    }
    points
}

/// The outline of a circle as a polygon.
pub(super) fn round(r: f32) -> Vec<Point> {
    let corner = |k| (TAU * k as f32 / 48.0).sin_cos();
    (0..48).map(corner).map(|(x, y)| [x * r, y * r]).collect()
}

/// How far a star reaches, from a notch (`tip` 0) to a point (1).
fn star_reach(tip: f32, r: f32, inset: f32) -> f32 {
    ((0.46 + 0.54 * tip * tip) * r - inset / 0.7).max(0.0)
}

/// How much light a shape of `r` pixels gives on the GPU, which softens its
/// edge inwards over `soft` pixels, as an area. `None` for the round ones.
pub(super) fn light(code: u8, r: f32, soft: f32) -> Option<f32> {
    // The mean over the soft edge, weighted by how fast a smoothstep rises.
    const PLACES: u32 = 16;
    (0..PLACES)
        .map(|k| {
            let t = (k as f32 + 0.5) / PLACES as f32;
            let weight = 6.0 * t * (1.0 - t) / PLACES as f32;
            let inset = soft * t;
            let area = match code {
                // Its thin points are lost between the corners of the outline.
                6 => (0..PLACES)
                    .map(|k| star_reach((k as f32 + 0.5) / PLACES as f32, r, inset))
                    .map(|reach| PI * reach * reach / PLACES as f32)
                    .sum(),
                _ => area(&outline(code, r, inset)?),
            };
            Some(area * weight)
        })
        .sum()
}

/// The area inside an outline.
pub(super) fn area(points: &[Point]) -> f32 {
    let next = points.iter().cycle().skip(1);
    let twice: f32 = points
        .iter()
        .zip(next)
        .map(|(a, b)| a[0] * b[1] - b[0] * a[1])
        .sum();
    twice.abs() / 2.0
}

pub(super) fn has_icon(code: u8) -> bool {
    (SHAPE_PERSON..=SHAPE_MEDIA).contains(&code)
}

/// A part of an icon.
pub(super) enum Part {
    /// Its middle and its radius.
    Circle(Point, f32),
    Polygon(Vec<Point>),
}

pub(super) fn icon(code: u8) -> Vec<Part> {
    match code {
        SHAPE_PERSON => {
            let shoulders = (0..=12).map(|k| {
                let a = PI * k as f32 / 12.0;
                [-0.515 * a.cos(), -0.51 + 0.45 * a.sin()]
            });
            vec![
                Part::Circle([0.0, 0.265], 0.265),
                Part::Polygon(shoulders.collect()),
            ]
        }
        SHAPE_ORGANIZATION => {
            let windows = [[-0.28, 0.0, 0.17, 0.29], [-0.28, 0.0, -0.07, 0.05]];
            let mut house = with_windows([-0.42, 0.14, -0.48, 0.48], &windows);
            // The door, open at the bottom.
            house.extend([
                [-0.06, -0.48],
                [-0.06, -0.23],
                [-0.22, -0.23],
                [-0.22, -0.48],
            ]);
            vec![
                Part::Polygon(house),
                Part::Polygon(with_windows([0.22, 0.46, -0.48, 0.14], &[])),
            ]
        }
        SHAPE_MEDIA => {
            let lines = [
                [-0.32, 0.32, 0.13, 0.23],
                [-0.32, 0.32, -0.05, 0.05],
                [-0.32, 0.08, -0.23, -0.13],
            ];
            vec![Part::Polygon(with_windows(
                [-0.48, 0.48, -0.4, 0.4],
                &lines,
            ))]
        }
        _ => Vec::new(),
    }
}

/// A box (`x0, x1, y0, y1`) with holes, the highest first, as one outline: it
/// goes in to each hole from the left side and back out the same way. It ends
/// at the lower right corner, on its way to the lower left one.
fn with_windows([x0, x1, y0, y1]: [f32; 4], holes: &[[f32; 4]]) -> Vec<Point> {
    let mut points = vec![[x0, y0]];
    for &[left, right, low, high] in holes.iter().rev() {
        points.extend([
            [x0, low],
            [left, low],
            [right, low],
            [right, high],
            [left, high],
            [left, low],
            [x0, low],
        ]);
    }
    points.extend([[x0, y1], [x1, y1], [x1, y0]]);
    points
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f32, b: f32) {
        assert!((a - b).abs() < 1e-3, "{a} is not {b}");
    }

    #[test]
    fn outlines_are_the_shapes_of_the_shader() {
        // Square, triangle and cross in full, and a triangle of half the size
        // around the same middle: its edges are a quarter further in.
        close(area(&outline(1, 1.0, 0.0).unwrap()), 1.64 * 1.64);
        close(
            area(&outline(7, 1.0, 0.0).unwrap()),
            4.0 * 0.95 * 0.64 - 0.64 * 0.64,
        );
        let whole = area(&outline(2, 1.0, 0.0).unwrap());
        close(whole, 3.0 * 3f32.sqrt() / 4.0);
        close(area(&outline(2, 1.0, 0.25).unwrap()), whole / 4.0);
        assert!(outline(0, 1.0, 0.0).is_none() && outline(9, 1.0, 0.0).is_none());
        for code in 1..=7 {
            let points = outline(code, 1.0, 0.0).unwrap();
            assert!(points.iter().flatten().all(|v| v.abs() <= 1.121));
        }
    }

    #[test]
    fn a_frame_is_the_outline_without_a_disc() {
        let disc = PI * 0.25;
        for code in [1, 3, 4, 5] {
            let whole = outline(code, 1.0, 0.0).unwrap();
            let left = area(&frame(&whole, 0.5));
            assert!((left - area(&whole) + disc).abs() < 0.01, "{code}: {left}");
        }
        let ring = area(&frame(&round(1.0), 0.5));
        assert!((ring - 3.0 * disc).abs() < 0.02, "{ring}");
        // Nothing is left of it where the disc is wider than the shape.
        assert!(area(&frame(&outline(7, 0.5, 0.0).unwrap(), 1.0)) < 1e-3);
    }

    #[test]
    fn the_windows_of_an_icon_are_holes() {
        let area_of = |code| match icon(code).swap_remove(0) {
            Part::Polygon(points) => area(&points),
            Part::Circle(..) => 0.0,
        };
        close(
            area_of(SHAPE_MEDIA),
            0.96 * 0.8 - 2.0 * 0.64 * 0.1 - 0.4 * 0.1,
        );
        let windows = 2.0 * 0.28 * 0.12 + 0.16 * 0.25;
        close(area_of(SHAPE_ORGANIZATION), 0.56 * 0.96 - windows);
    }
}
