mod common;

use common::{context, finish_capture, frozen, FORMAT, H, W};
use sociogram_core::links::LinkLook;
use sociogram_core::GraphData;
use sociogram_gpu::GpuContext;
use sociogram_web::Scene;

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const NO_COLOR: [f32; 4] = [f32::NAN; 4];

/// A link from x = -40 to 40 (4 px wide, opaque green) with a second one far
/// below it, and a self-loop: edges 0, 1 and 2. The zoom is 2.
fn scene(ctx: &GpuContext) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: 4,
            edges: vec![[0, 1], [2, 3], [0, 0]],
            positions: Some(vec![
                [-40.0, 0.0],
                [40.0, 0.0],
                [-40.0, -40.0],
                [40.0, -40.0],
            ]),
            sizes: Some(vec![1.0; 4]),
            ..Default::default()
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

fn picture(ctx: &GpuContext, s: &mut Scene) -> Vec<u8> {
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

fn centre_now(ctx: &GpuContext, s: &mut Scene) -> [u8; 3] {
    let p = picture(ctx, s);
    at(s, &p, [0.0, 0.0])
}

fn lit(rgba: &[u8]) -> usize {
    let bg = background(rgba);
    rgba.chunks(4).filter(|p| p[..3] != bg).count()
}

/// 4 px above the link (2 world units at zoom 2): outside a 4 px wide link,
/// inside the same link made 9 px wide.
const NEAR_EDGE: [f32; 2] = [0.0, 2.0];

#[test]
fn a_hovered_link_is_wider_and_can_have_its_own_colour() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    let bg = background(&before);
    assert_eq!(at(&s, &before, NEAR_EDGE), bg);

    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    let hovered = picture(&ctx, &mut s);
    assert_eq!(
        at(&s, &hovered, NEAR_EDGE),
        [0, 255, 0],
        "wider, same colour"
    );
    assert!(lit(&hovered) > lit(&before));

    s.set_link_emphasis(&ctx.device, RED, 5.0, 5.0).unwrap();
    let red = picture(&ctx, &mut s);
    assert_eq!(at(&s, &red, [0.0, 0.0]), [255, 0, 0], "the hover colour");
    assert_eq!(at(&s, &red, NEAR_EDGE), [255, 0, 0]);

    s.set_hovered_link(&ctx.device, None).unwrap();
    assert_eq!(picture(&ctx, &mut s), before);
    assert_eq!(s.hovered_link(), None);
}

#[test]
fn the_extra_width_can_be_chosen_and_nothing_means_no_change() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    s.set_link_emphasis(&ctx.device, NO_COLOR, 0.0, 5.0)
        .unwrap();
    assert_eq!(picture(&ctx, &mut s), before, "no extra width, no colour");
    s.set_link_emphasis(&ctx.device, NO_COLOR, 20.0, 5.0)
        .unwrap();
    assert!(lit(&picture(&ctx, &mut s)) > lit(&before) * 3);
}

#[test]
fn a_focused_link_is_wider_and_the_hovered_one_lies_above_it() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    s.set_focused_link(&ctx.device, Some(0)).unwrap();
    let focused = picture(&ctx, &mut s);
    assert_eq!(at(&s, &focused, NEAR_EDGE), [0, 255, 0]);
    assert_eq!(s.focused_link(), Some(0));
    // Both on the same link: the hover colour wins, the wider of the two shows.
    s.set_link_emphasis(&ctx.device, RED, 5.0, 12.0).unwrap();
    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    let both = picture(&ctx, &mut s);
    assert_eq!(at(&s, &both, [0.0, 0.0]), [255, 0, 0]);
    // 7 px above: outside the 9 px wide hovered link, inside the 16 px wide focused one.
    assert_eq!(at(&s, &both, [0.0, 3.5]), [0, 255, 0], "the focus is wider");
    s.set_focused_link(&ctx.device, None).unwrap();
    s.set_hovered_link(&ctx.device, None).unwrap();
    assert_eq!(picture(&ctx, &mut s), before);
}

#[test]
fn a_selection_does_not_dim_the_hovered_link() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    // Selecting a node outside the first link dims that link.
    s.select_nodes(
        &ctx.device,
        &ctx.queue,
        &[2],
        sociogram_core::SelectOp::Replace,
    )
    .unwrap();
    let dim = picture(&ctx, &mut s);
    assert!(at(&s, &dim, [0.0, 0.0])[1] < 60, "dimmed");
    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    let hovered = picture(&ctx, &mut s);
    assert!(
        at(&s, &hovered, NEAR_EDGE)[1] > 200,
        "the hovered link is bright"
    );
    assert!(
        at(&s, &hovered, [0.0, -40.0])[1] < 60,
        "the others stay dim"
    );
}

#[test]
fn a_hovered_link_follows_the_curve_and_the_other_look_settings() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let look = LinkLook {
        curved: true,
        curve_weight: 1.0,
        curve_distance: 0.1,
        ..Default::default()
    };
    s.set_link_look(look).unwrap();
    let before = picture(&ctx, &mut s);
    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    s.set_link_emphasis(&ctx.device, RED, 5.0, 5.0).unwrap();
    let hovered = picture(&ctx, &mut s);
    // The top of the curve (y = 4) is drawn in red, the straight line is not.
    assert_eq!(at(&s, &hovered, [0.0, 4.0]), [255, 0, 0]);
    assert_eq!(at(&s, &hovered, [0.0, 0.0]), background(&before));
}

#[test]
fn a_self_loop_or_no_link_draws_nothing_extra() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    s.set_hovered_link(&ctx.device, Some(2)).unwrap();
    assert_eq!(picture(&ctx, &mut s), before, "a self-loop is not drawn");
    assert_eq!(s.link_ends(2), Some([0, 0]));
    assert_eq!(s.link_ends(9), None);
}

#[test]
fn new_data_clears_hover_and_focus_but_keeps_the_settings() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_link_emphasis(&ctx.device, RED, 7.0, 7.0).unwrap();
    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    s.set_focused_link(&ctx.device, Some(1)).unwrap();
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: 2,
            edges: vec![[0, 1]],
            positions: Some(vec![[-40.0, 0.0], [40.0, 0.0]]),
            sizes: Some(vec![1.0; 2]),
            ..Default::default()
        },
    )
    .unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    assert_eq!((s.hovered_link(), s.focused_link()), (None, None));
    let plain = picture(&ctx, &mut s);
    s.set_hovered_link(&ctx.device, Some(0)).unwrap();
    assert_eq!(centre_now(&ctx, &mut s), [255, 0, 0], "the colour stayed");
    s.set_hovered_link(&ctx.device, None).unwrap();
    assert_eq!(picture(&ctx, &mut s), plain);
}

#[test]
fn a_wide_link_is_picked_from_further_away() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    // 18 px above the link: far from a 4 px wide one (6 px reach plus its half width).
    let far = s.camera().world_to_screen([0.0, 9.0]);
    assert_eq!(s.pick_link(far[0], far[1]), None);
    let near = s.camera().world_to_screen([0.0, 3.0]);
    assert_eq!(s.pick_link(near[0], near[1]), Some(0));
    // The same link, 30 px wide, reaches that far.
    s.style_link_widths(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(30.0))
        .unwrap();
    assert_eq!(s.pick_link(far[0], far[1]), Some(0));
    // Width scale counts too.
    s.style_link_widths(&ctx.device, 0, &[], [f32::NAN, f32::NAN], Some(4.0))
        .unwrap();
    s.set_link_look(LinkLook {
        width_scale: 8.0,
        ..Default::default()
    })
    .unwrap();
    assert_eq!(s.pick_link(far[0], far[1]), Some(0));
}

#[test]
fn bad_input_is_an_error_and_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = picture(&ctx, &mut s);
    let d = &ctx.device;
    assert!(s.set_hovered_link(d, Some(3)).is_err());
    assert!(s.set_focused_link(d, Some(99)).is_err());
    assert!(s.set_link_emphasis(d, RED, -1.0, 5.0).is_err());
    assert!(s.set_link_emphasis(d, RED, 5.0, 101.0).is_err());
    assert!(s.set_link_emphasis(d, RED, f32::NAN, 5.0).is_err());
    assert!(s
        .set_link_emphasis(d, [1.0, f32::NAN, 0.0, 1.0], 5.0, 5.0)
        .is_err());
    assert_eq!(picture(&ctx, &mut s), before);
    assert_eq!((s.hovered_link(), s.focused_link()), (None, None));
}

#[test]
fn an_empty_graph_takes_every_call() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, GraphData::default()).unwrap();
    assert!(s.set_hovered_link(&ctx.device, None).is_ok());
    assert!(s.set_hovered_link(&ctx.device, Some(0)).is_err());
    assert_eq!(s.pick_link(10.0, 10.0), None);
    assert!(s.set_link_emphasis(&ctx.device, NO_COLOR, 5.0, 5.0).is_ok());
    picture(&ctx, &mut s);
}

/// 80 x 80 nodes in a grid, a link from every node to the one on its right:
/// 6,320 links, enough for the search to build a grid over them. The view is
/// large enough that neighbouring rows are about 24 pixels apart.
fn big_grid(ctx: &GpuContext) -> Scene {
    let side = 80usize;
    let mut positions = Vec::new();
    let mut edges = Vec::new();
    for row in 0..side {
        for col in 0..side {
            positions.push([col as f32 * 10.0, row as f32 * 10.0]);
            if col + 1 < side {
                edges.push([(row * side + col) as u32, (row * side + col + 1) as u32]);
            }
        }
    }
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: side * side,
            edges,
            positions: Some(positions),
            sizes: Some(vec![0.5; side * side]),
            ..Default::default()
        },
    )
    .unwrap();
    s.resize(2000.0, 2000.0);
    s.fit_view(0.0, 0.05).unwrap();
    s
}

fn link_at(s: &mut Scene, world: [f32; 2]) -> Option<usize> {
    let p = s.camera().world_to_screen(world);
    s.pick_link(p[0], p[1])
}

#[test]
fn the_same_link_is_found_by_the_first_scan_and_by_the_grid_after_it() {
    let Some(ctx) = context() else { return };
    let mut s = big_grid(&ctx);
    s.set_link_index(true);
    // The link of row 3 from column 5 to 6 (index 3 * 79 + 5): its middle.
    let (mid, expected) = ([55.0, 30.0], Some(3 * 79 + 5));
    // The first search scans, the second builds the grid, the third and later use it.
    for round in 0..4 {
        assert_eq!(link_at(&mut s, mid), expected, "search {round}");
        assert_eq!(
            link_at(&mut s, [55.0, 35.0]),
            None,
            "between two rows, search {round}"
        );
    }
    // A hair above the link, still within reach.
    assert_eq!(link_at(&mut s, [55.0, 30.4]), expected);
    // Curved links bend away from the line: the grid is built again for the curve.
    s.set_link_look(LinkLook {
        curved: true,
        curve_weight: 1.0,
        curve_distance: 1.0,
        ..Default::default()
    })
    .unwrap();
    // The top of the curve of that link: 10 long, so 5 away from the line.
    for round in 0..3 {
        assert_eq!(
            link_at(&mut s, [55.0, 35.0]),
            expected,
            "curved, search {round}"
        );
        assert_eq!(
            link_at(&mut s, [55.0, 30.0]),
            None,
            "the straight line is empty, search {round}"
        );
    }
    s.set_link_look(LinkLook::default()).unwrap();
    for round in 0..3 {
        assert_eq!(
            link_at(&mut s, mid),
            expected,
            "straight again, search {round}"
        );
    }
}

#[test]
fn new_data_does_not_leave_an_old_grid_behind() {
    let Some(ctx) = context() else { return };
    let mut s = big_grid(&ctx);
    s.set_link_index(true);
    for _ in 0..3 {
        assert_eq!(link_at(&mut s, [55.0, 30.0]), Some(3 * 79 + 5));
    }
    // The same grid of nodes, but the links lead one row further down.
    let side = 80usize;
    let positions: Vec<[f32; 2]> = (0..side * side)
        .map(|i| [(i % side) as f32 * 10.0, (i / side) as f32 * 10.0])
        .collect();
    let edges: Vec<[u32; 2]> = (0..side * (side - 1))
        .filter(|i| i % side + 1 < side)
        .map(|i| [i as u32, (i + side + 1) as u32])
        .collect();
    s.set_data(
        &ctx.device,
        GraphData {
            node_count: side * side,
            edges,
            positions: Some(positions),
            sizes: Some(vec![0.5; side * side]),
            ..Default::default()
        },
    )
    .unwrap();
    s.fit_view(0.0, 0.05).unwrap();
    for round in 0..3 {
        // The old link along row 3 is gone; the first new link of row 3 runs
        // from (50, 30) to (60, 40): its middle is (55, 35).
        assert_eq!(link_at(&mut s, [55.0, 30.0]), None, "search {round}");
        assert!(link_at(&mut s, [55.0, 35.0]).is_some(), "search {round}");
    }
}

#[test]
fn neighbors_are_each_listed_once_without_the_node() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    let data = GraphData {
        node_count: 4,
        edges: vec![[2, 0], [0, 2], [0, 1], [0, 0]],
        ..Default::default()
    };
    s.set_data(&ctx.device, data).unwrap();
    assert_eq!(s.neighbors(0), Some(vec![1, 2]));
    assert_eq!(s.neighbors(3), Some(vec![]));
    assert_eq!(s.neighbors(4), None);
}
