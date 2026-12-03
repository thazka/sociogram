mod common;

use common::{context, finish_capture, frozen, FORMAT};
use sociogram_core::GraphData;
use sociogram_gpu::{GpuContext, ImageLook};
use sociogram_web::Scene;

const W: f32 = 200.0;
const H: f32 = 200.0;
const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];

/// One red node of radius 40 pixels in the middle of a 200 x 200 view.
fn scene(ctx: &GpuContext) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: 1,
            positions: Some(vec![[0.0, 0.0]]),
            sizes: Some(vec![40.0]),
            colors: Some(vec![RED]),
            ..Default::default()
        },
    )
    .unwrap();
    s.set_zoom(1.0, 0.0).unwrap();
    s.zoom_to_node(0, 0.0, Some(1.0)).unwrap();
    s
}

struct Picture(Vec<u8>);

impl Picture {
    /// The pixel `dx`, `dy` from the middle of the view (y down).
    fn at(&self, dx: i32, dy: i32) -> [u8; 3] {
        let i = (((100 + dy) * W as i32 + 100 + dx) * 4) as usize;
        [self.0[i], self.0[i + 1], self.0[i + 2]]
    }
    fn background(&self) -> [u8; 3] {
        [self.0[0], self.0[1], self.0[2]]
    }
    fn is_empty_at(&self, dx: i32, dy: i32) -> bool {
        self.at(dx, dy) == self.background()
    }
    fn lit(&self) -> usize {
        let bg = self.background();
        self.0.chunks(4).filter(|p| p[..3] != bg).count()
    }
}

fn picture(ctx: &GpuContext, s: &mut Scene) -> Picture {
    s.request_capture(&ctx.device, &ctx.queue).unwrap();
    Picture(finish_capture(ctx, s).rgba)
}

fn shaped(ctx: &GpuContext, s: &mut Scene, shape: u8) -> Picture {
    s.set_node_shapes(&ctx.device, &[shape]).unwrap();
    picture(ctx, s)
}

const RED8: [u8; 3] = [255, 0, 0];
const WHITE8: [u8; 3] = [255, 255, 255];

#[test]
fn each_shape_covers_its_own_part_of_the_node() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let circle = picture(&ctx, &mut s);
    assert_eq!(circle.at(0, 0), RED8);
    assert!(circle.is_empty_at(31, 31), "outside the circle");

    let square = shaped(&ctx, &mut s, 1);
    assert_eq!(square.at(30, 30), RED8, "the corner of the square");

    let triangle = shaped(&ctx, &mut s, 2);
    assert_eq!(triangle.at(0, -25), RED8, "the point is up");
    assert!(triangle.is_empty_at(25, -25));
    assert!(triangle.is_empty_at(0, 34), "nothing below the base");

    let diamond = shaped(&ctx, &mut s, 3);
    assert_eq!(diamond.at(0, -34), RED8);
    assert!(diamond.is_empty_at(24, 24));

    let star = shaped(&ctx, &mut s, 6);
    assert_eq!(star.at(0, -32), RED8, "a point at the top");
    assert!(star.lit() < circle.lit() * 7 / 10);

    let cross = shaped(&ctx, &mut s, 7);
    assert_eq!(cross.at(0, -32), RED8);
    assert_eq!(cross.at(32, 0), RED8);
    assert!(cross.is_empty_at(26, 26));

    assert_eq!(shaped(&ctx, &mut s, 8).lit(), 0, "the none shape");
}

#[test]
fn polygons_differ_from_the_circle() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let circle = picture(&ctx, &mut s).lit();
    let pentagon = shaped(&ctx, &mut s, 4).lit();
    let hexagon = shaped(&ctx, &mut s, 5).lit();
    assert!(
        pentagon < hexagon && hexagon < circle,
        "{pentagon} {hexagon} {circle}"
    );
}

#[test]
fn typed_nodes_are_circles_with_a_white_icon() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let circle = picture(&ctx, &mut s).lit();
    // A point of each icon, from the middle of the node (y down).
    for (shape, spot) in [(9u8, (0, -11)), (10, (13, 8)), (11, (0, -13))] {
        let p = shaped(&ctx, &mut s, shape);
        assert_eq!(p.at(spot.0, spot.1), WHITE8, "icon of shape {shape}");
        assert_eq!(p.at(-34, 0), RED8, "still a circle in the node colour");
        assert!(p.lit().abs_diff(circle) < circle / 50);
    }
}

#[test]
fn small_typed_nodes_are_plain_circles_and_light_ones_get_dark_ink() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_node_shapes(&ctx.device, &[9]).unwrap();
    s.style_node_sizes(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(6.0))
        .unwrap();
    let small = picture(&ctx, &mut s);
    assert_eq!(small.at(0, -2), RED8, "12 px across: no icon");
    s.style_node_sizes(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(40.0))
        .unwrap();
    s.style_node_colors(&ctx.device, 0, &[], &[], &[], &[], &[1.0, 1.0, 0.6, 1.0])
        .unwrap();
    let light = picture(&ctx, &mut s);
    assert!(light.at(0, -11)[0] < 60, "dark icon on a light node");
}

#[test]
fn circles_again_give_back_the_same_picture() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s).0;
    shaped(&ctx, &mut s, 1);
    s.set_node_shapes(&ctx.device, &[]).unwrap();
    assert_eq!(picture(&ctx, &mut s).0, before);
}

fn solid(color: [u8; 4]) -> Vec<u8> {
    color.repeat(64 * 64)
}

const GREEN_IMAGE: [u8; 4] = [0, 255, 0, 255];
const GREEN8: [u8; 3] = [0, 255, 0];

fn images(ctx: &GpuContext, s: &mut Scene, radius: f32, look: ImageLook) -> u32 {
    s.set_node_images(&ctx.device, &[0], &[radius], 1, look)
        .unwrap()
}

#[test]
fn a_loaded_image_is_drawn_round_inside_a_ring_of_the_node_colour() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s).0;
    let generation = images(&ctx, &mut s, 0.0, ImageLook::default());
    assert_eq!(picture(&ctx, &mut s).0, before, "nothing until it arrives");
    assert!(s
        .add_image(&ctx.queue, generation, 0, &solid(GREEN_IMAGE))
        .unwrap());
    let p = picture(&ctx, &mut s);
    assert_eq!(p.at(0, 0), GREEN8);
    assert_eq!(p.at(36, 0), RED8, "the ring");
    assert!(p.is_empty_at(31, 31), "round");
}

#[test]
fn the_ring_can_be_removed_and_the_image_can_have_its_own_size() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let look = ImageLook {
        ring: 0.0,
        ..Default::default()
    };
    let g = images(&ctx, &mut s, 60.0, look);
    s.add_image(&ctx.queue, g, 0, &solid(GREEN_IMAGE)).unwrap();
    let p = picture(&ctx, &mut s);
    assert_eq!(p.at(55, 0), GREEN8, "larger than the node, to its edge");
    // The bigger picture can be picked where the node alone would not be.
    let far = s.camera().world_to_screen([52.0, 0.0]);
    assert_eq!(s.pick(far[0], far[1]), Some(0));
}

#[test]
fn the_shape_can_stay_visible_around_the_image() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_node_shapes(&ctx.device, &[1]).unwrap();
    let look = ImageLook {
        hide_shape: false,
        ..Default::default()
    };
    let g = images(&ctx, &mut s, 0.0, look);
    s.add_image(&ctx.queue, g, 0, &solid(GREEN_IMAGE)).unwrap();
    let p = picture(&ctx, &mut s);
    assert_eq!(p.at(0, 0), GREEN8);
    assert_eq!(p.at(30, 30), RED8, "the square shows in its corner");
}

#[test]
fn transparent_pixels_show_the_node_colour() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let g = images(&ctx, &mut s, 0.0, ImageLook::default());
    s.add_image(&ctx.queue, g, 0, &solid([0, 255, 0, 0]))
        .unwrap();
    assert_eq!(picture(&ctx, &mut s).at(0, 0), RED8);
}

#[test]
fn large_typed_nodes_with_an_image_get_a_corner_badge() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_node_shapes(&ctx.device, &[9]).unwrap();
    let g = images(&ctx, &mut s, 0.0, ImageLook::default());
    s.add_image(&ctx.queue, g, 0, &solid(GREEN_IMAGE)).unwrap();
    let badge = picture(&ctx, &mut s);
    // The badge is centred 62% down and right of the middle.
    assert_eq!(badge.at(14, 25), RED8, "badge circle in the node colour");
    let without = ImageLook {
        badge: false,
        ..Default::default()
    };
    let g = images(&ctx, &mut s, 0.0, without);
    s.add_image(&ctx.queue, g, 0, &solid(GREEN_IMAGE)).unwrap();
    assert_eq!(picture(&ctx, &mut s).at(14, 25), GREEN8);
}

#[test]
fn pictures_of_an_older_batch_or_older_data_are_ignored() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let old = images(&ctx, &mut s, 0.0, ImageLook::default());
    let new = images(&ctx, &mut s, 0.0, ImageLook::default());
    assert_ne!(old, new);
    assert!(!s
        .add_image(&ctx.queue, old, 0, &solid(GREEN_IMAGE))
        .unwrap());
    assert_eq!(picture(&ctx, &mut s).at(0, 0), RED8);
    s.set_data(&ctx.device, GraphData::default()).unwrap();
    assert!(!s
        .add_image(&ctx.queue, new, 0, &solid(GREEN_IMAGE))
        .unwrap());
}

#[test]
fn removing_images_gives_back_the_same_picture() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s).0;
    let g = images(&ctx, &mut s, 0.0, ImageLook::default());
    s.add_image(&ctx.queue, g, 0, &solid(GREEN_IMAGE)).unwrap();
    assert_ne!(picture(&ctx, &mut s).0, before);
    s.set_node_images(&ctx.device, &[], &[], 0, ImageLook::default())
        .unwrap();
    assert_eq!(picture(&ctx, &mut s).0, before);
}

#[test]
fn bad_input_is_an_error_and_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s).0;
    let d = &ctx.device;
    let look = ImageLook::default();
    assert!(s.set_node_shapes(d, &[12]).is_err());
    assert!(s.set_node_shapes(d, &[1, 1]).is_err());
    assert!(s.set_node_images(d, &[0, 0], &[0.0, 0.0], 1, look).is_err());
    assert!(s.set_node_images(d, &[0], &[], 1, look).is_err());
    assert!(s.set_node_images(d, &[1], &[0.0], 1, look).is_err());
    assert!(s.set_node_images(d, &[-2], &[0.0], 1, look).is_err());
    assert!(s.set_node_images(d, &[0], &[-1.0], 1, look).is_err());
    assert!(s.set_node_images(d, &[0], &[f32::NAN], 1, look).is_err());
    assert!(s.set_node_images(d, &[0], &[0.0], 5000, look).is_err());
    let wide = ImageLook { ring: 1.0, ..look };
    assert!(s.set_node_images(d, &[0], &[0.0], 1, wide).is_err());
    assert_eq!(picture(&ctx, &mut s).0, before);
    let g = images(&ctx, &mut s, 0.0, look);
    assert!(s.add_image(&ctx.queue, g, 0, &[0; 3]).is_err());
    assert!(s.add_image(&ctx.queue, g, 9, &solid(GREEN_IMAGE)).is_err());
}
