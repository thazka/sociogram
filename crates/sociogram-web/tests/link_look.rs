mod common;

use common::{context, finish_capture, frozen, FORMAT, H, W};
use sociogram_core::links::LinkLook;
use sociogram_core::{GraphData, SelectOp};
use sociogram_web::{Scene, SelectHit};

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

/// One link from x = -40 to x = 40, nodes small, link 4 px wide and opaque.
fn scene(ctx: &sociogram_gpu::GpuContext) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: 2,
            edges: vec![[0, 1]],
            positions: Some(vec![[-40.0, 0.0], [40.0, 0.0]]),
            sizes: Some(vec![1.0, 1.0]),
            colors: Some(vec![RED, BLUE]),
        },
    )
    .unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    s.style_link_widths(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(4.0))
        .unwrap();
    s.style_link_colors(&ctx.device, 0, &[], &[], &[], &[], &[0.0, 1.0, 0.0, 1.0])
        .unwrap();
    s
}

fn picture(ctx: &sociogram_gpu::GpuContext, s: &mut Scene) -> Vec<u8> {
    s.request_capture(&ctx.device, &ctx.queue).unwrap();
    finish_capture(ctx, s).rgba
}

fn at(s: &Scene, rgba: &[u8], world: [f32; 2]) -> [u8; 3] {
    let p = s.camera().world_to_screen(world);
    let i = (p[1] as usize * W as usize + p[0] as usize) * 4;
    [rgba[i], rgba[i + 1], rgba[i + 2]]
}

fn background(rgba: &[u8]) -> [u8; 3] {
    [rgba[0], rgba[1], rgba[2]]
}

/// How many of the pixels along the straight line between the nodes are drawn.
fn covered(s: &Scene, rgba: &[u8]) -> usize {
    (-30..=30)
        .filter(|&x| at(s, rgba, [x as f32, 0.0]) != background(rgba))
        .count()
}

fn covered_now(ctx: &sociogram_gpu::GpuContext, s: &mut Scene) -> usize {
    let p = picture(ctx, s);
    covered(s, &p)
}

fn lit(rgba: &[u8]) -> usize {
    let bg = background(rgba);
    rgba.chunks(4).filter(|p| p[..3] != bg).count()
}

fn look(change: impl FnOnce(&mut LinkLook)) -> LinkLook {
    let mut l = LinkLook::default();
    change(&mut l);
    l
}

#[test]
fn dashed_and_dotted_links_have_gaps_and_solid_ones_do_not() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let solid = picture(&ctx, &mut s);
    assert_eq!(covered(&s, &solid), 61);
    s.set_link_patterns(&ctx.device, &[1]).unwrap();
    let dashed = covered_now(&ctx, &mut s);
    assert!((30..=55).contains(&dashed), "8 on 4 off: {dashed} of 61");
    s.set_link_patterns(&ctx.device, &[2]).unwrap();
    let dotted = covered_now(&ctx, &mut s);
    assert!((15..=45).contains(&dotted), "4 on 4 off: {dotted} of 61");
    s.set_link_patterns(&ctx.device, &[]).unwrap();
    assert_eq!(picture(&ctx, &mut s), solid);
}

#[test]
fn dash_settings_change_the_pattern() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_link_patterns(&ctx.device, &[1]).unwrap();
    let before = covered_now(&ctx, &mut s);
    s.set_link_look(look(|l| l.dash_gap = 20.0)).unwrap();
    let after = covered_now(&ctx, &mut s);
    assert!(after < before, "{before} -> {after}");
}

#[test]
fn an_arrow_widens_the_middle_of_the_link_only() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let plain = picture(&ctx, &mut s);
    s.set_link_arrows(&ctx.device, &[1]).unwrap();
    let arrowed = picture(&ctx, &mut s);
    // 4 px above the line, at the middle and near an end (zoom 2: 2 world units).
    let bg = background(&plain);
    assert_eq!(at(&s, &plain, [-2.0, 2.0]), bg);
    assert_ne!(at(&s, &arrowed, [-2.0, 2.0]), bg, "the arrow head");
    assert_eq!(at(&s, &arrowed, [-25.0, 2.0]), bg, "not along the link");
    s.set_link_look(look(|l| l.arrow_scale = 0.0)).unwrap();
    assert_eq!(picture(&ctx, &mut s), plain);
}

#[test]
fn a_curved_link_leaves_the_straight_line_and_can_still_be_clicked() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let straight = picture(&ctx, &mut s);
    s.set_link_look(look(|l| {
        l.curved = true;
        l.curve_weight = 1.0;
        l.curve_distance = 0.25;
    }))
    .unwrap();
    let curved = picture(&ctx, &mut s);
    let bg = background(&straight);
    // The top of the curve: control at 20 units up, middle of the curve at 10.
    assert_ne!(at(&s, &curved, [0.0, 10.0]), bg);
    assert_eq!(at(&s, &curved, [0.0, 0.0]), bg);
    assert_eq!(at(&s, &straight, [0.0, 10.0]), bg);

    let top = s.camera().world_to_screen([0.0, 10.0]);
    let hit = s
        .select_at(
            &ctx.device,
            &ctx.queue,
            top[0],
            top[1],
            false,
            SelectOp::Replace,
        )
        .unwrap();
    assert_eq!(hit, SelectHit::Link(0), "the click follows the curve");
    s.clear_selection(&ctx.device, &ctx.queue);
    let chord = s.camera().world_to_screen([0.0, 0.0]);
    let miss = s
        .select_at(
            &ctx.device,
            &ctx.queue,
            chord[0],
            chord[1],
            false,
            SelectOp::Replace,
        )
        .unwrap();
    assert_eq!(miss, SelectHit::None, "not where the straight line was");
}

#[test]
fn straight_look_gives_back_the_same_picture() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    s.set_link_look(look(|l| l.curved = true)).unwrap();
    assert_ne!(picture(&ctx, &mut s), before);
    s.set_link_look(LinkLook::default()).unwrap();
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn opacity_and_width_scale() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    s.set_link_look(look(|l| l.opacity = 0.5)).unwrap();
    let faded = picture(&ctx, &mut s);
    assert!(at(&s, &faded, [0.0, 0.0])[1] < at(&s, &before, [0.0, 0.0])[1]);
    s.set_link_look(look(|l| l.width_scale = 3.0)).unwrap();
    assert!(lit(&picture(&ctx, &mut s)) > lit(&before) * 2);
    s.set_link_look(look(|l| l.scale_with_zoom = true)).unwrap();
    // Zoom 2: widths grow by the square root of it.
    assert!(lit(&picture(&ctx, &mut s)) > lit(&before));
}

#[test]
fn a_gradient_runs_from_the_source_colour_to_the_target_colour() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_link_look(look(|l| l.gradient = true)).unwrap();
    let p = picture(&ctx, &mut s);
    let left = at(&s, &p, [-35.0, 0.0]);
    let right = at(&s, &p, [35.0, 0.0]);
    assert!(
        left[0] > 200 && left[2] < 60,
        "red near the source: {left:?}"
    );
    assert!(
        right[2] > 200 && right[0] < 60,
        "blue near the target: {right:?}"
    );
    // It follows the node colours when they change.
    s.style_node_colors(&ctx.device, 0, &[], &[], &[], &[], &[0.0, 1.0, 0.0, 1.0])
        .unwrap();
    let p = picture(&ctx, &mut s);
    assert_eq!(at(&s, &p, [-35.0, 0.0]), [0, 255, 0]);
}

#[test]
fn patterns_and_arrows_survive_a_colour_change_but_not_new_data() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_link_patterns(&ctx.device, &[1]).unwrap();
    s.style_link_colors(&ctx.device, 0, &[], &[], &[], &[], &[1.0, 1.0, 0.0, 1.0])
        .unwrap();
    assert!(covered_now(&ctx, &mut s) < 61, "still dashed");
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: 2,
            edges: vec![[0, 1]],
            positions: Some(vec![[-40.0, 0.0], [40.0, 0.0]]),
            sizes: Some(vec![1.0, 1.0]),
            ..Default::default()
        },
    )
    .unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    // The new data has the default thin link again: widen it so the probe row hits it.
    s.style_link_widths(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(4.0))
        .unwrap();
    assert_eq!(covered_now(&ctx, &mut s), 61);
}

#[test]
fn bad_input_is_an_error_and_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    assert!(s.set_link_patterns(&ctx.device, &[3]).is_err());
    assert!(s.set_link_patterns(&ctx.device, &[0, 0]).is_err());
    assert!(s.set_link_arrows(&ctx.device, &[2]).is_err());
    assert!(s.set_link_arrows(&ctx.device, &[1, 1]).is_err());
    assert!(s.set_link_look(look(|l| l.opacity = 2.0)).is_err());
    assert!(s.set_link_look(look(|l| l.curve_segments = 1)).is_err());
    assert!(s.set_link_look(look(|l| l.dash_length = f32::NAN)).is_err());
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn an_empty_graph_takes_the_look_without_effect() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, GraphData::default()).unwrap();
    s.set_link_look(look(|l| l.curved = true)).unwrap();
    assert!(s.set_link_patterns(&ctx.device, &[]).is_ok());
    assert!(s.set_link_arrows(&ctx.device, &[]).is_ok());
    picture(&ctx, &mut s);
}
