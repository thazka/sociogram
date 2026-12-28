//! A scene in space: entering and leaving it, the camera, picking, dragging and
//! changing data.

mod common;

use common::{context, draw, finish_capture, frozen, two_nodes, FORMAT, H, W};
use sociogram_core::{Camera3, GraphData, SelectOp};
use sociogram_gpu::GpuContext;
use sociogram_web::{Change, Scene, SceneOptions, SpaceLook};

fn on(ctx: &GpuContext, options: SceneOptions) -> Scene {
    Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], options)
}

/// Three nodes that do not move: two in the plane, one far in front of the first.
fn three() -> GraphData {
    GraphData {
        node_count: 3,
        edges: vec![[0, 1]],
        positions: Some(vec![[-30.0, 0.0], [30.0, 0.0], [-30.0, 0.0]]),
        depths: Some(vec![0.0, 0.0, 20.0]),
        sizes: Some(vec![4.0; 3]),
        ..Default::default()
    }
}

/// In space from the front: one pixel per unit in the plane of the first two.
fn front(ctx: &GpuContext) -> Scene {
    let mut s = on(ctx, frozen());
    s.set_dimensions(3, 0.0).unwrap();
    s.set_data(three()).unwrap();
    s.set_orbit(0.0, 0.0, 0.0).unwrap();
    s.set_zoom(1.0, 0.0).unwrap();
    s.zoom_to_node(0, 0.0, None).unwrap();
    s
}

fn settle(s: &mut Scene, ctx: &GpuContext) {
    s.request_snapshot();
    ctx.device
        .poll(wgpu::PollType::wait_indefinitely())
        .unwrap();
    assert!(s.poll_snapshot());
}

fn near(a: [f32; 2], b: [f32; 2], by: f32) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) < by
}

#[test]
fn entering_and_leaving_do_not_make_the_picture_jump() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_data(two_nodes()).unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    let flat = *s.camera();
    let place = |s: &Scene| s.node_screen_position(1).unwrap();
    let start = place(&s);

    s.set_dimensions(3, 400.0).unwrap();
    assert_eq!(s.dimensions(), 3);
    s.advance_camera(0.0);
    assert!(near(place(&s), start, 0.1), "{:?} {start:?}", place(&s));
    let mut last = place(&s);
    for k in 1..=40 {
        s.advance_camera(f64::from(k) * 10.0);
        assert!(near(place(&s), last, 6.0), "a jump at step {k}");
        last = place(&s);
    }
    assert!(!s.is_camera_moving());
    assert!(!near(last, start, 5.0), "it is seen from the side now");
    assert_eq!(s.camera3().unwrap().relief, 1.0);

    s.set_dimensions(2, 400.0).unwrap();
    assert_eq!(s.dimensions(), 2);
    for k in 0..=41 {
        s.advance_camera(1_000.0 + f64::from(k) * 10.0);
        assert!(near(place(&s), last, 6.0), "a jump back at step {k}");
        last = place(&s);
    }
    assert!(s.camera3().is_none());
    assert!(near(last, start, 0.1), "{last:?} {start:?}");
    assert!((s.camera().zoom - flat.zoom).abs() < 1e-3);
}

#[test]
fn the_flat_picture_after_a_visit_to_space_is_the_one_from_before() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_data(two_nodes()).unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    let shot = |s: &mut Scene| draw(&ctx, s, W as u32, H as u32);
    let before = shot(&mut s);
    s.set_dimensions(3, 0.0).unwrap();
    s.advance_camera(0.0);
    assert_ne!(shot(&mut s), before);
    s.set_dimensions(2, 0.0).unwrap();
    s.advance_camera(1.0);
    assert_eq!(shot(&mut s), before);
}

#[test]
fn a_graph_that_fits_itself_lands_where_the_plane_fits_it() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_data(three()).unwrap();
    let fitted = *s.camera();
    s.set_dimensions(3, 0.0).unwrap();
    s.advance_camera(0.0);
    s.set_dimensions(2, 0.0).unwrap();
    s.advance_camera(1.0);
    let back = *s.camera();
    assert!((back.zoom / fitted.zoom - 1.0).abs() < 1e-3);
    assert!(near(back.center, fitted.center, 1e-2));
    // It still fits itself.
    s.resize(2.0 * W, 2.0 * H);
    assert!(s.camera().zoom > back.zoom * 1.5);
}

#[test]
fn input_while_it_leaves_ends_that_at_once() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    s.set_dimensions(2, 500.0).unwrap();
    s.advance_camera(0.0);
    assert!(s.camera3().is_some());
    s.pan_by_pixels(3.0, 0.0);
    assert!(s.camera3().is_none());
    assert!(!s.is_camera_moving());
    // New data does the same, and is shown in the plane.
    let mut s = front(&ctx);
    s.set_dimensions(2, 500.0).unwrap();
    s.set_data(three()).unwrap();
    assert!(s.camera3().is_none() && s.dimensions() == 2);
}

#[test]
fn a_switch_can_turn_round_half_way() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    s.set_dimensions(2, 400.0).unwrap();
    s.advance_camera(0.0);
    s.advance_camera(100.0);
    s.advance_camera(200.0);
    let before = s.node_screen_position(1).unwrap();
    s.set_dimensions(3, 400.0).unwrap();
    assert_eq!(s.dimensions(), 3);
    s.advance_camera(210.0);
    assert!(near(s.node_screen_position(1).unwrap(), before, 0.1));
    for k in 3..=7 {
        s.advance_camera(f64::from(k) * 100.0);
    }
    assert_eq!(s.camera3().unwrap().relief, 1.0);
}

#[test]
fn a_slow_frame_holds_the_change_up_instead_of_skipping_it() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_data(three()).unwrap();
    s.set_dimensions(3, 800.0).unwrap();
    s.advance_camera(0.0);
    s.advance_camera(700.0);
    let relief = s.camera3().unwrap().relief;
    assert!(relief > 0.0 && relief < 0.1, "{relief}");
}

#[test]
fn input_while_it_enters_keeps_the_picture_and_the_depth_still_comes() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_data(three()).unwrap();
    s.set_dimensions(3, 400.0).unwrap();
    s.advance_camera(0.0);
    s.advance_camera(100.0);
    let before = s.node_screen_position(1).unwrap();
    s.pan_by_pixels(0.0, 0.0);
    assert!(near(s.node_screen_position(1).unwrap(), before, 0.1));
    assert!(s.is_camera_moving(), "the depth is not all there");
    for k in 0..60 {
        s.advance_camera(110.0 + f64::from(k) * 10.0);
    }
    assert_eq!(s.camera3().unwrap().relief, 1.0);
    assert!(!s.is_camera_moving());
}

#[test]
fn the_node_in_front_is_picked() {
    let Some(ctx) = context() else { return };
    let s = front(&ctx);
    assert_eq!(s.pick(W * 0.5, H * 0.5), Some(2));
    let at = s.node_screen_position(1).unwrap();
    assert_eq!(s.pick(at[0], at[1]), Some(1));
    assert_eq!(s.pick(at[0] + 5.5, at[1]), Some(1), "beside it");
    assert_eq!(s.pick(at[0] + 8.0, at[1]), None);
}

#[test]
fn a_node_behind_the_camera_is_nowhere() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    s.set_orbit(std::f32::consts::PI, 0.0, 0.0).unwrap();
    s.set_zoom(30.0, 0.0).unwrap();
    // From behind and near, the third node is in front of the target's back.
    let mut data = three();
    data.depths = Some(vec![0.0, 0.0, -500.0]);
    s.set_data(data).unwrap();
    s.set_orbit(std::f32::consts::PI, 0.0, 0.0).unwrap();
    s.zoom_to_node(0, 0.0, Some(30.0)).unwrap();
    assert_eq!(s.node_screen_position(2), None);
    assert_eq!(s.pick(W * 0.5, H * 0.5), Some(0));
    // What searches on screen copes with it too.
    s.select_in_rect([0.0, 0.0], [W, H], SelectOp::Replace)
        .unwrap();
    assert_eq!(s.selection().selected_nodes(), vec![0]);
    assert_eq!(s.node_at_middle(), Some(0));
    assert_eq!(s.node_beside(0, 0.0, 1.0), None);
    assert!(s.label_picks(&[2], 3, 9, 9, true).unwrap().len() <= 1);
}

#[test]
fn a_dragged_node_stays_under_the_pointer_and_at_its_depth() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    s.set_orbit(0.7, 0.4, 0.0).unwrap();
    let from = s.node_screen_position(1).unwrap();
    let far = |s: &Scene| {
        let camera: Camera3 = *s.camera3().unwrap();
        camera.project(s.node_position(1).unwrap()).unwrap().far
    };
    let depth = far(&s);
    // Grabbed one pixel beside the middle, which stays so.
    assert_eq!(s.begin_drag(from[0] + 1.0, from[1]), Some(1));
    let world = s.screen_to_world3(from);
    let node = s.node_position(1).unwrap();
    assert!((0..3).all(|k| (world[k] - node[k]).abs() < 0.01));
    s.drag_to(from[0] + 21.0, from[1] - 15.0);
    draw(&ctx, &mut s, W as u32, H as u32);
    settle(&mut s, &ctx);
    let now = s.node_screen_position(1).unwrap();
    assert!(near(now, [from[0] + 20.0, from[1] - 15.0], 0.1), "{now:?}");
    assert!((far(&s) - depth).abs() < 0.01 * depth);
    s.end_drag();
}

#[test]
fn zooming_goes_to_what_is_under_the_pointer() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    s.set_orbit(0.5, 0.3, 0.0).unwrap();
    let at = s.node_screen_position(1).unwrap();
    let far = |s: &Scene| {
        let node = s.node_position(1).unwrap();
        s.camera3().unwrap().project(node).unwrap().far
    };
    let before = far(&s);
    for _ in 0..5 {
        s.zoom_at(1.3, at[0], at[1]);
    }
    // That much nearer to the node, not to the point the camera circles around.
    let nearer = before / far(&s) / 1.3f32.powi(5);
    assert!((nearer - 1.0).abs() < 0.01, "{nearer}");
    let now = s.node_screen_position(1).unwrap();
    assert!(near(now, at, 0.5), "{now:?} {at:?}");
}

#[test]
fn a_turn_goes_on_when_let_go_and_slows_down() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    s.spin(1.0, 0.0);
    let yaw = |s: &Scene| s.camera3().unwrap().yaw;
    s.advance_camera(0.0);
    let mut turns = Vec::new();
    let mut last = yaw(&s);
    for k in 1..=300 {
        s.advance_camera(f64::from(k) * 10.0);
        turns.push((yaw(&s) - last).abs());
        last = yaw(&s);
    }
    assert!(turns[0] > 0.0 && turns[30] < turns[0] * 0.5 && turns[299] == 0.0);
    assert!(!s.is_camera_moving());
    // Any input ends it.
    s.spin(1.0, 0.0);
    s.zoom_at(1.0, 5.0, 5.0);
    assert!(!s.is_camera_moving());
    s.spin(f32::NAN, 0.0);
    assert!(!s.is_camera_moving());
}

#[test]
fn added_nodes_get_a_place_in_space_and_the_others_keep_theirs() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    let camera = *s.camera3().unwrap();
    s.update_data(Change {
        add_nodes: 2,
        positions: &[[5.0, 6.0], [7.0, 8.0]],
        depths: &[9.0, 10.0],
        remove_nodes: &[0],
        ..Default::default()
    })
    .unwrap();
    assert_eq!(*s.camera3().unwrap(), camera);
    settle(&mut s, &ctx);
    let places: Vec<_> = (0..4).map(|i| s.node_position(i).unwrap()).collect();
    let expected = [
        [30.0, 0.0, 0.0],
        [-30.0, 0.0, 20.0],
        [5.0, 6.0, 9.0],
        [7.0, 8.0, 10.0],
    ];
    assert_eq!(places, expected);
    // Depths alone, or not one per node, are refused.
    for (positions, depths) in [(&[][..], &[1.0][..]), (&[[0.0; 2]][..], &[1.0, 2.0][..])] {
        let change = Change {
            add_nodes: 1,
            positions,
            depths,
            ..Default::default()
        };
        assert!(s.update_data(change).is_err());
    }
}

#[test]
fn depths_wait_in_the_plane() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_data(three()).unwrap();
    s.update_data(Change {
        remove_nodes: &[0],
        ..Default::default()
    })
    .unwrap();
    s.set_dimensions(3, 0.0).unwrap();
    assert_eq!(s.node_position(1), Some([-30.0, 0.0, 20.0]));
    s.set_dimensions(2, 0.0).unwrap();
    s.advance_camera(0.0);
    s.set_dimensions(3, 0.0).unwrap();
    assert_eq!(s.node_position(1), Some([-30.0, 0.0, 20.0]));
}

#[test]
fn the_layout_unfolds_a_flat_graph() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, SceneOptions::default());
    let n = 40;
    s.set_data(GraphData {
        node_count: n,
        edges: (1..n as u32).map(|i| [i, i / 2]).collect(),
        ..Default::default()
    })
    .unwrap();
    for _ in 0..200 {
        draw(&ctx, &mut s, W as u32, H as u32);
    }
    settle(&mut s, &ctx);
    s.set_dimensions(3, 0.0).unwrap();
    for _ in 0..200 {
        draw(&ctx, &mut s, W as u32, H as u32);
    }
    settle(&mut s, &ctx);
    let size = |k: usize| {
        let values = (0..n).map(|i| s.node_position(i).unwrap()[k]);
        values.clone().fold(f32::MIN, f32::max) - values.fold(f32::MAX, f32::min)
    };
    assert!(
        size(2) > 0.5 * size(0).max(size(1)),
        "{} {}",
        size(2),
        size(0)
    );
}

#[test]
fn a_paused_or_unmoved_graph_stays_as_it_is() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, SceneOptions::default());
    // Given places and no links: nothing moves by itself.
    s.set_data(GraphData {
        node_count: 2,
        positions: Some(vec![[-30.0, 0.0], [30.0, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    s.set_dimensions(3, 0.0).unwrap();
    for _ in 0..5 {
        draw(&ctx, &mut s, W as u32, H as u32);
    }
    settle(&mut s, &ctx);
    let p = s.node_position(0).unwrap();
    assert!(
        (p[0] + 30.0).abs() < 1e-3 && p[1] == 0.0 && p[2].abs() < 0.1,
        "{p:?}"
    );
}

#[test]
fn a_capture_shows_what_the_screen_does() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    s.set_orbit(0.5, 0.3, 0.0).unwrap();
    let screen = draw(&ctx, &mut s, W as u32, H as u32);
    s.request_capture().unwrap();
    assert_eq!(finish_capture(&ctx, &mut s).rgba, screen);
    s.request_capture_scaled(2.0).unwrap();
    let large = finish_capture(&ctx, &mut s);
    assert_eq!((large.width, large.height), (2 * W as u32, 2 * H as u32));
    // Nodes and links are twice as large, so as much of the picture is lit.
    let lit = |px: &[u8]| {
        px.chunks(4)
            .filter(|p| p[0].max(p[1]).max(p[2]) > 60)
            .count() as f32
    };
    let share = lit(&large.rgba) / lit(&screen) / 4.0;
    assert!((0.85..1.15).contains(&share), "{share}");
}

#[test]
fn bad_input_is_refused_and_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = front(&ctx);
    let camera = *s.camera3().unwrap();
    assert!(s.set_dimensions(4, 0.0).is_err());
    assert!(s.set_dimensions(2, f32::NAN).is_err());
    assert!(s.set_orbit(f32::NAN, 0.0, 0.0).is_err());
    assert!(s.set_orbit(0.0, 2.0, 0.0).is_err());
    let good = SpaceLook::default();
    for (depth_fade, fov) in [(f32::NAN, 1.0), (1.5, 1.0), (0.5, 0.0), (0.5, 3.0)] {
        assert!(s
            .set_space_look(SpaceLook {
                depth_fade,
                fov,
                ..good
            })
            .is_err());
    }
    s.turn_by_pixels(f32::NAN, 0.0);
    s.zoom_at(f32::NAN, 5.0, 5.0);
    assert_eq!(*s.camera3().unwrap(), camera);
    assert_eq!(s.dimensions(), 3);
}

#[test]
fn an_empty_graph_can_be_in_space() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_dimensions(3, 0.0).unwrap();
    draw(&ctx, &mut s, W as u32, H as u32);
    s.set_data(three()).unwrap();
    s.set_data(GraphData::default()).unwrap();
    draw(&ctx, &mut s, W as u32, H as u32);
    s.set_dimensions(2, 0.0).unwrap();
    draw(&ctx, &mut s, W as u32, H as u32);
}

#[test]
fn without_a_gpu_there_is_no_space() {
    let mut s = Scene::new_on_cpu([W, H], frozen());
    s.set_data(two_nodes()).unwrap();
    assert!(s.set_dimensions(3, 0.0).is_err());
    assert_eq!(s.dimensions(), 2);
    s.set_dimensions(2, 0.0).unwrap();
    s.start_view(0.0, 0.1).unwrap();
}
