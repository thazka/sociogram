//! The layout for browsers without WebGPU against the one on the GPU.

use sociogram_core::clusters::NO_CLUSTER;
use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, GridLayout, GridLayoutConfig, LayoutConfig};
use sociogram_gpu::{GpuContext, GpuLayout};

fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

/// Positions are multiples of 0.25, so both find the same grid cell for a node.
fn snapped_graph(n: u32) -> Graph {
    let mut rng = Rng::new(7);
    let mut at = || ((rng.next_f32() * 400.0 - 200.0) * 4.0).round() / 4.0;
    Graph::new(GraphData {
        node_count: n as usize,
        edges: (0..n)
            .flat_map(|i| [[i, (i + 1) % n], [i, (i * 5 + 3) % n]])
            .collect(),
        positions: Some((0..n).map(|_| [at(), at()]).collect()),
        ..Default::default()
    })
    .unwrap()
}

fn max_abs_diff(a: &[[f32; 2]], b: &[[f32; 2]]) -> f32 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .flatten()
        .zip(b.iter().flatten())
        .map(|(p, q)| (p - q).abs())
        .fold(0.0, f32::max)
}

/// The layout in browsers without WebGPU must behave like the one on the GPU,
/// also while nodes are pinned, dragged and let go.
#[test]
fn pins_and_holds_match_the_cpu_layout() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let graph = snapped_graph(200);
    let config = GridLayoutConfig::default();
    let mut gpu = GpuLayout::new(d, &graph, config).unwrap();
    let mut cpu = GridLayout::new(&graph, config).unwrap();
    let check = |gpu: &GpuLayout, cpu: &GridLayout, when: &str| {
        let diff = max_abs_diff(&gpu.read_positions(d, q), cpu.positions());
        assert!(diff < 1e-2, "{when}: they differ by {diff}");
        assert_eq!(gpu.alpha(), cpu.alpha(), "{when}");
        assert_eq!(gpu.is_settled(), cpu.is_settled(), "{when}");
    };
    gpu.set_pinned(q, &[3, 50]).unwrap();
    cpu.set_pinned(&[3, 50]).unwrap();
    for _ in 0..3 {
        gpu.step(d, q);
        cpu.step(&graph);
    }
    check(&gpu, &cpu, "pinned");
    assert_eq!(cpu.positions()[3], graph.positions()[3]);
    // Cold, so that only the hold keeps it warm; the target is outside the space.
    gpu.set_energy(0.0001);
    cpu.set_energy(0.0001);
    gpu.hold(7, [5000.0, 40.0], 0.3).unwrap();
    cpu.hold(7, [5000.0, 40.0], 0.3).unwrap();
    gpu.step_held_only(d, q);
    cpu.step_held_only();
    check(&gpu, &cpu, "held only");
    assert_eq!(cpu.positions()[7], [config.space_half, 40.0]);
    gpu.hold(7, [10.0, 40.0], 0.3).unwrap();
    cpu.hold(7, [10.0, 40.0], 0.3).unwrap();
    for _ in 0..3 {
        gpu.step(d, q);
        cpu.step(&graph);
    }
    check(&gpu, &cpu, "held");
    assert_eq!(cpu.alpha(), 0.3);
    gpu.release();
    cpu.release();
    gpu.step(d, q);
    cpu.step(&graph);
    check(&gpu, &cpu, "let go");
    assert_ne!(cpu.positions()[7], [10.0, 40.0]);
}

#[test]
fn clusters_match_the_cpu_layout() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let graph = snapped_graph(200);
    let config = GridLayoutConfig::default();
    let ids: Vec<u32> = (0..200)
        .map(|i| if i % 4 == 3 { NO_CLUSTER } else { i % 4 })
        .collect();
    let places = [[f32::NAN; 2], [120.0, -40.0], [f32::NAN; 2]];
    let mut gpu = GpuLayout::new(d, &graph, config).unwrap();
    let mut cpu = GridLayout::new(&graph, config).unwrap();
    let mut without = GridLayout::new(&graph, config).unwrap();
    gpu.set_clusters(d, &ids, 3, &places, 0.3).unwrap();
    cpu.set_clusters(&ids, 3, &places, 0.3).unwrap();
    for _ in 0..3 {
        gpu.step(d, q);
        cpu.step(&graph);
        without.step(&graph);
    }
    let diff = max_abs_diff(&gpu.read_positions(d, q), cpu.positions());
    assert!(diff < 2e-2, "they differ by {diff}");
    assert!(max_abs_diff(without.positions(), cpu.positions()) > 10.0);
}

/// Nodes whose contacts have only one possible order, so that both layouts
/// must agree: the nodes of a cell are in no fixed order on the GPU.
#[test]
fn collision_matches_the_cpu_layout() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let mut rng = Rng::new(3);
    let mut jitter = || ((rng.next_f32() - 0.5) * 4.0).round() / 4.0;
    // A crowd with at most one node per cell, each touching four others...
    let mut at: Vec<[f32; 2]> = (0..64)
        .map(|i| [(i % 8) as f32, (i / 8) as f32].map(|v| v * 16.0 - 50.0 + jitter()))
        .collect();
    let mut radii = vec![10.0; 64];
    // ... and pairs of any size far from everything, also on top of each other.
    for (i, [a, b]) in [[2.0, 9.0], [5.0, 5.0], [0.0, 3.0], [1.0, 0.5], [7.0, 7.0]]
        .into_iter()
        .enumerate()
    {
        let x = 300.0 + 150.0 * i as f32;
        let apart = if i == 4 { 0.0 } else { 0.5 };
        at.extend([[x, -700.0], [x + apart, -700.0]]);
        radii.extend([a, b]);
    }
    let graph = Graph::new(GraphData {
        node_count: at.len(),
        positions: Some(at.clone()),
        ..Default::default()
    })
    .unwrap();
    for friction in [0.0, 0.2, 0.6] {
        let config = GridLayoutConfig {
            base: LayoutConfig {
                gravity: 0.0,
                center: 0.0,
                repulsion: 0.0,
                friction,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut gpu = GpuLayout::new(d, &graph, config).unwrap();
        let mut cpu = GridLayout::new(&graph, config).unwrap();
        gpu.set_collision(d, &radii, 0.7).unwrap();
        cpu.set_collision(&radii, 0.7).unwrap();
        gpu.set_pinned(q, &[20]).unwrap();
        cpu.set_pinned(&[20]).unwrap();
        gpu.hold(44, at[44], 0.3).unwrap();
        cpu.hold(44, at[44], 0.3).unwrap();
        for step in 1..=3 {
            gpu.step(d, q);
            cpu.step(&graph);
            let diff = max_abs_diff(&gpu.read_positions(d, q), cpu.positions());
            assert!(
                diff < 1e-3,
                "friction {friction}, step {step}: they differ by {diff}"
            );
        }
        let moved = cpu.positions().iter().zip(&at).filter(|(p, q)| p != q);
        // All but the pinned, the held and the one whose partner has no size.
        assert_eq!(moved.count(), at.len() - 3);
    }
}

/// In a crowd the order of the contacts differs, and with it what is left of the
/// overlaps: 0.5 to 0.9 % on either, in 16 runs that differed only in that order.
#[test]
fn a_crowd_with_a_huge_node_parts_as_well_as_on_the_gpu() {
    let Some(ctx) = context() else { return };
    let (d, q) = (&ctx.device, &ctx.queue);
    let graph = snapped_graph(600);
    let mut radii: Vec<f32> = (0..600).map(|i| 3.0 + (i % 5) as f32 * 1.5).collect();
    radii[0] = 90.0;
    let config = GridLayoutConfig::default();
    let mut gpu = GpuLayout::new(d, &graph, config).unwrap();
    let mut cpu = GridLayout::new(&graph, config).unwrap();
    gpu.set_collision(d, &radii, 0.5).unwrap();
    cpu.set_collision(&radii, 0.5).unwrap();
    let overlap = |p: &[[f32; 2]]| {
        let mut sum = 0.0;
        for i in 0..p.len() {
            for j in 0..i {
                let gap = (p[i][0] - p[j][0]).hypot(p[i][1] - p[j][1]);
                sum += (radii[i] + radii[j] - gap).max(0.0);
            }
        }
        sum
    };
    let before = overlap(graph.positions());
    for _ in 0..300 {
        gpu.step(d, q);
        cpu.step(&graph);
    }
    let (on_gpu, on_cpu) = (overlap(&gpu.read_positions(d, q)), overlap(cpu.positions()));
    for (layout, left) in [("GPU", on_gpu), ("CPU", on_cpu)] {
        assert!(left < before * 0.02, "{layout}: {before} -> {left}");
    }
}
