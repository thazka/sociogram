//! Clusters in the layout in space.

use sociogram_core::clusters::{MAX_CLUSTERS, NO_CLUSTER};
use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, LayoutConfig};
use sociogram_gpu::{GpuContext, GpuError, GpuLayout3};

type Point = [f32; 3];
const NOWHERE: Point = [f32::NAN; 3];

fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

/// No forces but the clusters, and no friction.
fn only_clusters() -> LayoutConfig {
    LayoutConfig {
        gravity: 0.0,
        center: 0.0,
        repulsion: 0.0,
        link_spring: 0.0,
        friction: 0.0,
        alpha_decay: 0.0,
        ..Default::default()
    }
}

fn scattered(n: usize, size: f32) -> Vec<Point> {
    let mut rng = Rng::new(17);
    let mut at = || (rng.next_f32() - 0.5) * size;
    (0..n).map(|_| [at(), at(), at() + 40.0]).collect()
}

fn layout(ctx: &GpuContext, start: &[Point], config: LayoutConfig) -> GpuLayout3 {
    let graph = Graph::new(GraphData {
        node_count: start.len(),
        ..Default::default()
    });
    GpuLayout3::new(&ctx.device, &graph.unwrap(), start, config, 5_000.0).unwrap()
}

fn step(ctx: &GpuContext, layout: &mut GpuLayout3) -> Vec<Point> {
    layout.step(&ctx.device, &ctx.queue);
    layout.read_positions(&ctx.device, &ctx.queue)
}

fn assert_close(got: &[Point], expected: &[Point], within: f32) {
    assert_eq!(got.len(), expected.len());
    for (i, (a, b)) in got.iter().zip(expected).enumerate() {
        let gap = (0..3).map(|k| (a[k] - b[k]).abs()).fold(0.0, f32::max);
        assert!(gap < within, "node {i}: {a:?} is not {b:?}");
    }
}

/// Where the nodes are after one step, worked out here.
fn pulled(start: &[Point], ids: &[u32], places: &[Point], strength: f32) -> Vec<Point> {
    let gathering = |id: u32| -> Point {
        match places.get(id as usize) {
            Some(p) if !p[0].is_nan() => *p,
            _ => {
                let own = || start.iter().zip(ids).filter(|(_, &i)| i == id);
                let n = own().count() as f32;
                std::array::from_fn(|k| own().map(|(p, _)| p[k]).sum::<f32>() / n)
            }
        }
    };
    let moved = start.iter().zip(ids).map(|(p, &id)| {
        if id == NO_CLUSTER {
            return *p;
        }
        let to = gathering(id);
        std::array::from_fn(|k| p[k] + (to[k] - p[k]) * strength)
    });
    moved.collect()
}

#[test]
fn nodes_are_pulled_to_the_middle_of_their_cluster_or_to_its_place() {
    let Some(ctx) = context() else { return };
    let start = scattered(300, 600.0);
    let ids: Vec<u32> = (0..300)
        .map(|i| if i % 4 == 3 { NO_CLUSTER } else { i % 4 })
        .collect();
    let places = [NOWHERE, [900.0, -300.0, 1_200.0], NOWHERE];
    for places in [&[][..], &places] {
        let mut l = layout(&ctx, &start, only_clusters());
        l.set_clusters(&ctx.device, &ids, 3, places, 0.25).unwrap();
        assert_eq!(l.cluster_count(), 3);
        let expected = pulled(&start, &ids, places, 0.25);
        let got = step(&ctx, &mut l);
        assert_close(&got, &expected, 0.05);
        assert_eq!(got[3], start[3], "no cluster, no pull");
        // Like all forces it gets weaker as the layout cools down.
        let mut cooler = layout(&ctx, &start, only_clusters());
        cooler.set_energy(0.5);
        let set = cooler.set_clusters(&ctx.device, &ids, 3, places, 0.25);
        set.unwrap();
        let expected = pulled(&start, &ids, places, 0.125);
        assert_close(&step(&ctx, &mut cooler), &expected, 0.05);
    }
}

/// Sums in fixed point must not overflow with every node in one cluster.
#[test]
fn one_cluster_takes_as_many_nodes_as_a_graph_has() {
    let Some(ctx) = context() else { return };
    let n = sociogram_gpu::MAX_GPU_NODES;
    let mut start = vec![[1_000.0, 1_000.0, 1_000.0]; n];
    start[0] = [0.0; 3];
    let mut l = layout(&ctx, &start, only_clusters());
    l.set_clusters(&ctx.device, &vec![0; n], 1, &[], 0.5)
        .unwrap();
    let got = step(&ctx, &mut l);
    assert_close(&got[..1], &[[500.0; 3]], 1.0);
}

#[test]
fn pins_and_clusters_do_not_undo_each_other() {
    let Some(ctx) = context() else { return };
    let start = scattered(4, 400.0);
    let ids = [0, 0, 1, 1];
    let place = [[0.0, 0.0, 300.0], [100.0, 0.0, -300.0]];
    for pins_first in [true, false] {
        let mut l = layout(&ctx, &start, only_clusters());
        if pins_first {
            l.set_pinned(&ctx.queue, &[1, 2]).unwrap();
        }
        l.set_clusters(&ctx.device, &ids, 2, &place, 0.5).unwrap();
        if !pins_first {
            l.set_pinned(&ctx.queue, &[1, 2]).unwrap();
        }
        let mut expected = pulled(&start, &ids, &place, 0.5);
        expected[1] = start[1];
        expected[2] = start[2];
        assert_close(&step(&ctx, &mut l), &expected, 0.05);
        // Without the pins the clusters are still there.
        let before = l.read_positions(&ctx.device, &ctx.queue);
        l.set_pinned(&ctx.queue, &[]).unwrap();
        let after = step(&ctx, &mut l);
        assert!((after[1][2] - before[1][2]).abs() > 10.0, "it is free");
        // Without the clusters the pins are still there.
        l.set_pinned(&ctx.queue, &[1]).unwrap();
        l.set_clusters(&ctx.device, &[], 0, &[], 0.0).unwrap();
        assert_eq!(l.cluster_count(), 0);
        let last = step(&ctx, &mut l);
        assert_eq!(last[1], after[1]);
        assert_ne!(last[0], after[0], "it goes on by itself");
    }
}

/// The sums of the clusters are in the buffer of the grid: neither may change the other.
#[test]
fn other_forces_stay_the_same_with_clusters_that_do_not_pull() {
    let Some(ctx) = context() else { return };
    let start = scattered(500, 300.0);
    let config = LayoutConfig {
        center: 0.1,
        ..Default::default()
    };
    let ids: Vec<u32> = (0..500).map(|i| i % 7).collect();
    let mut without = layout(&ctx, &start, config);
    let mut with = layout(&ctx, &start, config);
    with.set_clusters(&ctx.device, &ids, 7, &[], 1e-30).unwrap();
    for _ in 0..3 {
        assert_eq!(step(&ctx, &mut with), step(&ctx, &mut without));
    }
    with.set_clusters(&ctx.device, &ids, 7, &[], 0.0).unwrap();
    assert_eq!(step(&ctx, &mut with), step(&ctx, &mut without));
}

#[test]
fn bad_clusters_are_refused_and_change_nothing() {
    let Some(ctx) = context() else { return };
    let start = scattered(4, 100.0);
    let mut l = layout(&ctx, &start, only_clusters());
    let good = [0, 0, 1, 1];
    let half = [[0.0, 0.0, f32::NAN], [0.0; 3]];
    let endless = [[0.0, 0.0, f32::INFINITY], [0.0; 3]];
    type Bad<'a> = (&'a [u32], usize, &'a [Point], f32);
    let bad: [Bad; 8] = [
        (&good[..3], 2, &[], 0.5),
        (&[0, 0, 1, 2], 2, &[], 0.5),
        (&good, 0, &[], 0.5),
        (&good, MAX_CLUSTERS + 1, &[], 0.5),
        (&good, 2, &[[0.0; 3]], 0.5),
        (&good, 2, &half, 0.5),
        (&good, 2, &endless, 0.5),
        (&good, 2, &[], f32::NAN),
    ];
    for (ids, count, fixed, strength) in bad {
        let refused = l.set_clusters(&ctx.device, ids, count, fixed, strength);
        assert!(matches!(refused, Err(GpuError::InvalidInput(_))));
    }
    assert_eq!(l.cluster_count(), 0);
    assert_eq!(step(&ctx, &mut l), start);
}
