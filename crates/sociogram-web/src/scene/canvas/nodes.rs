//! Nodes on a 2D canvas: circles, shapes with their icons, and images with
//! their ring and badge.

use super::picture::{Items, Look, Picture, CIRCLE, IMAGE, POLYGON};
use super::shapes::{frame, has_icon, icon, light, outline, round, Part};
use super::stamps::Stamps;
use super::CanvasPainter;
use sociogram_core::shapes::{atlas_cells, IMAGE_CELL, SHAPE_CIRCLE, SHAPE_COUNT, SHAPE_NONE};
use sociogram_gpu::{ImageLook, NodeExtra};
use std::f32::consts::PI;
use std::sync::LazyLock;

/// The shaders soften the edge of a circle inwards over 1.5 pixels, a canvas
/// around the line. A circle gives as much light on both if its squared radius
/// is the mean over the soft edge: the square of its middle, this much further
/// in, and its variance, `1.5 * 1.5 / 20` for a smoothstep.
pub(super) const SOFT_EDGE_PX: f32 = 0.75;
const SOFT_EDGE_VARIANCE: f32 = 0.1125;
/// The shades of nodes that are drawn fainter because they are very small.
const SMALL_NODE_STEPS: f32 = 64.0;
/// Shapes of a smaller radius are drawn as circles, in pixels: they cannot be
/// told apart, and circles are drawn faster.
const SMALLEST_SHAPE_PX: f32 = 3.0;
/// The light of those circles per shape and radius, in this many steps per pixel;
/// empty for round shapes.
const SMALL_SIZES: f32 = 16.0;
static SMALL_LIGHT: LazyLock<Vec<Vec<f32>>> = LazyLock::new(|| {
    let sizes = 0..=(SMALLEST_SHAPE_PX * SMALL_SIZES) as u32;
    let of = |shape| {
        let radii = sizes.clone().map(|k| k as f32 / SMALL_SIZES);
        radii.map_while(move |r| Some(light(shape, r, 2.0 * SOFT_EDGE_PX)? / PI))
    };
    (0..SHAPE_COUNT).map(|shape| of(shape).collect()).collect()
});
/// Icons, images and badges need this diameter, in pixels at a scale of 1.
pub(super) const ICON_DIAMETER: f32 = 14.0;
const BADGE_DIAMETER: f32 = 32.0;
const BADGE_RIM: [f32; 3] = [0.05, 0.06, 0.09];

/// The edge of an image on the sheet is this soft, in pixels there.
const SOFT_CUT: f32 = 2.0;

/// The pictures of nodes, on their way to a sheet that the host keeps: square,
/// with `cells` pictures of `IMAGE_CELL` pixels along each side.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NewImages {
    /// The number of cells of a new, empty sheet; `None` to keep the old one.
    pub cells: Option<u32>,
    pub slots: Vec<u32>,
    /// RGBA, one picture after the other, cut to a circle.
    pub rgba: Vec<u8>,
}

/// Shapes and images as the scene sent them.
#[derive(Default)]
pub(super) struct NodeLooks {
    extras: Vec<NodeExtra>,
    images: ImageLook,
    new_images: Option<NewImages>,
}

impl NodeLooks {
    pub(super) fn set_extras(&mut self, extras: &[NodeExtra]) {
        self.extras = extras.to_vec();
    }

    pub(super) fn set_image_look(&mut self, look: ImageLook) {
        self.images = look;
    }

    pub(super) fn new_sheet(&mut self, images: usize) {
        self.new_images = Some(NewImages {
            cells: Some(atlas_cells(images)),
            ..Default::default()
        });
    }

    pub(super) fn add_image(&mut self, slot: usize, rgba: &[u8]) {
        let new = self.new_images.get_or_insert_default();
        new.slots.push(slot as u32);
        new.rgba.extend(cut_round(rgba));
    }

    pub(super) fn take_new_images(&mut self) -> Option<NewImages> {
        self.new_images.take()
    }
}

/// The picture without its corners, with a soft edge.
fn cut_round(rgba: &[u8]) -> Vec<u8> {
    let middle = IMAGE_CELL as f32 / 2.0;
    let mut round = rgba.to_vec();
    for (i, pixel) in round.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let [x, y] = [i as u32 % IMAGE_CELL, i as u32 / IMAGE_CELL].map(|v| v as f32 + 0.5);
        let inside = middle - (x - middle).hypot(y - middle);
        pixel[3] = (f32::from(pixel[3]) * (inside / SOFT_CUT).clamp(0.0, 1.0)).round() as u8;
    }
    round
}

/// White on most colours, dark on very light ones.
pub(super) fn ink([r, g, b, a]: [f32; 4]) -> [f32; 4] {
    if r * 0.299 + g * 0.587 + b * 0.114 > 0.74 {
        [0.07, 0.09, 0.12, a]
    } else {
        [1.0, 1.0, 1.0, a]
    }
}

impl CanvasPainter {
    pub(super) fn add_node(
        &self,
        stamps: &mut Stamps,
        picture: &mut Picture,
        i: usize,
        at: [f32; 2],
        dim: bool,
    ) {
        let node = &self.nodes[i];
        let plain = [0.0, -1.0, 0.0, 0.0];
        let [shape, slot, image_size, _] = self.node_looks.extras.get(i).unwrap_or(&plain);
        let (shape, slot) = (*shape as u8, (*slot >= 0.0).then_some(*slot));
        let size = if slot.is_some() && *image_size > 0.0 {
            *image_size
        } else {
            node.size
        };
        let ps = self.pixel_scale;
        let radius = (size * (self.camera.zoom / ps).sqrt()).max(1.0) * ps;
        if self.outside(&[at], 2.0 * radius) {
            return;
        }
        let mut color = node.color;
        if dim {
            color[3] *= self.dim_alpha[0];
        }
        if color[3] <= 0.0 {
            return;
        }
        let diameter = 2.0 * radius / ps;
        match slot.filter(|_| diameter >= ICON_DIAMETER) {
            Some(slot) => self.add_image(picture, at, radius, diameter, shape, slot, color),
            None if shape == SHAPE_CIRCLE || radius < SMALLEST_SHAPE_PX => {
                add_shape(&mut picture.items, at, radius, shape, color);
            }
            None if shape == SHAPE_NONE => {}
            None if stamps.add(picture, at, radius, diameter, shape, color) => {}
            None => {
                add_shape(&mut picture.items, at, radius, shape, color);
                if has_icon(shape) && diameter >= ICON_DIAMETER {
                    on_top(picture, ink(color), |items, color| {
                        add_icon(items, at, radius, shape, color);
                    });
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn add_image(
        &self,
        picture: &mut Picture,
        at: [f32; 2],
        radius: f32,
        diameter: f32,
        shape: u8,
        slot: f32,
        color: [f32; 4],
    ) {
        let look = &self.node_looks.images;
        let (inner, shape_around) = match look.ring {
            // The shape stays visible around a smaller picture.
            _ if !look.hide_shape => (0.68, shape),
            ring if ring > 0.0 => (1.0 - ring.max(4.0 / diameter), SHAPE_CIRCLE),
            _ => (1.0, SHAPE_CIRCLE),
        };
        if color[3] == 1.0 {
            add_shape(&mut picture.items, at, radius, shape_around, color);
            if !look.hide_shape {
                // The colour behind a see-through picture that is wider than
                // the shape.
                add_circle(&mut picture.items, at, inner * radius, color);
            }
        } else if inner < 1.0 && shape_around != SHAPE_NONE {
            // The node would shine through the faded picture, so only what is
            // around that. Where the picture itself is see-through, the node
            // is missing; that is hardly seen, as both are faint.
            let whole = outline(shape_around, radius, SOFT_EDGE_PX)
                .unwrap_or_else(|| round(radius - SOFT_EDGE_PX));
            // To the middle of the picture's soft edge.
            let around = frame(
                &whole,
                inner * radius * (1.0 - SOFT_CUT / IMAGE_CELL as f32),
            );
            add_polygon(&mut picture.items, at, 1.0, &around, color);
        }
        // Its colours are its own; it only fades with the node.
        let faded = Look::filled(IMAGE, [1.0, 1.0, 1.0, color[3]]);
        picture.add(faded, [at[0], at[1], inner * radius, slot]);
        if look.badge && has_icon(shape) && diameter >= BADGE_DIAMETER {
            let corner = [at[0] + 0.62 * radius, at[1] + 0.62 * radius];
            let [r, g, b] = BADGE_RIM;
            for (share, color) in [(0.38, [r, g, b, color[3]]), (0.32, color)] {
                on_top(picture, color, |items, color| {
                    add_circle(items, corner, share * radius, color);
                });
            }
            on_top(picture, ink(color), |items, color| {
                add_icon(items, corner, 0.34 * radius, shape, color);
            });
        }
    }
}

/// Add a part that lies on another one. In a dimmed node that would shine
/// through; it does not on the GPU, which mixes the parts before it fades them.
/// So the background goes in between. That also hides nodes below, so it is only
/// for small parts.
fn on_top(picture: &mut Picture, color: [f32; 4], add: impl Fn(&mut Items, [f32; 4])) {
    if color[3] < 1.0 {
        add(&mut picture.items, solid(picture.background));
    }
    add(&mut picture.items, color);
}

fn solid([r, g, b, _]: [f32; 4]) -> [f32; 4] {
    [r, g, b, 1.0]
}

/// A circle that looks like one of this radius on the GPU.
fn add_circle(items: &mut Items, at: [f32; 2], radius: f32, color: [f32; 4]) {
    let light = (radius - SOFT_EDGE_PX).powi(2) + SOFT_EDGE_VARIANCE;
    add_disc(items, at, light, color);
}

/// A circle with as much light as an area of pi times `light` pixels.
fn add_disc(items: &mut Items, at: [f32; 2], light: f32, mut color: [f32; 4]) {
    // Browsers draw circles of less than a pixel's radius several times
    // slower: such a node is drawn that large, and fainter instead.
    if light < 1.0 {
        color[3] *= (light * SMALL_NODE_STEPS).round() / SMALL_NODE_STEPS;
    }
    let look = Look::filled(CIRCLE, color);
    items.add(look, [at[0], at[1], light.max(1.0).sqrt()]);
}

pub(super) fn add_shape(items: &mut Items, at: [f32; 2], radius: f32, shape: u8, color: [f32; 4]) {
    if shape == SHAPE_NONE {
        return;
    }
    if radius < SMALLEST_SHAPE_PX {
        let size = (radius * SMALL_SIZES).round() as usize;
        match SMALL_LIGHT[usize::from(shape)].get(size) {
            Some(&light) => add_disc(items, at, light, color),
            None => add_circle(items, at, radius, color),
        }
        return;
    }
    match outline(shape, radius, SOFT_EDGE_PX) {
        None => add_circle(items, at, radius, color),
        Some(points) => add_polygon(items, at, 1.0, &points, color),
    }
}

pub(super) fn add_icon(items: &mut Items, at: [f32; 2], radius: f32, shape: u8, color: [f32; 4]) {
    for part in icon(shape) {
        match part {
            Part::Circle([x, y], r) => items.add(
                Look::filled(CIRCLE, color),
                [at[0] + x * radius, at[1] - y * radius, r * radius],
            ),
            Part::Polygon(points) => add_polygon(items, at, radius, &points, color),
        }
    }
}

/// `points` are around the middle of the node, with y up.
fn add_polygon(items: &mut Items, at: [f32; 2], scale: f32, points: &[[f32; 2]], color: [f32; 4]) {
    let points: Vec<_> = points
        .iter()
        .map(|p| [at[0] + p[0] * scale, at[1] - p[1] * scale])
        .collect();
    items.add_points(Look::filled(POLYGON, color), &points);
}
