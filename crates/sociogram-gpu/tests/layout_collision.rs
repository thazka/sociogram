use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, GridLayoutConfig, LayoutConfig};
use sociogram_gpu::{GpuContext, GpuLayout};

fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

/// No repulsion, links or gravity: only collision moves nodes.
fn only_collision() -> GridLayoutConfig {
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

fn graph_at(positions: Vec<[f32; 2]>) -> Graph {
    Graph::new(GraphData {
        node_count: positions.len(),
        positions: Some(positions),
        ..Default::default()
    })
    .unwrap()
}

fn run(ctx: &GpuContext, layout: &mut GpuLayout, steps: usize) -> Vec<[f32; 2]> {
    for _ in 0..steps {
        layout.step(&ctx.device, &ctx.queue);
    }
    layout.read_positions(&ctx.device, &ctx.queue)
}

fn dist(a: [f32; 2], b: [f32; 2]) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

#[test]
fn overlapping_nodes_part_and_stop_at_touching() {
    let Some(ctx) = context() else { return };
    let graph = graph_at(vec![[0.0, 0.0], [5.0, 0.0]]);
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout
        .set_collision(&ctx.device, &[10.0, 10.0], 1.0)
        .unwrap();
    assert!(layout.has_collision());
    let p = run(&ctx, &mut layout, 60);
    let d = dist(p[0], p[1]);
    assert!((19.0..22.0).contains(&d), "{d} {p:?}");
    // Once apart they stay put.
    let later = run(&ctx, &mut layout, 20);
    assert!(dist(later[0], p[0]) < 0.05 && dist(later[1], p[1]) < 0.05);
}

#[test]
fn nodes_that_do_not_overlap_do_not_move() {
    let Some(ctx) = context() else { return };
    let start = vec![[0.0, 0.0], [100.0, 0.0], [0.0, 100.0], [-300.0, 250.0]];
    let graph = graph_at(start.clone());
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout.set_collision(&ctx.device, &[10.0; 4], 1.0).unwrap();
    assert_eq!(run(&ctx, &mut layout, 10), start);
}

#[test]
fn a_crowd_is_spread_until_nothing_overlaps_much() {
    let Some(ctx) = context() else { return };
    let mut rng = Rng::new(5);
    let positions: Vec<[f32; 2]> = (0..150)
        .map(|_| {
            [
                rng.next_f32() * 200.0 - 100.0,
                rng.next_f32() * 200.0 - 100.0,
            ]
        })
        .collect();
    let radii: Vec<f32> = (0..150).map(|i| 3.0 + (i % 5) as f32 * 1.5).collect();
    let graph = graph_at(positions);
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout.set_collision(&ctx.device, &radii, 0.5).unwrap();
    let p = run(&ctx, &mut layout, 600);
    let mut worst = 0.0f32;
    for i in 0..p.len() {
        for j in i + 1..p.len() {
            let reach = radii[i] + radii[j];
            worst = worst.max((reach - dist(p[i], p[j])) / reach);
        }
    }
    assert!(
        worst < 0.1,
        "worst overlap {worst} of the touching distance"
    );
}

#[test]
fn a_pinned_node_stays_and_the_other_gives_way() {
    let Some(ctx) = context() else { return };
    let graph = graph_at(vec![[0.0, 0.0], [4.0, 0.0]]);
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout.set_pinned(&ctx.queue, &[0]).unwrap();
    layout
        .set_collision(&ctx.device, &[10.0, 10.0], 1.0)
        .unwrap();
    let p = run(&ctx, &mut layout, 80);
    assert_eq!(p[0], [0.0, 0.0]);
    assert!(dist(p[0], p[1]) > 19.0, "{p:?}");
}

#[test]
fn nodes_on_top_of_each_other_part_without_nan() {
    let Some(ctx) = context() else { return };
    let graph = graph_at(vec![[7.0, 7.0]; 3]);
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout.set_collision(&ctx.device, &[5.0; 3], 1.0).unwrap();
    let p = run(&ctx, &mut layout, 200);
    assert!(p.iter().flatten().all(|v| v.is_finite()), "{p:?}");
    for i in 0..3 {
        for j in i + 1..3 {
            assert!(dist(p[i], p[j]) > 9.0, "{p:?}");
        }
    }
}

#[test]
fn without_collision_or_with_strength_zero_nothing_changes() {
    let Some(ctx) = context() else { return };
    let start = vec![[0.0, 0.0], [2.0, 0.0], [1.0, 1.0]];
    let reference = {
        let graph = graph_at(start.clone());
        let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
        run(&ctx, &mut layout, 20)
    };
    assert_eq!(reference, start);
    let graph = graph_at(start.clone());
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout.set_collision(&ctx.device, &[10.0; 3], 0.0).unwrap();
    assert!(!layout.has_collision());
    assert_eq!(run(&ctx, &mut layout, 20), start);
    // On, then off again.
    layout.set_collision(&ctx.device, &[10.0; 3], 1.0).unwrap();
    assert!(layout.has_collision());
    layout.set_collision(&ctx.device, &[], 1.0).unwrap();
    assert!(!layout.has_collision());
}

/// The order in which contacts are visited decides how well sizes this mixed
/// come to rest: about 1.5 with one grid for all, 5 with a grid per size.
#[test]
fn a_crowd_of_very_mixed_sizes_comes_to_rest_with_little_overlap() {
    let Some(ctx) = context() else { return };
    let radii: Vec<f32> = (0..150)
        .map(|i| 30f32.powf((i % 25) as f32 / 24.0))
        .collect();
    let crowds = 8;
    let mut sum = 0.0;
    for seed in 0..crowds {
        let mut rng = Rng::new(seed + 5);
        let mut at = || rng.next_f32() * 200.0 - 100.0;
        let graph = graph_at((0..150).map(|_| [at(), at()]).collect());
        let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
        layout.set_collision(&ctx.device, &radii, 0.5).unwrap();
        let p = run(&ctx, &mut layout, 600);
        for i in 0..p.len() {
            for j in i + 1..p.len() {
                let reach = radii[i] + radii[j];
                sum += ((reach - dist(p[i], p[j])) / reach).max(0.0);
            }
        }
    }
    let mean = sum / crowds as f32;
    assert!(mean < 2.7, "overlaps add up to {mean} touching distances");
}

/// Few nodes share one grid.
#[test]
fn every_contact_is_found_whatever_the_sizes_and_the_place() {
    check_every_contact(0);
}

/// Many small ones among them make it worth a grid per size.
#[test]
fn every_contact_is_found_across_grids() {
    check_every_contact(60_000);
}

/// Pairs far from each other, so each push can be worked out by hand: nodes of
/// all sizes, on both sides of zero, over many times the width of the grids.
/// `others` are small nodes to the right of them that touch nothing.
fn check_every_contact(others: usize) {
    let Some(ctx) = context() else { return };
    let mut rng = Rng::new(11);
    let (mut positions, mut radii) = (Vec::new(), Vec::new());
    for k in 0..900 {
        // Half of the nodes small, the others up to 60 wide.
        let mut radius = || match rng.next_f32() {
            t if t < 0.5 => 0.2 + 2.0 * t,
            t => 60.0 * t * t,
        };
        let r = [radius(), radius()];
        let at = [(k % 30) as f32, (k / 30) as f32].map(|v| (v - 14.5) * 270.0 + 3.3);
        let (a, d) = (
            rng.next_f32() * std::f32::consts::TAU,
            (r[0] + r[1]) * 1.3 * rng.next_f32(),
        );
        positions.extend([at, [at[0] + d * a.cos(), at[1] + d * a.sin()]]);
        radii.extend(r);
    }
    let pairs = positions.len();
    positions
        .extend((0..others).map(|k| [4200.0 + (k % 300) as f32 * 2.0, (k / 300) as f32 * 2.0]));
    radii.resize(positions.len(), 0.4);
    let graph = graph_at(positions.clone());
    let config = GridLayoutConfig {
        space_half: 5000.0,
        ..only_collision()
    };
    let mut layout = GpuLayout::new(&ctx.device, &graph, config).unwrap();
    layout.set_collision(&ctx.device, &radii, 1.0).unwrap();
    let after = run(&ctx, &mut layout, 1);
    let friction = config.base.friction;
    let (mut touching, mut wrong) = (0, 0);
    assert_eq!(after[pairs..], positions[pairs..]);
    for i in 0..pairs {
        let j = i ^ 1;
        let (ri, rj) = (radii[i], radii[j]);
        let d = dist(positions[i], positions[j]);
        let overlap = (ri + rj - d).max(0.0);
        touching += usize::from(overlap > 0.0);
        // The first of the steps that together undo this node's share.
        let moved = overlap * rj * rj / (ri * ri + rj * rj) * friction;
        let off = (0..2).any(|axis| {
            let way = (positions[i][axis] - positions[j][axis]) / d;
            (after[i][axis] - positions[i][axis] - way * moved).abs() > 0.01
        });
        wrong += usize::from(off);
    }
    assert!((1000..1700).contains(&touching), "{touching}");
    assert_eq!(wrong, 0, "of {pairs} nodes");
}

#[test]
fn a_huge_node_clears_the_small_ones_around_it() {
    let Some(ctx) = context() else { return };
    let mut rng = Rng::new(3);
    let mut positions = vec![[0.0, 0.0]];
    positions
        .extend((0..60).map(|_| [rng.next_f32() * 160.0 - 80.0, rng.next_f32() * 160.0 - 80.0]));
    let radii: Vec<f32> = (0..61).map(|i| if i == 0 { 100.0 } else { 1.0 }).collect();
    let graph = graph_at(positions);
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout.set_collision(&ctx.device, &radii, 1.0).unwrap();
    let p = run(&ctx, &mut layout, 150);
    for (i, q) in p.iter().enumerate().skip(1) {
        assert!(
            dist(p[0], *q) > 99.0,
            "node {i} at {q:?}, huge at {:?}",
            p[0]
        );
    }
}

#[test]
fn bad_input_is_refused_and_changes_nothing() {
    let Some(ctx) = context() else { return };
    let graph = graph_at(vec![[0.0, 0.0], [1.0, 0.0]]);
    let mut layout = GpuLayout::new(&ctx.device, &graph, only_collision()).unwrap();
    layout.set_collision(&ctx.device, &[3.0, 3.0], 0.5).unwrap();
    let bad: [(&[f32], f32); 6] = [
        (&[3.0], 0.5),
        (&[3.0, -1.0], 0.5),
        (&[3.0, f32::NAN], 0.5),
        (&[3.0, f32::INFINITY], 0.5),
        (&[3.0, 3.0], 1.5),
        (&[3.0, 3.0], f32::NAN),
    ];
    for (radii, strength) in bad {
        assert!(
            layout.set_collision(&ctx.device, radii, strength).is_err(),
            "{radii:?} {strength}"
        );
    }
    assert!(layout.has_collision(), "still on after refusals");
}
