mod common;

use common::{context, frozen, FORMAT, H, W};
use sociogram_core::clusters::NO_CLUSTER;
use sociogram_core::GraphData;
use sociogram_gpu::GpuContext;
use sociogram_web::{Change, Scene};

/// Six nodes: three on the left, three on the right.
fn graph() -> GraphData {
    GraphData {
        node_count: 6,
        positions: Some(vec![
            [-60.0, -10.0],
            [-50.0, 10.0],
            [-40.0, 0.0],
            [40.0, 0.0],
            [50.0, 10.0],
            [60.0, -10.0],
        ]),
        sizes: Some(vec![6.0; 6]),
        ..Default::default()
    }
}

fn scene(ctx: &GpuContext) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, graph()).unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    s
}

fn labels(s: &mut Scene) -> Vec<[f32; 5]> {
    let flat = s.cluster_labels();
    flat.as_chunks::<5>().0.to_vec()
}

#[test]
fn clusters_are_found_where_their_nodes_are() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    assert!(labels(&mut s).is_empty());
    s.set_clusters(&ctx.device, &[0, 0, 0, 1, 1, 1], 2, &[], 0.0)
        .unwrap();
    assert_eq!(s.cluster_count(), 2);
    let l = labels(&mut s);
    assert_eq!(l.len(), 2);
    let left = s.camera().world_to_screen([-50.0, 0.0]);
    let right = s.camera().world_to_screen([50.0, 0.0]);
    assert!(
        (l[0][0] - left[0]).abs() < 0.5 && (l[0][1] - left[1]).abs() < 0.5,
        "{l:?}"
    );
    assert!((l[1][0] - right[0]).abs() < 0.5, "{l:?}");
    assert_eq!((l[0][2], l[0][4], l[1][2], l[1][4]), (0.0, 3.0, 1.0, 3.0));
    assert!(l[0][3] > 0.0);
}

#[test]
fn a_cluster_without_nodes_has_no_label() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_clusters(&ctx.device, &[0, 0, 0, 2, 2, NO_CLUSTER], 3, &[], 0.0)
        .unwrap();
    let ids: Vec<f32> = labels(&mut s).iter().map(|l| l[2]).collect();
    assert_eq!(ids, [0.0, 2.0]);
}

#[test]
fn bad_clusters_are_refused_and_change_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let ok = [0, 0, 0, 1, 1, 1];
    assert!(s.set_clusters(&ctx.device, &ok[..5], 2, &[], 0.5).is_err());
    assert!(s.set_clusters(&ctx.device, &ok, 1, &[], 0.5).is_err());
    assert!(s.set_clusters(&ctx.device, &ok, 2, &[1.0], 0.5).is_err());
    assert!(s.set_clusters(&ctx.device, &ok, 2, &[], f32::NAN).is_err());
    assert_eq!(s.cluster_count(), 0);
    assert!(labels(&mut s).is_empty());
}

#[test]
fn empty_ids_remove_the_clusters() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_clusters(&ctx.device, &[0, 0, 0, 1, 1, 1], 2, &[], 0.5)
        .unwrap();
    s.set_clusters(&ctx.device, &[], 0, &[], 0.0).unwrap();
    assert_eq!(s.cluster_count(), 0);
    assert!(labels(&mut s).is_empty());
}

#[test]
fn new_data_starts_without_clusters() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_clusters(&ctx.device, &[0, 0, 0, 1, 1, 1], 2, &[], 0.5)
        .unwrap();
    s.set_data(&ctx.device, graph()).unwrap();
    assert_eq!(s.cluster_count(), 0);
}

#[test]
fn clusters_follow_their_nodes_through_an_update() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_clusters(&ctx.device, &[0, 0, 0, 1, 1, 1], 2, &[], 0.0)
        .unwrap();
    // Remove one node of each cluster; add two to the second and one to none.
    s.update_data(
        &ctx.device,
        &ctx.queue,
        Change {
            add_nodes: 3,
            positions: &[[45.0, 5.0], [55.0, 5.0], [0.0, 40.0]],
            clusters: &[1, 1, NO_CLUSTER],
            remove_nodes: &[0, 3],
            ..Default::default()
        },
    )
    .unwrap();
    let l = labels(&mut s);
    assert_eq!(l.len(), 2);
    assert_eq!((l[0][2], l[0][4]), (0.0, 2.0));
    assert_eq!((l[1][2], l[1][4]), (1.0, 4.0));
}

#[test]
fn an_update_checks_the_clusters_of_added_nodes() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let mut change = |add: usize, clusters: &[u32]| {
        s.update_data(
            &ctx.device,
            &ctx.queue,
            Change {
                add_nodes: add,
                clusters,
                ..Default::default()
            },
        )
        .is_err()
    };
    assert!(change(1, &[0]), "there are no clusters yet");
    drop(change);
    s.set_clusters(&ctx.device, &[0, 0, 0, 1, 1, 1], 2, &[], 0.0)
        .unwrap();
    let mut change = |add: usize, clusters: &[u32]| {
        s.update_data(
            &ctx.device,
            &ctx.queue,
            Change {
                add_nodes: add,
                clusters,
                ..Default::default()
            },
        )
        .is_err()
    };
    assert!(change(2, &[0]), "one entry per added node");
    assert!(change(1, &[2]), "cluster out of range");
    assert_eq!(s.node_count(), 6, "nothing changed");
}

#[test]
fn added_nodes_without_clusters_go_unclustered() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.set_clusters(&ctx.device, &[0, 0, 0, 1, 1, 1], 2, &[], 0.0)
        .unwrap();
    s.update_data(
        &ctx.device,
        &ctx.queue,
        Change {
            add_nodes: 1,
            ..Default::default()
        },
    )
    .unwrap();
    let total: f32 = labels(&mut s).iter().map(|l| l[4]).sum();
    assert_eq!(total, 6.0);
}
