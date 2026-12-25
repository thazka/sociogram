mod common;

use common::{context, finish_capture, frozen, FORMAT, H, W};
use sociogram_core::{GraphData, SelectOp};
use sociogram_gpu::GpuContext;
use sociogram_web::{LinkClickSelection, Scene, SelectHit};

/// Two parallel opaque green links, at y = 0 (edge 0) and y = -40 (edge 1).
fn graph() -> GraphData {
    GraphData {
        node_count: 4,
        edges: vec![[0, 1], [2, 3]],
        positions: Some(vec![
            [-40.0, 0.0],
            [40.0, 0.0],
            [-40.0, -40.0],
            [40.0, -40.0],
        ]),
        sizes: Some(vec![6.0; 4]),
        ..Default::default()
    }
}

fn styled(ctx: &GpuContext, s: &mut Scene) {
    s.set_data(&ctx.device, graph()).unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    s.style_link_widths(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(4.0))
        .unwrap();
    s.style_link_colors(&ctx.device, 0, &[], &[], &[], &[], &[0.0, 1.0, 0.0, 1.0])
        .unwrap();
}

fn scene(ctx: &GpuContext) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    styled(ctx, &mut s);
    s
}

fn picture(ctx: &GpuContext, s: &mut Scene) -> Vec<u8> {
    s.request_capture(&ctx.device, &ctx.queue).unwrap();
    finish_capture(ctx, s).rgba
}

fn at(s: &Scene, rgba: &[u8], world: [f32; 2]) -> [u8; 3] {
    let p = s.camera().world_to_screen(world);
    let i = (p[1] as usize * W as usize + p[0] as usize) * 4;
    [rgba[i], rgba[i + 1], rgba[i + 2]]
}

/// Green of the middle of the two links.
fn greens(ctx: &GpuContext, s: &mut Scene) -> [u8; 2] {
    let p = picture(ctx, s);
    [at(s, &p, [0.0, 0.0])[1], at(s, &p, [0.0, -40.0])[1]]
}

fn highlight(ctx: &GpuContext, s: &mut Scene, links: Option<&[u32]>) {
    s.set_link_highlight(&ctx.device, &ctx.queue, links)
        .unwrap();
}

#[test]
fn links_outside_the_highlight_are_greyed_and_nodes_are_not() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);

    highlight(&ctx, &mut s, Some(&[1]));
    let [first, second] = greens(&ctx, &mut s);
    assert_eq!(second, 255, "the highlighted link keeps its colour");
    assert!(first < 80, "the other one is greyed: {first}");
    let after = picture(&ctx, &mut s);
    for node in [[-40.0, 0.0], [40.0, -40.0]] {
        assert_eq!(at(&s, &after, node), at(&s, &before, node));
    }

    highlight(&ctx, &mut s, Some(&[]));
    let both = greens(&ctx, &mut s);
    assert!(both[0] < 80 && both[1] < 80, "an empty list greys all");

    highlight(&ctx, &mut s, None);
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn highlighting_does_not_depend_on_the_selection_dimming() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_dim_unselected(&ctx.device, &ctx.queue, false);
    highlight(&ctx, &mut s, Some(&[1]));
    assert!(greens(&ctx, &mut s)[0] < 80);
    // With dimming off, a selection does not grey anything more.
    s.select_nodes(&ctx.device, &ctx.queue, &[0, 1], SelectOp::Replace)
        .unwrap();
    assert_eq!(greens(&ctx, &mut s)[1], 255);
}

#[test]
fn a_link_stays_bright_only_if_selection_and_highlight_both_keep_it() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.select_nodes(&ctx.device, &ctx.queue, &[0, 1], SelectOp::Replace)
        .unwrap();
    highlight(&ctx, &mut s, Some(&[1]));
    let both = greens(&ctx, &mut s);
    assert!(both[0] < 80 && both[1] < 80, "{both:?}");
    // Clearing the selection leaves the highlight.
    s.clear_selection(&ctx.device, &ctx.queue);
    let [first, second] = greens(&ctx, &mut s);
    assert!(first < 80);
    assert_eq!(second, 255);
}

#[test]
fn a_link_filter_works_beside_the_highlight_and_follows_the_dimming() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let filter = |s: &mut Scene, links: Option<&[u32]>| {
        s.set_link_filter(&ctx.device, &ctx.queue, links).unwrap();
    };
    // All nodes selected, so only the filter can grey a link.
    s.select_nodes(&ctx.device, &ctx.queue, &[0, 1, 2, 3], SelectOp::Replace)
        .unwrap();
    filter(&mut s, Some(&[1]));
    let [first, second] = greens(&ctx, &mut s);
    assert!(first < 80, "the link outside the filter is greyed: {first}");
    assert_eq!(second, 255);

    highlight(&ctx, &mut s, Some(&[0]));
    let both = greens(&ctx, &mut s);
    assert!(both[0] < 80 && both[1] < 80, "{both:?}");
    filter(&mut s, None);
    let [first, second] = greens(&ctx, &mut s);
    assert_eq!(first, 255, "the highlight outlives the filter");
    assert!(second < 80);
    highlight(&ctx, &mut s, None);

    filter(&mut s, Some(&[1]));
    s.set_dim_unselected(&ctx.device, &ctx.queue, false);
    assert_eq!(greens(&ctx, &mut s), [255, 255]);
    assert!(s
        .set_link_filter(&ctx.device, &ctx.queue, Some(&[2]))
        .is_err());
}

#[test]
fn a_hovered_link_is_not_greyed() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    highlight(&ctx, &mut s, Some(&[1]));
    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    assert_eq!(greens(&ctx, &mut s), [255, 255]);
}

#[test]
fn an_unknown_link_changes_nothing_and_new_data_drops_the_highlight() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    highlight(&ctx, &mut s, Some(&[1]));
    let before = picture(&ctx, &mut s);
    assert!(s
        .set_link_highlight(&ctx.device, &ctx.queue, Some(&[0, 2]))
        .is_err());
    assert_eq!(picture(&ctx, &mut s), before);
    styled(&ctx, &mut s);
    assert_eq!(greens(&ctx, &mut s), [255, 255]);
}

fn click_first_link(ctx: &GpuContext, s: &mut Scene, op: SelectOp) -> SelectHit {
    let p = s.camera().world_to_screen([0.0, 0.0]);
    s.select_at(&ctx.device, &ctx.queue, p[0], p[1], false, op)
        .unwrap()
}

#[test]
fn a_link_click_can_select_the_link_alone_or_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_link_click_selection(LinkClickSelection::Only);
    assert_eq!(
        click_first_link(&ctx, &mut s, SelectOp::Replace),
        SelectHit::Link(0)
    );
    assert!(s.selection().selected_nodes().is_empty());
    assert_eq!(s.selection().link_count_selected(), 1);
    assert_eq!(greens(&ctx, &mut s)[0], 255);
    assert!(greens(&ctx, &mut s)[1] < 80);
    click_first_link(&ctx, &mut s, SelectOp::Remove);
    assert_eq!(s.selection().link_count_selected(), 0);

    // The setting survives new data.
    styled(&ctx, &mut s);
    click_first_link(&ctx, &mut s, SelectOp::Replace);
    assert!(s.selection().selected_nodes().is_empty());

    s.set_link_click_selection(LinkClickSelection::Off);
    s.select_nodes(&ctx.device, &ctx.queue, &[2], SelectOp::Replace)
        .unwrap();
    assert_eq!(
        click_first_link(&ctx, &mut s, SelectOp::Replace),
        SelectHit::Ignored
    );
    assert_eq!(s.selection().selected_nodes(), vec![2], "left alone");

    s.set_link_click_selection(LinkClickSelection::WithEnds);
    click_first_link(&ctx, &mut s, SelectOp::Replace);
    assert_eq!(s.selection().selected_nodes(), vec![0, 1]);
}

#[test]
fn highlighting_also_works_with_the_styled_link_shader() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    // A curved look (with no bend) draws through the styled shader.
    s.set_link_look(sociogram_core::links::LinkLook {
        curved: true,
        curve_weight: 0.0,
        ..Default::default()
    })
    .unwrap();
    highlight(&ctx, &mut s, Some(&[1]));
    let [first, second] = greens(&ctx, &mut s);
    assert!(first < 80, "greyed: {first}");
    assert_eq!(second, 255);
}
