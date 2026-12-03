//! Node shapes and the layout of the image atlas, shared by the renderer, the
//! scene and (as numbers) the TypeScript layer.

/// Shape codes 0 to 8 follow the documented shapes: circle, square, triangle,
/// diamond, pentagon, hexagon, star, cross, none.
pub const SHAPE_CIRCLE: u8 = 0;
pub const SHAPE_NONE: u8 = 8;
/// Our own additions: a circle in the node colour with an icon in it.
pub const SHAPE_PERSON: u8 = 9;
pub const SHAPE_ORGANIZATION: u8 = 10;
pub const SHAPE_MEDIA: u8 = 11;
pub const SHAPE_COUNT: u8 = 12;

/// Side of one image in the atlas, in pixels.
pub const IMAGE_CELL: u32 = 64;
/// Most different images shown at once (a 4096 x 4096 atlas, about 64 MB).
pub const MAX_IMAGES: usize = 4096;

/// Cells along each side of a square atlas with room for `images`.
pub fn atlas_cells(images: usize) -> u32 {
    let n = images.clamp(1, MAX_IMAGES);
    let mut side = 1u32;
    while (side as usize) * (side as usize) < n {
        side += 1;
    }
    side
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_atlas_is_just_large_enough() {
        assert_eq!(atlas_cells(0), 1);
        assert_eq!(atlas_cells(1), 1);
        assert_eq!(atlas_cells(2), 2);
        assert_eq!(atlas_cells(4), 2);
        assert_eq!(atlas_cells(5), 3);
        assert_eq!(atlas_cells(MAX_IMAGES), 64);
        assert_eq!(atlas_cells(MAX_IMAGES * 2), 64);
    }

    #[test]
    fn the_largest_atlas_fits_a_common_texture_limit() {
        assert_eq!(atlas_cells(MAX_IMAGES) * IMAGE_CELL, 4096);
    }
}
