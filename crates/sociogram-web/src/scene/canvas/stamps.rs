//! Shapes that are drawn once and then copied. A browser that draws a 2D canvas
//! on a GPU fills polygons slowly, but copies pictures as fast as circles.

use super::nodes::{add_icon, add_shape, ICON_DIAMETER, SOFT_EDGE_PX};
use super::picture::{Look, Picture, STAMP};
use super::shapes::has_icon;
use std::collections::HashMap;

/// Side of a stamp on the host's sheet, in pixels, and stamps along each side.
const STAMP_CELL: f32 = 64.0;
const ACROSS: usize = 32;
/// The radii shapes are drawn in; every node takes the next larger one. The
/// small ones are close to each other: the soft edge takes much of thin parts,
/// which a smaller copy does not show. Larger nodes are few, and drawn as they are.
const RADII: [f32; 9] = [3.5, 4.2, 5.0, 6.0, 8.0, 11.0, 15.0, 21.0, 30.0];
/// Free pixels around a stamp.
const MARGIN: f32 = 1.0;

/// What a stamp shows: a shape, its colour and its size, and whether with its icon.
type Key = (u8, [u8; 3], u8, bool);

#[derive(Default)]
pub(super) struct Stamps {
    slots: HashMap<Key, usize>,
    fresh: bool,
}

impl Stamps {
    /// The nodes look different: forget the old stamps.
    pub(super) fn clear(&mut self) {
        self.slots.clear();
        self.fresh = true;
    }

    /// Call for every picture before its nodes.
    pub(super) fn begin(&mut self, picture: &mut Picture) {
        picture.new_stamps = std::mem::take(&mut self.fresh);
    }

    /// Add a node of this shape as a stamp. Returns false, doing nothing, if it
    /// is too large or there are too many different ones.
    pub(super) fn add(
        &mut self,
        picture: &mut Picture,
        at: [f32; 2],
        radius: f32,
        diameter: f32,
        shape: u8,
        color: [f32; 4],
    ) -> bool {
        let Some(size) = RADII.iter().position(|&r| r >= radius) else {
            return false;
        };
        let icon = has_icon(shape) && diameter >= ICON_DIAMETER;
        let [r, g, b, alpha] = color;
        let rgb = [r, g, b].map(|v| (v * 255.0).round() as u8);
        let key = (shape, rgb, size as u8, icon);
        let drawn = RADII[size];
        let free = self.slots.len();
        let slot = match self.slots.get(&key) {
            Some(&slot) => slot,
            None if free == ACROSS * ACROSS => return false,
            None => {
                self.slots.insert(key, free);
                draw(
                    &mut picture.stamps,
                    free,
                    drawn,
                    shape,
                    [r, g, b, 1.0],
                    icon,
                );
                free
            }
        };
        let [x, y] = corner(slot);
        let side = 2.0 * (drawn + MARGIN);
        let look = Look::filled(STAMP, [1.0, 1.0, 1.0, alpha]);
        // The soft edge that the outline leaves out does not get smaller.
        let scale = (radius - SOFT_EDGE_PX) / (drawn - SOFT_EDGE_PX);
        let half = scale * (drawn + MARGIN);
        picture.add(look, [at[0], at[1], half, x, y, side]);
        true
    }
}

fn corner(slot: usize) -> [f32; 2] {
    [slot % ACROSS, slot / ACROSS].map(|v| v as f32 * STAMP_CELL)
}

fn draw(
    stamps: &mut super::picture::Items,
    slot: usize,
    radius: f32,
    shape: u8,
    color: [f32; 4],
    icon: bool,
) {
    let at = corner(slot).map(|v| v + radius + MARGIN);
    add_shape(stamps, at, radius, shape, color);
    if icon {
        add_icon(stamps, at, radius, shape, super::nodes::ink(color));
    }
}
