mod common;

use common::{context, finish_capture, frozen, FORMAT, H, W};
use sociogram_core::GraphData;
use sociogram_web::Scene;

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const GREEN: [f32; 4] = [0.0, 1.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

/// Three nodes on a line at x = -40, 0, 40 with a self-loop on the middle one:
/// links 0 (left half), 1 (the loop, never drawn) and 2 (right half).
fn line() -> GraphData {
    GraphData {
        node_count: 3,
        edges: vec![[0, 1], [1, 1], [1, 2]],
        positions: Some(vec![[-40.0, 0.0], [0.0, 0.0], [40.0, 0.0]]),
        sizes: Some(vec![3.0; 3]),
        ..Default::default()
    }
}

fn scene(ctx: &sociogram_gpu::GpuContext) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, line()).unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    s
}

fn flat(colors: &[[f32; 4]]) -> Vec<f32> {
    colors.iter().flatten().copied().collect()
}

fn picture(ctx: &sociogram_gpu::GpuContext, s: &mut Scene) -> Vec<u8> {
    s.request_capture(&ctx.device, &ctx.queue).unwrap();
    finish_capture(ctx, s).rgba
}

/// The colour of the pixel at a world position.
fn at(s: &Scene, rgba: &[u8], world: [f32; 2]) -> [u8; 3] {
    let p = s.camera().world_to_screen(world);
    let i = (p[1] as usize * W as usize + p[0] as usize) * 4;
    [rgba[i], rgba[i + 1], rgba[i + 2]]
}

fn lit(rgba: &[u8]) -> usize {
    let bg = &rgba[..3];
    rgba.chunks(4).filter(|p| &p[..3] != bg).count()
}

#[test]
fn node_colours_show_up_and_reset_restores_the_data() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    let direct = flat(&[RED, GREEN, BLUE]);
    s.style_node_colors(&ctx.device, 1, &[], &direct, &[], &[], &[])
        .unwrap();
    let after = picture(&ctx, &mut s);
    assert_eq!(at(&s, &after, [-40.0, 0.0]), [255, 0, 0]);
    assert_eq!(at(&s, &after, [0.0, 0.0]), [0, 255, 0]);
    assert_eq!(at(&s, &after, [40.0, 0.0]), [0, 0, 255]);
    s.reset_node_colors(&ctx.device);
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn a_single_colour_paints_every_node() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.style_node_colors(&ctx.device, 0, &[], &[], &[], &[], &flat(&[GREEN]))
        .unwrap();
    let p = picture(&ctx, &mut s);
    for x in [-40.0, 0.0, 40.0] {
        assert_eq!(at(&s, &p, [x, 0.0]), [0, 255, 0]);
    }
}

#[test]
fn degree_colours_use_the_palette_ends() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    // Degrees 1, 2, 1: the middle node gets the last palette colour.
    s.style_node_colors(&ctx.device, 5, &[], &[], &flat(&[RED, BLUE]), &[], &[])
        .unwrap();
    let p = picture(&ctx, &mut s);
    assert_eq!(at(&s, &p, [0.0, 0.0]), [0, 0, 255]);
    assert_eq!(at(&s, &p, [-40.0, 0.0]), [255, 0, 0]);
}

#[test]
fn bigger_nodes_are_drawn_bigger_and_picked_from_further_away() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    let far = s.camera().world_to_screen([55.0, 0.0]);
    assert_eq!(s.pick(far[0], far[1]), None);
    s.style_node_sizes(
        &ctx.device,
        1,
        &[20.0, 20.0, 20.0],
        [f32::NAN, f32::NAN],
        None,
    )
    .unwrap();
    assert!(lit(&picture(&ctx, &mut s)) > lit(&before) * 3);
    assert_eq!(
        s.pick(far[0], far[1]),
        Some(2),
        "the pick radius grew with the nodes"
    );
    s.reset_node_sizes(&ctx.device);
    assert_eq!(picture(&ctx, &mut s), before);
    assert_eq!(s.pick(far[0], far[1]), None);
}

#[test]
fn auto_sizes_use_the_default_range() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.style_node_sizes(
        &ctx.device,
        2,
        &[0.0, 1.0, 1000.0],
        [f32::NAN, f32::NAN],
        None,
    )
    .unwrap();
    // The largest value gets the top of the default range (12 px at zoom 1).
    let p = picture(&ctx, &mut s);
    assert_ne!(at(&s, &p, [40.0, 0.0]), at(&s, &p, [100.0, 40.0]));
}

#[test]
fn link_colours_follow_the_edges_not_the_instances() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    // Three edges, the middle one a self-loop that is not drawn: its colour must
    // not shift the colour of the last link.
    s.style_link_colors(
        &ctx.device,
        1,
        &[],
        &flat(&[RED, GREEN, BLUE]),
        &[],
        &[],
        &[],
    )
    .unwrap();
    s.style_link_widths(&ctx.device, 1, &[6.0, 6.0, 6.0], [f32::NAN, f32::NAN], None)
        .unwrap();
    let p = picture(&ctx, &mut s);
    assert_eq!(at(&s, &p, [-20.0, 0.0]), [255, 0, 0]);
    assert_eq!(at(&s, &p, [20.0, 0.0]), [0, 0, 255]);
}

#[test]
fn link_widths_change_the_picture_and_reset_restores_it() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    s.style_link_widths(&ctx.device, 1, &[8.0, 8.0, 8.0], [f32::NAN, f32::NAN], None)
        .unwrap();
    assert!(lit(&picture(&ctx, &mut s)) > lit(&before));
    s.reset_link_widths(&ctx.device);
    assert_eq!(picture(&ctx, &mut s), before);
    s.style_link_colors(&ctx.device, 0, &[], &[], &[], &[], &flat(&[RED]))
        .unwrap();
    assert_ne!(picture(&ctx, &mut s), before);
    s.reset_link_colors(&ctx.device);
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn counts_of_parallel_links_set_the_width() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: 3,
            // The first two links are parallel, one each way.
            edges: vec![[0, 1], [1, 0], [1, 2]],
            positions: Some(vec![[-40.0, 0.0], [0.0, 0.0], [40.0, 0.0]]),
            sizes: Some(vec![1.0; 3]),
            ..Default::default()
        },
    )
    .unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    s.style_link_widths(&ctx.device, 4, &[], [1.0, 9.0], None)
        .unwrap();
    let thick = picture(&ctx, &mut s);
    let probe = |y: f32| at(&s, &thick, [-20.0, y]);
    // At zoom 2 a width of 9 reaches about 2 world units up; the single link at
    // the right (width 1) does not.
    let bg = at(&s, &thick, [-20.0, 40.0]);
    assert_ne!(probe(1.5), bg, "the doubled link is wide");
    assert_eq!(at(&s, &thick, [20.0, 1.5]), bg, "the single one is thin");
}

#[test]
fn bad_input_is_an_error_and_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    let d = &ctx.device;
    assert!(s
        .style_node_sizes(d, 1, &[1.0], [f32::NAN, f32::NAN], None)
        .is_err());
    assert!(s
        .style_node_sizes(d, 99, &[], [f32::NAN, f32::NAN], None)
        .is_err());
    assert!(s
        .style_node_sizes(d, 2, &[1.0; 3], [5.0, 2.0], None)
        .is_err());
    assert!(s
        .style_node_sizes(d, 0, &[], [f32::NAN, f32::NAN], Some(-1.0))
        .is_err());
    assert!(s
        .style_node_colors(d, 1, &[], &flat(&[RED]), &[], &[], &[])
        .is_err());
    assert!(s
        .style_node_colors(d, 1, &[], &[1.0, 0.0, 0.0], &[], &[], &[])
        .is_err());
    assert!(s
        .style_node_colors(d, 0, &[], &[], &[], &[1.0, 2.0], &[])
        .is_err());
    assert!(s.style_node_colors(d, 42, &[], &[], &[], &[], &[]).is_err());
    assert!(s
        .style_node_colors(d, 4, &[1.0; 2], &[], &[], &[], &[])
        .is_err());
    assert!(s.style_link_colors(d, 4, &[], &[], &[], &[], &[]).is_err());
    assert!(s
        .style_link_colors(d, 1, &[], &flat(&[RED]), &[], &[], &[])
        .is_err());
    assert!(s
        .style_link_widths(d, 2, &[1.0], [f32::NAN, f32::NAN], None)
        .is_err());
    assert!(s
        .style_link_widths(d, 77, &[], [f32::NAN, f32::NAN], None)
        .is_err());
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn new_data_starts_from_the_data_again() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    s.style_node_colors(&ctx.device, 0, &[], &[], &[], &[], &flat(&[RED]))
        .unwrap();
    s.style_link_widths(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(9.0))
        .unwrap();
    s.set_data(&ctx.device, line()).unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn an_empty_graph_takes_every_call_without_effect() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, GraphData::default()).unwrap();
    let d = &ctx.device;
    assert_eq!(s.edge_count(), 0);
    assert!(s
        .style_node_sizes(d, 3, &[], [f32::NAN, f32::NAN], None)
        .is_ok());
    assert!(s.style_node_colors(d, 5, &[], &[], &[], &[], &[]).is_ok());
    assert!(s.style_link_colors(d, 6, &[], &[], &[], &[], &[]).is_ok());
    assert!(s
        .style_link_widths(d, 4, &[], [f32::NAN, f32::NAN], None)
        .is_ok());
    s.reset_node_sizes(d);
    s.reset_node_colors(d);
    s.reset_link_colors(d);
    s.reset_link_widths(d);
}
