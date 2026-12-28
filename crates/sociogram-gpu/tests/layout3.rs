//! The layout in space against forces worked out node by node.

use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, LayoutConfig};
use sociogram_gpu::{GpuContext, GpuError, GpuLayout3, MAX_GPU_NODES};

type Point = [f32; 3];

fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

fn graph(n: usize, edges: Vec<[u32; 2]>) -> Graph {
    Graph::new(GraphData {
        node_count: n,
        edges,
        ..Default::default()
    })
    .unwrap()
}

fn ball(n: usize, radius: f32) -> Vec<Point> {
    let mut rng = Rng::new(11);
    let mut at = || (rng.next_f32() * 2.0 - 1.0) * radius;
    let inside = |p: &Point| p.iter().map(|v| v * v).sum::<f32>() < radius * radius;
    std::iter::repeat_with(|| [at(), at(), at()])
        .filter(inside)
        .take(n)
        .collect()
}

/// Nothing but the forces that are switched on, and no friction.
fn no_forces() -> LayoutConfig {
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

/// How far each node moves in one step.
fn moved(
    ctx: &GpuContext,
    graph: &Graph,
    from: &[Point],
    config: LayoutConfig,
    half: f32,
) -> Vec<Point> {
    let (d, q) = (&ctx.device, &ctx.queue);
    let mut layout = GpuLayout3::new(d, graph, from, config, half).unwrap();
    layout.step(d, q);
    let to = layout.read_positions(d, q);
    let pairs = to.iter().zip(from);
    pairs
        .map(|(a, b)| std::array::from_fn(|k| a[k] - b[k]))
        .collect()
}

/// The median and the 95th percentile of the error of the repulsion, relative
/// to the exact one, for a sample of nodes.
fn push_error(ctx: &GpuContext, points: &[Point], half: f32) -> (f32, f32) {
    let n = points.len();
    let config = LayoutConfig {
        repulsion: 0.01,
        ..no_forces()
    };
    let got = moved(ctx, &graph(n, vec![]), points, config, half);
    let mut errors: Vec<f64> = (0..200)
        .map(|k| k * n / 200)
        .map(|i| {
            let mut exact = [0f64; 3];
            for (j, q) in points.iter().enumerate().filter(|(j, _)| *j != i) {
                let v: [f64; 3] = std::array::from_fn(|k| f64::from(points[i][k] - q[k]));
                let r2 = v.iter().map(|x| x * x).sum::<f64>();
                assert!(r2 > 1e-6, "{i} and {j} are in the same place");
                for k in 0..3 {
                    exact[k] += 0.01 * v[k] / r2.max(1.0);
                }
            }
            let gap = |k: usize| f64::from(got[i][k]) - exact[k];
            let size = exact.iter().map(|x| x * x).sum::<f64>();
            ((0..3).map(|k| gap(k).powi(2)).sum::<f64>() / size).sqrt()
        })
        .collect();
    errors.sort_by(f64::total_cmp);
    (errors[100] as f32, errors[190] as f32)
}

#[test]
fn the_push_is_close_to_the_exact_one_however_large_the_space_is() {
    let Some(ctx) = context() else { return };
    let points = ball(3_000, 800.0);
    for half in [1_000.0, 30_000.0] {
        let (median, p95) = push_error(&ctx, &points, half);
        assert!(median < 0.04 && p95 < 0.15, "{half}: {median} and {p95}");
    }
}

#[test]
fn the_push_worked_out_per_cell_is_as_close() {
    let Some(ctx) = context() else { return };
    let (median, p95) = push_error(&ctx, &ball(40_000, 3_000.0), 9_000.0);
    assert!(median < 0.03 && p95 < 0.10, "{median} and {p95}");
}

#[test]
fn springs_gravity_and_centre_are_exact() {
    let Some(ctx) = context() else { return };
    let from = [[0.0, 0.0, 0.0], [30.0, 40.0, 120.0], [-7.0, 5.0, 60.0]];
    let g = graph(3, vec![[0, 1]]);
    let spring = LayoutConfig {
        link_spring: 0.1,
        link_distance: 30.0,
        ..no_forces()
    };
    // The link is 130 long and pulls each end by 5 % of the 100 too many.
    let along = [30.0 / 130.0, 40.0 / 130.0, 120.0 / 130.0].map(|v: f32| v * 5.0);
    let got = moved(&ctx, &g, &from, spring, 1_000.0);
    let expected = [along, along.map(|v| -v), [0.0; 3]];
    let gravity = LayoutConfig {
        gravity: 0.02,
        ..no_forces()
    };
    let fallen = moved(&ctx, &g, &from, gravity, 1_000.0);
    let down = from.map(|p| p.map(|v| v * -0.02));
    let centre = LayoutConfig {
        center: 0.1,
        ..no_forces()
    };
    let drawn = moved(&ctx, &g, &from, centre, 1_000.0);
    let middle: Point = std::array::from_fn(|k| (from[0][k] + from[1][k] + from[2][k]) / 3.0);
    let to_middle = from.map(|p| std::array::from_fn(|k| (middle[k] - p[k]) * 0.1));
    for (what, got, expected) in [
        ("spring", got, expected),
        ("gravity", fallen, down),
        ("centre", drawn, to_middle),
    ] {
        for (a, b) in got.iter().zip(&expected) {
            let gap = (0..3).map(|k| (a[k] - b[k]).abs()).fold(0.0, f32::max);
            assert!(gap < 0.01, "{what}: {a:?} is not {b:?}");
        }
    }
}

#[test]
fn it_settles_as_a_ball_and_stays_finite() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let n = 600u32;
    let edges = (0..n).flat_map(|i| [[i, (i + 1) % n], [i, (i * 7 + 5) % n]]);
    let g = graph(n as usize, edges.collect());
    let start = ball(n as usize, 50.0);
    let mut layout = GpuLayout3::new(d, &g, &start, LayoutConfig::default(), 2_000.0).unwrap();
    assert!(!layout.is_settled());
    for _ in 0..700 {
        layout.step(d, q);
    }
    assert!(layout.is_settled());
    let end = layout.read_positions(d, q);
    assert!(end.iter().flatten().all(|v| v.is_finite()));
    let spread = |k: usize| {
        let mean = end.iter().map(|p| p[k]).sum::<f32>() / n as f32;
        let squares = end.iter().map(|p| (p[k] - mean).powi(2)).sum::<f32>();
        (squares / n as f32).sqrt()
    };
    let (x, y, z) = (spread(0), spread(1), spread(2));
    assert!(x > 60.0, "it spreads out: {x}");
    for other in [y, z] {
        assert!((0.6..1.7).contains(&(other / x)), "{x} {y} {z}");
    }
}

#[test]
fn pins_and_holds_keep_nodes_in_place() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let g = graph(3, vec![[0, 1], [1, 2]]);
    let start = [[0.0, 0.0, 0.0], [90.0, 0.0, 10.0], [0.0, 90.0, -40.0]];
    let mut layout = GpuLayout3::new(d, &g, &start, LayoutConfig::default(), 500.0).unwrap();
    layout.set_pinned(q, &[0]).unwrap();
    for _ in 0..5 {
        layout.step(d, q);
    }
    let after = layout.read_positions(d, q);
    assert_eq!(after[0], start[0]);
    assert_ne!(after[1], start[1]);
    // Only the held node moves, and it does not leave the space.
    layout.set_energy(0.0);
    layout.hold(2, [10.0, -20.0, 900.0], 0.0).unwrap();
    layout.step_held_only(d, q);
    assert_eq!(layout.alpha(), 0.0);
    let held = layout.read_positions(d, q);
    assert_eq!(held, [after[0], after[1], [10.0, -20.0, 500.0]]);
    layout.hold(2, [1.0, 2.0, 3.0], 0.3).unwrap();
    layout.step(d, q);
    assert_eq!(layout.read_positions(d, q)[2], [1.0, 2.0, 3.0]);
    assert_eq!(layout.alpha(), 0.3, "the drag keeps it warm");
    layout.release();
    layout.set_energy(0.0);
    layout.step_held_only(d, q);
    assert_eq!(layout.read_positions(d, q)[2], [1.0, 2.0, 3.0]);
}

/// The grid is as large as the graph was one step ago: a node that is dragged
/// far out makes it grow, and the others still feel the right push.
#[test]
fn the_grid_follows_a_node_that_is_dragged_far_out() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let config = LayoutConfig {
        repulsion: 100.0,
        ..no_forces()
    };
    let start = [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]];
    let mut layout = GpuLayout3::new(d, &graph(2, vec![]), &start, config, 4_000.0).unwrap();
    layout.hold(1, [2_000.0, 0.0, 0.0], 1.0).unwrap();
    layout.step(d, q); // still pushed from 10 away: by 10
    layout.step(d, q); // now from 2,010 away
    let x = layout.read_positions(d, q)[0][0];
    assert!((x - (-10.0 - 10.0 - 100.0 / 2_010.0)).abs() < 0.02, "{x}");
}

#[test]
fn a_changed_graph_takes_over_places_and_motion() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let g = graph(4, vec![[0, 1], [2, 3]]);
    let start = ball(4, 60.0);
    let make =
        |start: &[Point]| GpuLayout3::new(d, &g, start, LayoutConfig::default(), 500.0).unwrap();
    let mut old = make(&start);
    for _ in 0..4 {
        old.step(d, q);
    }
    let mut new = make(&start);
    new.set_energy(old.alpha());
    assert_ne!(new.read_positions(d, q), old.read_positions(d, q));
    new.carry_over(d, q, &old, &[(0, 0, 4)]);
    assert_eq!(new.read_positions(d, q), old.read_positions(d, q));
    // The grids differ by what the nodes moved since, so only nearly the same.
    old.step(d, q);
    new.step(d, q);
    for (a, b) in new
        .read_positions(d, q)
        .iter()
        .zip(old.read_positions(d, q))
    {
        assert!((0..3).all(|k| (a[k] - b[k]).abs() < 0.5), "{a:?} {b:?}");
    }
}

#[test]
fn bad_input_is_refused() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let g = graph(2, vec![[0, 1]]);
    let make =
        |at: &[Point], half: f32| GpuLayout3::new(d, &g, at, LayoutConfig::default(), half).err();
    let two = [[0.0; 3], [1.0; 3]];
    assert!(make(&two, 100.0).is_none());
    for (at, half) in [
        (&two[..1], 100.0),
        (&[[0.0; 3], [0.0, f32::NAN, 0.0]][..], 100.0),
        (&two[..], 0.0),
        (&two[..], f32::NAN),
    ] {
        assert!(matches!(make(at, half), Some(GpuError::InvalidInput(_))));
    }
    let many = graph(MAX_GPU_NODES + 1, vec![]);
    let at = vec![[0.0; 3]; MAX_GPU_NODES + 1];
    assert!(GpuLayout3::new(d, &many, &at, LayoutConfig::default(), 100.0).is_err());

    let mut l = GpuLayout3::new(d, &g, &two, LayoutConfig::default(), 100.0).unwrap();
    assert!(l.set_pinned(q, &[2]).is_err());
    assert!(l.hold(2, [0.0; 3], 0.1).is_err());
    assert!(l.hold(0, [0.0, 0.0, f32::INFINITY], 0.1).is_err());
    assert!(l.hold(0, [0.0; 3], 1.1).is_err());
    assert!(!l.has_hold());
    let bad = LayoutConfig {
        friction: 2.0,
        ..Default::default()
    };
    assert!(l.set_settings(bad).is_err());
    assert_eq!(l.settings(), LayoutConfig::default());
    l.set_energy(f32::NAN);
    assert_eq!(l.alpha(), 0.0);
}

#[test]
fn an_empty_graph_does_nothing() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let g = graph(0, vec![]);
    let mut l = GpuLayout3::new(d, &g, &[], LayoutConfig::default(), 100.0).unwrap();
    l.step(d, q);
    assert!(l.read_positions(d, q).is_empty());
}
