use sociogram_core::clusters::NO_CLUSTER;
use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, GridLayoutConfig, LayoutConfig};
use sociogram_gpu::{GpuContext, GpuLayout, MAX_CLUSTERS};

fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

/// No repulsion, links or gravity: only the clusters move nodes.
fn only_clusters() -> GridLayoutConfig {
    GridLayoutConfig {
        base: LayoutConfig {
            gravity: 0.0,
            center: 0.0,
            repulsion: 0.0,
            link_spring: 0.0,
            link_distance: 30.0,
            friction: 0.2,
            alpha_decay: 0.0,
            alpha_min: 0.001,
        },
        ..Default::default()
    }
}

/// 200 nodes scattered over a square; node `i` is in cluster `i % 2`.
fn scattered() -> Graph {
    let mut rng = Rng::new(11);
    let positions = (0..200)
        .map(|_| {
            [
                rng.next_f32() * 400.0 - 200.0,
                rng.next_f32() * 400.0 - 200.0,
            ]
        })
        .collect();
    Graph::new(GraphData {
        node_count: 200,
        positions: Some(positions),
        ..Default::default()
    })
    .unwrap()
}

fn ids() -> Vec<u32> {
    (0..200).map(|i| i % 2).collect()
}

fn run(ctx: &GpuContext, layout: &mut GpuLayout, steps: usize) -> Vec<[f32; 2]> {
    for _ in 0..steps {
        layout.step(&ctx.device, &ctx.queue);
    }
    layout.read_positions(&ctx.device, &ctx.queue)
}

/// Mean distance of the nodes of cluster `which` to their mean.
fn spread(p: &[[f32; 2]], ids: &[u32], which: u32) -> f32 {
    let own: Vec<_> = p
        .iter()
        .zip(ids)
        .filter(|(_, &i)| i == which)
        .map(|(p, _)| *p)
        .collect();
    let n = own.len() as f32;
    let mean = [
        own.iter().map(|p| p[0]).sum::<f32>() / n,
        own.iter().map(|p| p[1]).sum::<f32>() / n,
    ];
    own.iter()
        .map(|p| (p[0] - mean[0]).hypot(p[1] - mean[1]))
        .sum::<f32>()
        / n
}

#[test]
fn nodes_of_a_cluster_gather_around_its_centre_of_mass() {
    let Some(ctx) = context() else { return };
    let graph = scattered();
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_clusters()).unwrap();
    layout
        .set_clusters(&ctx.device, &ids(), 2, &[], 0.5)
        .unwrap();
    let before = [
        spread(graph.positions(), &ids(), 0),
        spread(graph.positions(), &ids(), 1),
    ];
    let after = run(&ctx, &mut layout, 60);
    for (which, was) in before.iter().enumerate() {
        let now = spread(&after, &ids(), which as u32);
        assert!(now < was * 0.2, "cluster {which}: {was} -> {now}");
    }
}

#[test]
fn a_fixed_place_wins_over_the_centre_of_mass_and_unclustered_nodes_stay() {
    let Some(ctx) = context() else { return };
    let graph = scattered();
    let mut ids = ids();
    ids[0] = NO_CLUSTER;
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_clusters()).unwrap();
    layout
        .set_clusters(
            &ctx.device,
            &ids,
            2,
            &[[100.0, 50.0], [f32::NAN, f32::NAN]],
            0.5,
        )
        .unwrap();
    let after = run(&ctx, &mut layout, 80);
    let own: Vec<_> = after
        .iter()
        .zip(&ids)
        .filter(|(_, &i)| i == 0)
        .map(|(p, _)| *p)
        .collect();
    let n = own.len() as f32;
    let mean = [
        own.iter().map(|p| p[0]).sum::<f32>() / n,
        own.iter().map(|p| p[1]).sum::<f32>() / n,
    ];
    assert!(
        (mean[0] - 100.0).abs() < 2.0 && (mean[1] - 50.0).abs() < 2.0,
        "{mean:?}"
    );
    assert_eq!(after[0], graph.positions()[0], "no cluster, no pull");
}

#[test]
fn without_strength_or_after_clearing_nothing_moves_them() {
    let Some(ctx) = context() else { return };
    let graph = scattered();
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_clusters()).unwrap();
    layout
        .set_clusters(&ctx.device, &ids(), 2, &[], 0.0)
        .unwrap();
    assert_eq!(run(&ctx, &mut layout, 5), graph.positions());
    layout
        .set_clusters(&ctx.device, &ids(), 2, &[], 0.5)
        .unwrap();
    layout.set_clusters(&ctx.device, &[], 0, &[], 0.0).unwrap();
    assert_eq!(layout.cluster_count(), 0);
    assert_eq!(run(&ctx, &mut layout, 5), graph.positions());
}

#[test]
fn bad_clusters_are_refused_and_change_nothing() {
    let Some(ctx) = context() else { return };
    let graph = scattered();
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_clusters()).unwrap();
    let good = ids();
    let mut out_of_range = good.clone();
    out_of_range[3] = 2;
    type Bad<'a> = (&'a [u32], usize, &'a [[f32; 2]], f32);
    let bad: [Bad; 8] = [
        (&good[..10], 2, &[], 0.5),
        (&out_of_range, 2, &[], 0.5),
        (&good, 0, &[], 0.5),
        (&good, MAX_CLUSTERS + 1, &[], 0.5),
        (&good, 2, &[[0.0, 0.0]], 0.5),
        (&good, 2, &[[0.0, f32::NAN], [0.0, 0.0]], 0.5),
        (&good, 2, &[], -1.0),
        (&good, 2, &[], f32::NAN),
    ];
    for (ids, count, fixed, strength) in bad {
        assert!(layout
            .set_clusters(&ctx.device, ids, count, fixed, strength)
            .is_err());
    }
    assert_eq!(layout.cluster_count(), 0);
    assert_eq!(run(&ctx, &mut layout, 3), graph.positions());
}
