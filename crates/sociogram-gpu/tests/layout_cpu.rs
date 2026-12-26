//! The layout for browsers without WebGPU against the one on the GPU.

use sociogram_core::rng::Rng;
use sociogram_core::{Graph, GraphData, GridLayout, GridLayoutConfig};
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
