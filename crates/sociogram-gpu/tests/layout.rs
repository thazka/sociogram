use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, GridLayout, GridLayoutConfig, LayoutConfig};
use sociogram_gpu::{GpuContext, GpuError, GpuLayout, MAX_GPU_NODES};

fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

fn pure(spring: f32, gravity: f32, repulsion: f32) -> GridLayoutConfig {
    GridLayoutConfig {
        base: LayoutConfig {
            gravity,
            center: 0.0,
            repulsion,
            link_spring: spring,
            link_distance: 30.0,
            friction: 0.2,
            alpha_decay: 0.0,
            alpha_min: 0.001,
        },
        ..Default::default()
    }
}

fn dist(a: [f32; 2], b: [f32; 2]) -> f32 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

/// Random graph with positions snapped to multiples of 0.25, so cell
/// assignment is exact in f32 on both CPU and GPU (cell size 32 is a power of two).
fn snapped_graph(n: u32) -> Graph {
    let mut rng = Rng::new(7);
    let positions: Vec<[f32; 2]> = (0..n)
        .map(|_| {
            let x = ((rng.next_f32() * 400.0 - 200.0) * 4.0).round() / 4.0;
            let y = ((rng.next_f32() * 400.0 - 200.0) * 4.0).round() / 4.0;
            [x, y]
        })
        .collect();
    let mut edges: Vec<[u32; 2]> = (0..n).map(|i| [i, (i + 1) % n]).collect();
    edges.extend((0..n).map(|i| [i, (i * 5 + 3) % n]));
    Graph::new(GraphData {
        node_count: n as usize,
        edges,
        positions: Some(positions),
        ..Default::default()
    })
    .unwrap()
}

fn max_abs_diff(a: &[[f32; 2]], b: &[[f32; 2]]) -> f32 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .zip(b)
        .map(|(p, q)| (p[0] - q[0]).abs().max((p[1] - q[1]).abs()))
        .fold(0.0, f32::max)
}

fn compare_with_oracle(steps: usize, tolerance: f32) {
    let Some(ctx) = context() else { return };
    let graph = snapped_graph(200);
    let config = GridLayoutConfig::default();
    let mut gpu = GpuLayout::new(&ctx.device, &graph, config).unwrap();
    let mut cpu = GridLayout::new(&graph, config).unwrap();
    for _ in 0..steps {
        gpu.step(&ctx.device, &ctx.queue);
        cpu.step(&graph);
    }
    let got = gpu.read_positions(&ctx.device, &ctx.queue);
    let diff = max_abs_diff(&got, cpu.positions());
    assert!(
        diff < tolerance,
        "GPU and CPU oracle differ by {diff} after {steps} step(s)"
    );
}

#[test]
fn one_step_matches_cpu_oracle() {
    compare_with_oracle(1, 1e-3);
}

#[test]
fn five_steps_match_cpu_oracle() {
    compare_with_oracle(5, 1e-2);
}

#[test]
fn spring_converges_to_link_distance_on_gpu() {
    let Some(ctx) = context() else { return };
    let graph = Graph::new(GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[0.0, 0.0], [1.0, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut gpu = GpuLayout::new(&ctx.device, &graph, pure(0.1, 0.0, 0.0)).unwrap();
    for _ in 0..500 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert!((dist(p[0], p[1]) - 30.0).abs() < 0.01);
}

#[test]
fn positions_stay_inside_the_space() {
    let Some(ctx) = context() else { return };
    let graph = Graph::new(GraphData {
        node_count: 2,
        positions: Some(vec![[1023.0, 0.0], [1023.5, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut gpu = GpuLayout::new(&ctx.device, &graph, pure(0.0, 0.0, 1.0e6)).unwrap();
    for _ in 0..20 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    for p in gpu.read_positions(&ctx.device, &ctx.queue) {
        assert!(p[0].is_finite() && p[1].is_finite());
        assert!(p[0].abs() <= 1024.0 && p[1].abs() <= 1024.0);
    }
}

#[test]
fn empty_graph_steps_without_panicking() {
    let Some(ctx) = context() else { return };
    let graph = Graph::new(GraphData::default()).unwrap();
    let mut gpu = GpuLayout::new(&ctx.device, &graph, GridLayoutConfig::default()).unwrap();
    gpu.step(&ctx.device, &ctx.queue);
    assert!(gpu.read_positions(&ctx.device, &ctx.queue).is_empty());
}

#[test]
fn graph_without_edges_works() {
    let Some(ctx) = context() else { return };
    let graph = Graph::new(GraphData {
        node_count: 10,
        ..Default::default()
    })
    .unwrap();
    let mut gpu = GpuLayout::new(&ctx.device, &graph, GridLayoutConfig::default()).unwrap();
    gpu.step(&ctx.device, &ctx.queue);
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert_eq!(p.len(), 10);
    assert!(p.iter().all(|v| v[0].is_finite() && v[1].is_finite()));
}

#[test]
fn rejects_too_many_nodes_and_bad_settings() {
    let Some(ctx) = context() else { return };
    let big = Graph::new(GraphData {
        node_count: MAX_GPU_NODES + 1,
        ..Default::default()
    })
    .unwrap();
    assert!(matches!(
        GpuLayout::new(&ctx.device, &big, GridLayoutConfig::default()),
        Err(GpuError::InvalidInput(_))
    ));

    let small = Graph::new(GraphData {
        node_count: 1,
        ..Default::default()
    })
    .unwrap();
    for bad in [
        GridLayoutConfig {
            grid_dim: 0,
            ..Default::default()
        },
        GridLayoutConfig {
            grid_dim: 2,
            ..Default::default()
        },
        GridLayoutConfig {
            grid_dim: 100,
            ..Default::default()
        },
        GridLayoutConfig {
            grid_dim: 512,
            ..Default::default()
        },
        GridLayoutConfig {
            space_half: f32::NAN,
            ..Default::default()
        },
        GridLayoutConfig {
            space_half: -1.0,
            ..Default::default()
        },
    ] {
        assert!(matches!(
            GpuLayout::new(&ctx.device, &small, bad),
            Err(GpuError::InvalidInput(_))
        ));
    }
}

fn two_nodes_30_apart() -> Graph {
    Graph::new(GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[0.0, 0.0], [30.0, 0.0]]),
        ..Default::default()
    })
    .unwrap()
}

#[test]
fn a_held_node_follows_its_target_and_its_neighbour_reacts() {
    let Some(ctx) = context() else { return };
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), pure(0.1, 0.0, 0.0)).unwrap();
    gpu.hold(0, [100.0, 0.0], 0.0).unwrap();
    for _ in 0..500 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert!(
        dist(p[0], [100.0, 0.0]) < 1e-3,
        "held node is at the target, got {:?}",
        p[0]
    );
    assert!(
        (dist(p[0], p[1]) - 30.0).abs() < 0.05,
        "neighbour settled at link distance"
    );
}

#[test]
fn a_released_node_obeys_physics_again() {
    let Some(ctx) = context() else { return };
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), pure(0.1, 0.0, 0.0)).unwrap();
    gpu.hold(0, [100.0, 0.0], 0.0).unwrap();
    for _ in 0..5 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    gpu.release();
    assert!(!gpu.has_hold());
    for _ in 0..20 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert!(
        p[0][0] < 99.0,
        "the spring pulls the released node back, got {:?}",
        p[0]
    );
}

#[test]
fn a_pinned_node_stays_put_while_free_nodes_and_neighbours_move() {
    let Some(ctx) = context() else { return };
    let graph = Graph::new(GraphData {
        node_count: 3,
        edges: vec![[0, 1], [1, 2]],
        positions: Some(vec![[0.0, 0.0], [10.0, 0.0], [20.0, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut gpu = GpuLayout::new(&ctx.device, &graph, pure(0.1, 0.0, 0.0)).unwrap();
    gpu.set_pinned(&ctx.queue, &[0]).unwrap();
    for _ in 0..500 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert_eq!(p[0], [0.0, 0.0], "pinned node did not move at all");
    assert!(
        (dist(p[0], p[1]) - 30.0).abs() < 0.1,
        "free neighbour moved to link distance"
    );
    assert!((dist(p[1], p[2]) - 30.0).abs() < 0.1);
}

#[test]
fn a_pinned_node_that_is_dragged_stays_where_it_is_dropped() {
    let Some(ctx) = context() else { return };
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), pure(0.1, 0.0, 0.0)).unwrap();
    gpu.set_pinned(&ctx.queue, &[0]).unwrap();
    gpu.hold(0, [50.0, 0.0], 0.0).unwrap();
    for _ in 0..20 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    gpu.release();
    for _ in 0..50 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert!(
        dist(p[0], [50.0, 0.0]) < 1e-3,
        "dropped at the drag target, got {:?}",
        p[0]
    );
}

#[test]
fn unpinning_lets_the_node_move_again() {
    let Some(ctx) = context() else { return };
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), pure(0.1, 0.0, 0.0)).unwrap();
    gpu.set_pinned(&ctx.queue, &[0, 1]).unwrap();
    gpu.set_pinned(&ctx.queue, &[]).unwrap();
    // Link distance is 30 and the nodes start 30 apart, so push one away first.
    gpu.hold(1, [200.0, 0.0], 0.0).unwrap();
    for _ in 0..5 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    gpu.release();
    for _ in 0..20 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert!(
        p[0][0] > 1.0,
        "the unpinned node 0 was pulled toward node 1, got {:?}",
        p[0]
    );
}

#[test]
fn bad_hold_and_pin_input_is_an_error() {
    let Some(ctx) = context() else { return };
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), pure(0.1, 0.0, 0.0)).unwrap();
    assert!(matches!(
        gpu.hold(2, [0.0, 0.0], 0.3),
        Err(GpuError::InvalidInput(_))
    ));
    assert!(matches!(
        gpu.hold(0, [f32::NAN, 0.0], 0.3),
        Err(GpuError::InvalidInput(_))
    ));
    assert!(matches!(
        gpu.hold(0, [0.0, 0.0], 1.5),
        Err(GpuError::InvalidInput(_))
    ));
    assert!(matches!(
        gpu.set_pinned(&ctx.queue, &[0, 2]),
        Err(GpuError::InvalidInput(_))
    ));
    assert!(!gpu.has_hold(), "a rejected hold leaves nothing held");
}

#[test]
fn a_hold_keeps_the_layout_awake_even_when_it_would_have_cooled_down() {
    let Some(ctx) = context() else { return };
    let mut config = pure(0.1, 0.0, 0.0);
    config.base.alpha_decay = 0.5; // alpha falls below alpha_min within 30 steps
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), config).unwrap();
    for _ in 0..30 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    assert!(gpu.is_settled(), "without a hold the layout cools down");
    gpu.hold(0, [10.0, 0.0], 0.0).unwrap();
    assert!(!gpu.is_settled(), "a hold wakes it up");
    for _ in 0..30 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    assert!(!gpu.is_settled(), "and keeps it awake while held");
    gpu.release();
    for _ in 0..30 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    assert!(gpu.is_settled(), "after release it cools down again");
}

#[test]
fn center_force_matches_the_cpu_oracle() {
    let Some(ctx) = context() else { return };
    let graph = snapped_graph(200);
    let mut config = GridLayoutConfig::default();
    config.base.center = 0.05;
    let mut gpu = GpuLayout::new(&ctx.device, &graph, config).unwrap();
    let mut cpu = GridLayout::new(&graph, config).unwrap();
    for (steps, tolerance) in [(1usize, 1e-3f32), (4, 1e-2)] {
        for _ in 0..steps {
            gpu.step(&ctx.device, &ctx.queue);
            cpu.step(&graph);
        }
        let got = gpu.read_positions(&ctx.device, &ctx.queue);
        let diff = max_abs_diff(&got, cpu.positions());
        assert!(diff < tolerance, "GPU and CPU differ by {diff}");
    }
    // The force must actually do something, or agreement would prove nothing.
    let mut without = GridLayout::new(&graph, GridLayoutConfig::default()).unwrap();
    for _ in 0..5 {
        without.step(&graph);
    }
    assert!(max_abs_diff(cpu.positions(), without.positions()) > 1.0);
}

#[test]
fn held_only_steps_move_just_the_held_node_and_keep_energy_and_velocities() {
    let Some(ctx) = context() else { return };
    // 100 apart with a rest length of 30: both nodes pick up velocity at once.
    let graph = Graph::new(GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[0.0, 0.0], [100.0, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut config = pure(0.1, 0.0, 0.0);
    config.base.alpha_decay = 0.01; // so a decay during held steps would show
    let new = || GpuLayout::new(&ctx.device, &graph, config).unwrap();
    let (mut held, mut control) = (new(), new()); // identical histories
    for gpu in [&mut held, &mut control] {
        for _ in 0..3 {
            gpu.step(&ctx.device, &ctx.queue);
        }
    }
    let before = held.read_positions(&ctx.device, &ctx.queue);
    let energy = held.alpha();
    held.hold(0, before[0], 0.0).unwrap(); // held where it already is
    for _ in 0..5 {
        held.step_held_only(&ctx.device, &ctx.queue);
    }
    assert_eq!(held.read_positions(&ctx.device, &ctx.queue), before);
    assert_eq!(held.alpha(), energy, "no decay");
    // Node 1 kept its velocity: its next normal step matches the untouched layout.
    held.release();
    held.step(&ctx.device, &ctx.queue);
    control.step(&ctx.device, &ctx.queue);
    let a = held.read_positions(&ctx.device, &ctx.queue);
    let b = control.read_positions(&ctx.device, &ctx.queue);
    assert!(dist(b[1], before[1]) > 0.1, "node 1 really was moving");
    assert!(
        dist(a[1], b[1]) < 1e-3,
        "velocity kept: {:?} vs {:?}",
        a[1],
        b[1]
    );
    // The held node follows a target while the other stays.
    held.hold(0, [-50.0, 10.0], 0.0).unwrap();
    held.step_held_only(&ctx.device, &ctx.queue);
    let after = held.read_positions(&ctx.device, &ctx.queue);
    assert!(dist(after[0], [-50.0, 10.0]) < 1e-3);
    assert_eq!(after[1], a[1]);
    held.release();
    held.step_held_only(&ctx.device, &ctx.queue); // no hold: nothing happens
    assert_eq!(held.read_positions(&ctx.device, &ctx.queue), after);
}

#[test]
fn settings_apply_at_run_time_and_invalid_ones_change_nothing() {
    let Some(ctx) = context() else { return };
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), pure(0.1, 0.0, 0.0)).unwrap();
    let mut wider = gpu.settings();
    wider.link_distance = 60.0;
    gpu.set_settings(wider).unwrap();
    for _ in 0..500 {
        gpu.step(&ctx.device, &ctx.queue);
    }
    let p = gpu.read_positions(&ctx.device, &ctx.queue);
    assert!(
        (dist(p[0], p[1]) - 60.0).abs() < 0.05,
        "got {}",
        dist(p[0], p[1])
    );
    let mut bad = wider;
    bad.friction = 1.0;
    assert!(matches!(
        gpu.set_settings(bad),
        Err(GpuError::InvalidInput(_))
    ));
    assert_eq!(gpu.settings(), wider);
}

#[test]
fn energy_is_clamped() {
    let Some(ctx) = context() else { return };
    let mut gpu = GpuLayout::new(&ctx.device, &two_nodes_30_apart(), pure(0.1, 0.0, 0.0)).unwrap();
    for (input, want) in [(0.5, 0.5), (-1.0, 0.0), (7.0, 1.0), (f32::NAN, 0.0)] {
        gpu.set_energy(input);
        assert_eq!(gpu.alpha(), want);
    }
}
