mod common;

use common::{context, finish_capture, frozen, two_nodes, FORMAT, H, W};
use sociogram_core::GraphData;
use sociogram_web::Scene;

fn scene(ctx: &sociogram_gpu::GpuContext) -> Scene {
    let mut scene = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
    scene.set_data(two_nodes()).unwrap();
    scene
}

fn near(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.01
}

#[test]
fn a_zero_duration_fit_jumps_and_leaves_the_padding_free() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.fit_view(0.0, 0.1).unwrap();
    assert!(!s.is_camera_moving());
    // The nodes are at x = -30 and 30 (60 units): 80% of the width is 160 px.
    let left = s.camera().world_to_screen([-30.0, 0.0]);
    let right = s.camera().world_to_screen([30.0, 0.0]);
    assert!(
        near(left[0], 20.0) && near(right[0], 180.0),
        "{left:?} {right:?}"
    );
    // Fitting stops the automatic fit: a resize no longer moves the camera.
    let zoom = s.camera().zoom;
    s.resize(400.0, 200.0);
    assert_eq!(s.camera().zoom, zoom);
}

#[test]
fn an_animated_fit_starts_where_it_was_and_ends_on_the_target() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_zoom(5.0, 0.0).unwrap();
    let start = *s.camera();
    s.fit_view(200.0, 0.1).unwrap();
    assert!(s.is_camera_moving());
    assert!(s.is_animating(), "an animation keeps frames coming");
    assert_eq!(*s.camera(), start, "nothing moves before the first frame");

    assert!(s.advance_camera(10_000.0)); // first frame: fixes the start time
    assert_eq!(*s.camera(), start);
    assert!(s.advance_camera(10_100.0));
    assert!(s.camera().zoom != start.zoom && s.is_camera_moving());
    assert!(s.advance_camera(10_200.0));
    assert!(!s.is_camera_moving());
    let end = s.camera().world_to_screen([30.0, 0.0]);
    assert!(near(end[0], 180.0), "{end:?}");
    assert!(!s.advance_camera(10_300.0), "nothing to do once it is over");
}

#[test]
fn the_user_ends_an_animation_without_a_jump() {
    let Some(ctx) = context() else { return };
    for input in 0..2 {
        let mut s = scene(&ctx);
        s.set_zoom(5.0, 0.0).unwrap();
        s.fit_view(200.0, 0.1).unwrap();
        s.advance_camera(0.0);
        s.advance_camera(100.0);
        let before = *s.camera();
        if input == 0 {
            s.pan_by_pixels(10.0, 0.0);
        } else {
            s.zoom_at(1.0, 50.0, 50.0);
        }
        assert!(!s.is_camera_moving(), "input {input} must stop it");
        let after = *s.camera();
        if input == 1 {
            assert_eq!(after, before, "a zoom of 1 changes nothing: no jump");
        }
        s.advance_camera(10_000.0);
        assert_eq!(*s.camera(), after, "the old animation does not come back");
    }
}

#[test]
fn a_node_drag_ends_an_animation() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.fit_view(0.0, 0.1).unwrap();
    let at = s.camera().world_to_screen([30.0, 0.0]);
    s.set_zoom(s.camera().zoom * 1.01, 500.0).unwrap();
    assert!(s.is_camera_moving());
    assert!(s.begin_drag(at[0], at[1]).is_some());
    assert!(!s.is_camera_moving());
}

#[test]
fn zoom_to_node_centres_it_and_keeps_or_sets_the_zoom() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let zoom = s.camera().zoom;
    s.zoom_to_node(1, 0.0, None).unwrap();
    assert_eq!(s.camera().center, [30.0, 0.0]);
    assert_eq!(s.camera().zoom, zoom);
    s.zoom_to_node(0, 0.0, Some(8.0)).unwrap();
    assert_eq!(s.camera().center, [-30.0, 0.0]);
    assert_eq!(s.camera().zoom, 8.0);
    s.set_zoom(1e9, 0.0).unwrap();
    assert_eq!(s.camera().zoom, sociogram_core::camera::MAX_ZOOM);
}

#[test]
fn fit_to_some_nodes_or_points() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.fit_view_nodes(&[1], 0.0, 0.1).unwrap();
    assert_eq!(s.camera().center, [30.0, 0.0]);
    s.fit_view_points(&[[0.0, 0.0], [100.0, 50.0]], 0.0, 0.0)
        .unwrap();
    assert_eq!(s.camera().center, [50.0, 25.0]);
    assert!(near(s.camera().zoom, 2.0), "{}", s.camera().zoom);
}

#[test]
fn bad_camera_requests_are_errors_and_change_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = *s.camera();
    assert!(s.fit_view(-1.0, 0.1).is_err());
    assert!(s.fit_view(f32::NAN, 0.1).is_err());
    assert!(s.fit_view(1e9, 0.1).is_err());
    assert!(s.fit_view(0.0, 0.5).is_err());
    assert!(s.fit_view(0.0, -0.1).is_err());
    assert!(s.fit_view(0.0, f32::NAN).is_err());
    assert!(s.fit_view_nodes(&[], 0.0, 0.1).is_err());
    assert!(s.fit_view_nodes(&[0, 2], 0.0, 0.1).is_err());
    assert!(s.fit_view_points(&[], 0.0, 0.1).is_err());
    assert!(s
        .fit_view_points(&[[0.0, f32::INFINITY]], 0.0, 0.1)
        .is_err());
    assert!(s.zoom_to_node(2, 0.0, None).is_err());
    assert!(s.zoom_to_node(0, 0.0, Some(0.0)).is_err());
    assert!(s.zoom_to_node(0, 0.0, Some(f32::NAN)).is_err());
    assert!(s.set_zoom(0.0, 0.0).is_err());
    assert!(s.set_zoom(-3.0, 0.0).is_err());
    assert!(s.set_zoom(f32::INFINITY, 0.0).is_err());
    assert_eq!(*s.camera(), before);
    assert!(!s.is_camera_moving());
}

#[test]
fn an_empty_graph_can_be_fitted_without_effect() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
    s.set_data(GraphData::default()).unwrap();
    let before = *s.camera();
    s.fit_view(250.0, 0.1).unwrap();
    assert_eq!(*s.camera(), before);
    assert!(!s.is_camera_moving());
}

#[test]
fn new_data_ends_an_animation() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_zoom(5.0, 300.0).unwrap();
    s.set_data(two_nodes()).unwrap();
    assert!(!s.is_camera_moving());
}

fn lit_pixels(rgba: &[u8], background: [u8; 3]) -> usize {
    rgba.as_chunks::<4>()
        .0
        .iter()
        .filter(|p| p[..3] != background)
        .count()
}

#[test]
fn a_scaled_capture_is_bigger_and_shows_the_same_picture() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let bg = sociogram_web::SceneOptions::default().background;
    let bg = [bg.r, bg.g, bg.b].map(|c| (c * 255.0).round() as u8);

    s.request_capture().unwrap();
    let one = finish_capture(&ctx, &mut s);
    s.request_capture_scaled(2.0).unwrap();
    let two = finish_capture(&ctx, &mut s);

    assert_eq!((two.width, two.height), (one.width * 2, one.height * 2));
    // Same picture, twice as sharp: about four times as many pixels are covered
    // by nodes and the link, not the same number (a smaller picture in a bigger
    // frame) nor twice as many (thicker only).
    let (a, b) = (lit_pixels(&one.rgba, bg), lit_pixels(&two.rgba, bg));
    let ratio = b as f32 / a as f32;
    assert!(
        (3.4..=4.6).contains(&ratio),
        "covered {a} -> {b} (x{ratio})"
    );
    // The node is where the camera says it is, in the larger picture.
    let node = s.camera().world_to_screen([30.0, 0.0]);
    let (x, y) = ((node[0] * 2.0) as usize, (node[1] * 2.0) as usize);
    let i = (y * two.width as usize + x) * 4;
    assert_ne!(two.rgba[i..i + 3], bg);
    // A normal capture afterwards is back to normal.
    s.request_capture().unwrap();
    let again = finish_capture(&ctx, &mut s);
    assert_eq!(again, one);
}

#[test]
fn a_scale_below_one_makes_a_smaller_picture() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.request_capture_scaled(0.5).unwrap();
    let half = finish_capture(&ctx, &mut s);
    assert_eq!((half.width, half.height), (100, 50));
}

#[test]
fn bad_scales_are_rejected_and_free_the_slot() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    for scale in [0.0, -1.0, f32::NAN, f32::INFINITY, 1e9, 1000.0, 0.001] {
        assert!(s.request_capture_scaled(scale).is_err(), "scale {scale}");
    }
    assert!(s.request_capture().is_ok());
}

#[test]
fn a_denser_screen_shows_the_same_part_as_large_as_before() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_zoom(3.0, 0.0).unwrap();
    s.pan_by_pixels(20.0, 10.0);
    let before = *s.camera();
    s.rescale(1.5);
    s.resize(W * 1.5, H * 1.5);
    let (was, is) = (
        before.world_to_screen([30.0, 7.0]),
        s.camera().world_to_screen([30.0, 7.0]),
    );
    assert!(near(is[0], was[0] * 1.5) && near(is[1], was[1] * 1.5));

    // An animation goes on, to a target as large as was asked for.
    s.set_zoom(4.0, 200.0).unwrap();
    s.advance_camera(0.0);
    s.rescale(2.0);
    s.advance_camera(0.0);
    assert!(near(s.camera().zoom, 9.0), "it does not jump");
    s.advance_camera(200.0);
    assert!(near(s.camera().zoom, 8.0));

    for wrong in [0.0, -1.0, f32::NAN, f32::INFINITY] {
        s.rescale(wrong);
        assert!(near(s.camera().zoom, 8.0));
    }
}

#[test]
fn a_denser_screen_keeps_the_automatic_fit() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.resize(W, H);
    let fitted = *s.camera();
    s.rescale(1.5);
    s.resize(W, H);
    assert_eq!(*s.camera(), fitted);
}
