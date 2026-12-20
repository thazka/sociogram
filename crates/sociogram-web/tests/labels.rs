mod common;

use common::{context, frozen, FORMAT, H, W};
use sociogram_core::{GraphData, SelectOp};
use sociogram_web::{Scene, MAX_LABELS};

/// A star: node 0 is linked to 1, 2 and 3; node 4 is alone. Positions are
/// spread on a line, 1 unit = 1 pixel around the middle of the 200 x 100 view.
fn star(sizes: Option<Vec<f32>>) -> GraphData {
    GraphData {
        node_count: 5,
        edges: vec![[0, 1], [0, 2], [0, 3]],
        positions: Some(vec![
            [-40.0, 0.0],
            [-20.0, 0.0],
            [0.0, 0.0],
            [20.0, 0.0],
            [40.0, 0.0],
        ]),
        sizes,
        ..Default::default()
    }
}

fn scene(ctx: &sociogram_gpu::GpuContext, data: GraphData) -> Scene {
    let mut scene = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    scene.set_data(&ctx.device, data).unwrap();
    // The camera fits the graph; 1 unit = 1 pixel is easier to read in the checks.
    scene.fit_view(0.0, 0.0).unwrap();
    scene
}

fn ids(scene: &Scene, top_n: usize) -> Vec<u32> {
    scene
        .label_picks(&[], top_n, 0, 100, true)
        .unwrap()
        .iter()
        .map(|p| p.index)
        .collect()
}

#[test]
fn without_weights_nodes_are_ranked_by_their_number_of_links() {
    let Some(ctx) = context() else { return };
    let s = scene(&ctx, star(None));
    // Node 0 has three links, nodes 1 to 3 one each, node 4 none; ties go to the lower index.
    assert_eq!(ids(&s, 3), vec![0, 1, 2]);
    assert_eq!(ids(&s, 5), vec![0, 1, 2, 3, 4]);
}

#[test]
fn sizes_the_host_gave_rank_before_links_do() {
    let Some(ctx) = context() else { return };
    let s = scene(&ctx, star(Some(vec![1.0, 2.0, 3.0, 4.0, 9.0])));
    assert_eq!(ids(&s, 3), vec![4, 3, 2]);
}

#[test]
fn explicit_weights_win_and_new_data_goes_back_to_the_defaults() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, star(None));
    s.set_label_weights(&[0.0, 0.0, 0.0, 5.0, 6.0]).unwrap();
    assert_eq!(ids(&s, 2), vec![4, 3]);
    s.set_data(&ctx.device, star(None)).unwrap();
    assert_eq!(ids(&s, 1), vec![0]);
}

#[test]
fn bad_weights_are_rejected_and_change_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, star(None));
    assert!(s.set_label_weights(&[1.0, 2.0]).is_err());
    assert!(s
        .set_label_weights(&[1.0, 2.0, f32::NAN, 4.0, 5.0])
        .is_err());
    assert!(s
        .set_label_weights(&[1.0, 2.0, 3.0, f32::INFINITY, 5.0])
        .is_err());
    assert_eq!(ids(&s, 1), vec![0]);
}

#[test]
fn positions_are_screen_pixels_and_follow_the_camera() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, star(None));
    let before = s.label_picks(&[], 5, 0, 0, true).unwrap();
    let node0 = before.iter().find(|p| p.index == 0).unwrap();
    // The bottom of the node: its centre plus its drawn radius (default size 5).
    let expect = s.camera().world_to_screen([-40.0, 0.0]);
    let radius = (5.0 * s.camera().zoom.sqrt()).max(1.0);
    assert_eq!((node0.x, node0.y), (expect[0], expect[1] + radius));
    s.pan_by_pixels(500.0, 0.0);
    assert!(
        s.label_picks(&[], 5, 0, 0, true).unwrap().is_empty(),
        "everything moved off screen"
    );
}

#[test]
fn a_selection_changes_who_is_labelled_and_who_is_dimmed() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, star(None));
    s.select_nodes(&ctx.device, &ctx.queue, &[4], SelectOp::Replace)
        .unwrap();
    let picks = s.label_picks(&[], 2, 0, 100, true).unwrap();
    let order: Vec<u32> = picks.iter().map(|p| p.index).collect();
    assert_eq!(order, vec![4, 0, 1]);
    assert_eq!(
        picks.iter().map(|p| p.dimmed).collect::<Vec<_>>(),
        vec![false, true, true]
    );
    // Without labels for the unselected, only the selected node is left.
    let only = s.label_picks(&[], 2, 0, 100, false).unwrap();
    assert_eq!(only.len(), 1);
    // Clearing the selection brings the normal order and no dimming back.
    s.clear_selection(&ctx.device, &ctx.queue);
    assert!(s
        .label_picks(&[], 2, 0, 100, true)
        .unwrap()
        .iter()
        .all(|p| !p.dimmed));
}

#[test]
fn an_empty_selection_dims_every_label() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, star(None));
    s.select_nodes(&ctx.device, &ctx.queue, &[], SelectOp::Replace)
        .unwrap();
    let picks = s.label_picks(&[], 3, 0, 100, true).unwrap();
    assert_eq!(picks.len(), 3);
    assert!(picks.iter().all(|p| p.dimmed));
}

#[test]
fn oversized_requests_are_rejected() {
    let Some(ctx) = context() else { return };
    let s = scene(&ctx, star(None));
    assert!(s.label_picks(&[], MAX_LABELS + 1, 0, 0, true).is_err());
    assert!(s.label_picks(&[], 0, MAX_LABELS + 1, 0, true).is_err());
    assert!(s.label_picks(&[], 0, 0, MAX_LABELS + 1, true).is_err());
    let too_long = vec![0u32; sociogram_web::MAX_INDEX_LIST + 1];
    assert!(s.label_picks(&too_long, 0, 0, 0, true).is_err());
    assert!(s.label_picks(&[0, 99], 0, 0, 0, true).is_ok());
}

#[test]
fn an_empty_graph_has_no_labels() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, GraphData::default()).unwrap();
    assert!(s.label_picks(&[], 5, 5, 5, true).unwrap().is_empty());
    assert!(s.set_label_weights(&[]).is_ok());
    assert!(s.set_label_weights(&[1.0]).is_err());
}
