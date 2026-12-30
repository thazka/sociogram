//! Collision in the layout in space.

use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, LayoutConfig};
use sociogram_gpu::{GpuContext, GpuLayout3};

type Point = [f32; 3];

fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

/// No repulsion, links or gravity: only collision moves nodes.
fn only_collision() -> LayoutConfig {
    LayoutConfig {
        gravity: 0.0,
        center: 0.0,
        repulsion: 0.0,
        link_spring: 0.0,
        friction: 0.2,
        alpha_decay: 0.0,
        ..Default::default()
    }
}

fn layout(ctx: &GpuContext, start: &[Point], radii: &[f32], strength: f32) -> GpuLayout3 {
    let graph = Graph::new(GraphData {
        node_count: start.len(),
        ..Default::default()
    });
    let graph = graph.unwrap();
    let mut layout =
        GpuLayout3::new(&ctx.device, &graph, start, only_collision(), 5_000.0).unwrap();
    layout.set_collision(&ctx.device, radii, strength).unwrap();
    layout
}

fn run(ctx: &GpuContext, layout: &mut GpuLayout3, steps: usize) -> Vec<Point> {
    for _ in 0..steps {
        layout.step(&ctx.device, &ctx.queue);
    }
    layout.read_positions(&ctx.device, &ctx.queue)
}

fn dist(a: Point, b: Point) -> f32 {
    (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f32>().sqrt()
}

/// The share of touching that each pair lacks: the most, and all together.
fn overlap(p: &[Point], radii: &[f32]) -> (f32, f32) {
    let (mut worst, mut sum) = (0.0f32, 0.0);
    for i in 0..p.len() {
        for j in i + 1..p.len() {
            let reach = radii[i] + radii[j];
            let lacks = ((reach - dist(p[i], p[j])) / reach).max(0.0);
            worst = worst.max(lacks);
            sum += lacks;
        }
    }
    (worst, sum)
}

fn scattered(seed: u64, n: usize, size: f32) -> Vec<Point> {
    let mut rng = Rng::new(seed);
    let mut at = || (rng.next_f32() - 0.5) * size;
    (0..n).map(|_| [at(), at(), at()]).collect()
}

#[test]
fn overlapping_nodes_part_and_stop_at_touching_on_every_axis() {
    let Some(ctx) = context() else { return };
    for axis in 0..3 {
        let mut other = [0.0; 3];
        other[axis] = 5.0;
        let mut l = layout(&ctx, &[[0.0; 3], other], &[10.0; 2], 1.0);
        assert!(l.has_collision());
        let p = run(&ctx, &mut l, 60);
        let d = dist(p[0], p[1]);
        assert!((19.0..22.0).contains(&d), "axis {axis}: {d} {p:?}");
        // Once apart they stay put.
        let later = run(&ctx, &mut l, 20);
        assert!(dist(later[0], p[0]) < 0.05 && dist(later[1], p[1]) < 0.05);
    }
}

#[test]
fn nodes_that_do_not_overlap_do_not_move() {
    let Some(ctx) = context() else { return };
    // The last two are on top of each other as seen from the front.
    let start = [
        [0.0, 0.0, 0.0],
        [100.0, 0.0, 9.0],
        [-300.0, 250.0, -70.0],
        [-300.0, 250.0, -91.0],
    ];
    let mut l = layout(&ctx, &start, &[10.0; 4], 1.0);
    assert_eq!(run(&ctx, &mut l, 10), start);
}

#[test]
fn a_crowd_is_spread_until_nothing_overlaps_much() {
    let Some(ctx) = context() else { return };
    let radii: Vec<f32> = (0..400).map(|i| 3.0 + (i % 5) as f32 * 1.5).collect();
    let start = scattered(5, 400, 90.0);
    assert!(overlap(&start, &radii).0 > 0.8);
    let mut l = layout(&ctx, &start, &radii, 0.5);
    let (worst, _) = overlap(&run(&ctx, &mut l, 600), &radii);
    assert!(worst < 0.1, "worst overlap {worst} of touching");
}

#[test]
fn pinned_and_held_nodes_stay_and_the_others_give_way() {
    let Some(ctx) = context() else { return };
    let start = [
        [0.0; 3],
        [0.0, 0.0, 4.0],
        [200.0, 0.0, 0.0],
        [200.0, 4.0, 0.0],
    ];
    let mut l = layout(&ctx, &start, &[10.0; 4], 1.0);
    l.set_pinned(&ctx.queue, &[0]).unwrap();
    l.hold(2, start[2], 0.3).unwrap();
    let p = run(&ctx, &mut l, 80);
    assert_eq!([p[0], p[2]], [start[0], start[2]]);
    assert!(dist(p[0], p[1]) > 19.0 && dist(p[2], p[3]) > 19.0, "{p:?}");
}

/// Clusters replace the buffer that says which nodes are pinned.
#[test]
fn it_goes_on_with_clusters_that_come_later() {
    let Some(ctx) = context() else { return };
    let start = [[0.0; 3], [3.0, 0.0, 0.0], [0.0, 3.0, 0.0]];
    let mut l = layout(&ctx, &start, &[10.0; 3], 1.0);
    run(&ctx, &mut l, 1);
    l.set_clusters(&ctx.device, &[0, 0, 0], 1, &[[0.0; 3]], 0.05)
        .unwrap();
    l.set_pinned(&ctx.queue, &[0]).unwrap();
    let at = run(&ctx, &mut l, 0)[0];
    let p = run(&ctx, &mut l, 150);
    assert_eq!(p[0], at);
    let (worst, _) = overlap(&p, &[10.0; 3]);
    assert!(worst < 0.25, "{worst} {p:?}");
}

/// The same buffer, seen from a node that was pinned before.
#[test]
fn a_node_let_go_after_clusters_came_gives_way_again() {
    let Some(ctx) = context() else { return };
    let start = [[0.0; 3], [3.0, 0.0, 0.0]];
    let mut l = layout(&ctx, &start, &[10.0; 2], 1.0);
    l.set_pinned(&ctx.queue, &[0, 1]).unwrap();
    l.set_clusters(&ctx.device, &[0, 0], 1, &[[0.0; 3]], 0.0)
        .unwrap();
    l.set_pinned(&ctx.queue, &[1]).unwrap();
    let p = run(&ctx, &mut l, 60);
    assert_eq!(p[1], start[1]);
    assert!(dist(p[0], p[1]) > 19.0, "{p:?}");
}

#[test]
fn nodes_on_top_of_each_other_part_without_nan() {
    let Some(ctx) = context() else { return };
    // Two go opposite ways.
    let mut l = layout(&ctx, &[[7.0; 3]; 2], &[5.0; 2], 1.0);
    let p = run(&ctx, &mut l, 200);
    assert!(dist(p[0], p[1]) > 9.0, "{p:?}");
    let mut l = layout(&ctx, &[[7.0; 3]; 6], &[5.0; 6], 1.0);
    let p = run(&ctx, &mut l, 200);
    assert!(p.iter().flatten().all(|v| v.is_finite()), "{p:?}");
    let (worst, _) = overlap(&p, &[5.0; 6]);
    assert!(worst < 0.1, "{worst} {p:?}");
    // Into all of space, not only in a plane.
    for k in 0..3 {
        assert!(p.iter().any(|q| (q[k] - 7.0).abs() > 1.0), "{p:?}");
    }
}

#[test]
fn without_collision_or_with_strength_zero_nothing_changes() {
    let Some(ctx) = context() else { return };
    let start = [[0.0; 3], [2.0, 0.0, 0.0], [1.0, 1.0, 1.0]];
    let mut l = layout(&ctx, &start, &[10.0; 3], 0.0);
    assert!(!l.has_collision());
    assert_eq!(run(&ctx, &mut l, 20), start);
    // On, then off again.
    l.set_collision(&ctx.device, &[10.0; 3], 1.0).unwrap();
    assert!(l.has_collision());
    l.set_collision(&ctx.device, &[], 1.0).unwrap();
    assert!(!l.has_collision());
    assert_eq!(run(&ctx, &mut l, 5), start);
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
/// `others` are small nodes beside them that touch nothing. The sizes are such that
/// no node has more around it than it looks at in a step.
fn check_every_contact(others: usize) {
    let Some(ctx) = context() else { return };
    let mut rng = Rng::new(11);
    let (mut start, mut radii) = (Vec::new(), Vec::new());
    for k in 0..1000 {
        // Half of the nodes small, the others up to 10 wide.
        let mut radius = || match rng.next_f32() {
            t if t < 0.5 => 1.0 + 2.0 * t,
            t => 10.0 * t * t,
        };
        let r = [radius(), radius()];
        let at = [k % 10, k / 10 % 10, k / 100].map(|v| (v as f32 - 4.5) * 270.0 + 3.3);
        let turn = rng.next_f32() * std::f32::consts::TAU;
        let up = rng.next_f32() * 2.0 - 1.0;
        let around = (1.0 - up * up).sqrt();
        let d = (r[0] + r[1]) * 1.3 * rng.next_f32();
        let way = [around * turn.cos(), around * turn.sin(), up];
        start.extend([at, [0, 1, 2].map(|k| at[k] + d * way[k])]);
        radii.extend(r);
    }
    let pairs = start.len();
    start.extend((0..others).map(|k| {
        let [x, y, z] = [k % 40, k / 40 % 40, k / 1600].map(|v| v as f32 * 3.0);
        [1500.0 + x, y, z]
    }));
    radii.resize(start.len(), 1.0);
    let strength = 0.5;
    let mut l = layout(&ctx, &start, &radii, strength);
    let after = run(&ctx, &mut l, 1);
    assert_eq!(after[pairs..], start[pairs..]);
    let (mut touching, mut wrong) = (0, 0);
    for i in 0..pairs {
        let j = i ^ 1;
        let (ri, rj) = (radii[i], radii[j]);
        let d = dist(start[i], start[j]);
        let lacks = (ri + rj - d).max(0.0);
        touching += usize::from(lacks > 0.0);
        // The first of the steps that together undo this node's share.
        let share = rj * rj / (ri * ri + rj * rj);
        let moved = lacks * share * strength * only_collision().friction;
        let off = (0..3).any(|k| {
            let way = (start[i][k] - start[j][k]) / d;
            (after[i][k] - start[i][k] - way * moved).abs() > 0.002
        });
        wrong += usize::from(off);
    }
    assert!((1200..1900).contains(&touching), "{touching}");
    assert_eq!(wrong, 0, "of {pairs} nodes");
}

#[test]
fn a_huge_node_clears_the_small_ones_around_it() {
    let Some(ctx) = context() else { return };
    let mut start = scattered(3, 200, 110.0);
    start[0] = [0.0; 3];
    let radii: Vec<f32> = (0..200).map(|i| if i == 0 { 100.0 } else { 1.0 }).collect();
    let mut l = layout(&ctx, &start, &radii, 1.0);
    let p = run(&ctx, &mut l, 150);
    for (i, q) in p.iter().enumerate().skip(1) {
        assert!(dist(p[0], *q) > 99.0, "node {i} at {q:?}, huge {:?}", p[0]);
    }
}

/// Every pair of these overlaps, which are 1.8 billion: too many for a step.
/// The work has an end, and the nodes part all the same.
#[test]
fn a_large_graph_in_one_place_parts_without_holding_the_gpu_up() {
    let Some(ctx) = context() else { return };
    if ctx.is_software() {
        eprintln!("skipping GPU test: a software adapter says nothing about the time");
        return;
    }
    let start = vec![[3.0; 3]; 60_000];
    let radii: Vec<f32> = (0..start.len())
        .map(|i| if i % 9000 == 1 { 60.0 } else { 4.0 })
        .collect();
    let mut l = layout(&ctx, &start, &radii, 1.0);
    let mut slowest = 0.0f64;
    for _ in 0..20 {
        let from = std::time::Instant::now();
        run(&ctx, &mut l, 1);
        slowest = slowest.max(from.elapsed().as_secs_f64());
    }
    // Some 0.1 s on a laptop GPU; without an end it is seconds.
    assert!(slowest < 1.0, "a step took {slowest:.2} s");
    let p = run(&ctx, &mut l, 200);
    assert!(p.iter().flatten().all(|v| v.is_finite()));
    let far = p.iter().filter(|q| dist(**q, [3.0; 3]) > 50.0).count();
    assert!(far > 50_000, "only {far} nodes got away");
}

/// A node with more around it than it looks at in a step takes others each time,
/// until it has found the one that it touches.
#[test]
fn what_one_step_leaves_out_comes_in_a_later_one() {
    let Some(ctx) = context() else { return };
    let mut start = vec![[0.1; 3], [1.0, 0.1, 0.1]];
    // In the next cell, just out of reach.
    start.extend(vec![[2.5, 0.1, 0.1]; 20_000]);
    start.extend((0..40_000).map(|k| [k % 200, k / 200, 50].map(|v| v as f32 * 4.0)));
    // The last one is free, so that its number is not that of the first pick.
    let last = start.len() - 1;
    start.swap(0, last);
    let pinned: Vec<u32> = (0..last as u32).collect();
    let mut l = layout(&ctx, &start, &vec![1.0; start.len()], 1.0);
    l.set_pinned(&ctx.queue, &pinned).unwrap();
    let p = run(&ctx, &mut l, 1)[last];
    assert_eq!(p, start[last], "found at once: the scene is too small");
    let p = run(&ctx, &mut l, 400)[last];
    assert!(dist(p, start[last]) > 0.1, "never found: {p:?}");
}

#[test]
fn bad_input_is_refused_and_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut l = layout(&ctx, &[[0.0; 3], [1.0, 0.0, 0.0]], &[3.0; 2], 0.5);
    let bad: [(&[f32], f32); 6] = [
        (&[3.0], 0.5),
        (&[3.0, -1.0], 0.5),
        (&[3.0, f32::NAN], 0.5),
        (&[3.0, f32::INFINITY], 0.5),
        (&[3.0, 3.0], 1.5),
        (&[3.0, 3.0], f32::NAN),
    ];
    for (radii, strength) in bad {
        let refused = l.set_collision(&ctx.device, radii, strength).is_err();
        assert!(refused, "{radii:?} {strength}");
    }
    assert!(l.has_collision(), "still on after refusals");
}
