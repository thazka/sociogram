use super::*;
use crate::graph::GraphData;
use crate::rng::Rng;

fn cfg(spring: f32, gravity: f32, repulsion: f32) -> GridLayoutConfig {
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

#[test]
fn validates_config() {
    assert!(GridLayoutConfig::default().validate().is_ok());
    for bad in [0, 1, 2, 3, 6, 100, 512] {
        let c = GridLayoutConfig {
            grid_dim: bad,
            ..Default::default()
        };
        assert!(c.validate().is_err(), "grid_dim {bad} should be rejected");
    }
    for bad in [0.0, -1.0, f32::NAN, f32::INFINITY] {
        let c = GridLayoutConfig {
            space_half: bad,
            ..Default::default()
        };
        assert!(c.validate().is_err());
    }
}

#[test]
fn level_layout_is_consistent() {
    assert_eq!(level_count(4), 1);
    assert_eq!(level_count(128), 6);
    assert_eq!(total_cells(4), 16);
    assert_eq!(total_cells(8), 64 + 16);
}

#[test]
fn interactions_partition_all_other_nodes_exactly_once() {
    // For every node, the visited cells (the node's own cell is visited
    // once, at level 0, and still contains the node itself) must account
    // for every node exactly once: the sum of visited counts equals n.
    // Checked for several grid sizes and random positions.
    for grid_dim in [4u32, 8, 16, 64, 128] {
        let mut rng = Rng::new(5);
        let n = 300;
        let positions: Vec<[f32; 2]> = (0..n)
            .map(|_| {
                [
                    rng.next_f32() * 2000.0 - 1000.0,
                    rng.next_f32() * 2000.0 - 1000.0,
                ]
            })
            .collect();
        let graph = Graph::new(GraphData {
            node_count: n,
            positions: Some(positions.clone()),
            ..Default::default()
        })
        .unwrap();
        let config = GridLayoutConfig {
            grid_dim,
            ..Default::default()
        };
        let layout = GridLayout::new(&graph, config).unwrap();
        let cells = layout.accumulate(&positions);
        for p in &positions {
            let (c0, _) = locate0(*p, &config);
            let mut total = 0;
            visit_interactions(grid_dim, c0, |level, y, xs| {
                let row = level_start(grid_dim, level) + y * (grid_dim >> level) as usize;
                total += cells[row..][xs].iter().map(|c| c[0]).sum::<i32>();
            });
            assert_eq!(total, n as i32, "grid_dim {grid_dim}");
        }
    }
}

#[test]
fn spring_converges_to_link_distance() {
    let g = Graph::new(GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[0.0, 0.0], [1.0, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut l = GridLayout::new(&g, cfg(0.1, 0.0, 0.0)).unwrap();
    for _ in 0..500 {
        l.step(&g);
    }
    let p = l.positions();
    assert!((dist(p[0], p[1]) - 30.0).abs() < 0.01);
}

#[test]
fn nodes_in_the_same_cell_still_repel() {
    // Finest cell size is 16, so both nodes share a cell.
    let g = Graph::new(GraphData {
        node_count: 2,
        positions: Some(vec![[0.5, 0.0], [1.5, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut l = GridLayout::new(&g, cfg(0.0, 0.0, 1.0)).unwrap();
    for _ in 0..10 {
        l.step(&g);
    }
    let p = l.positions();
    assert!(dist(p[0], p[1]) > 1.0);
}

#[test]
fn far_apart_nodes_repel_through_coarse_levels() {
    let g = Graph::new(GraphData {
        node_count: 2,
        positions: Some(vec![[-900.0, 0.0], [900.0, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut l = GridLayout::new(&g, cfg(0.0, 0.0, 1.0e6)).unwrap();
    l.step(&g);
    let p = l.positions();
    assert!(p[0][0] < -900.0 && p[1][0] > 900.0, "{p:?}");
}

#[test]
fn positions_are_clamped_to_the_space() {
    let g = Graph::new(GraphData {
        node_count: 2,
        positions: Some(vec![[1023.0, 0.0], [1023.5, 0.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut l = GridLayout::new(&g, cfg(0.0, 0.0, 1.0e6)).unwrap();
    for _ in 0..20 {
        l.step(&g);
    }
    for p in l.positions() {
        assert!(p[0].abs() <= 1024.0 && p[1].abs() <= 1024.0);
        assert!(p[0].is_finite() && p[1].is_finite());
    }
}

#[test]
fn default_config_stays_finite_and_settles() {
    let n = 200u32;
    let edges: Vec<[u32; 2]> = (0..n).map(|i| [i, (i + 1) % n]).collect();
    let g = Graph::new(GraphData {
        node_count: n as usize,
        edges,
        ..Default::default()
    })
    .unwrap();
    let mut l = GridLayout::new(&g, GridLayoutConfig::default()).unwrap();
    for _ in 0..800 {
        l.step(&g);
    }
    assert!(l
        .positions()
        .iter()
        .all(|p| p[0].is_finite() && p[1].is_finite()));
    assert!(l.is_settled());
}

#[test]
fn layout_is_deterministic() {
    let n = 50u32;
    let edges: Vec<[u32; 2]> = (0..n).map(|i| [i, (i * 7 + 3) % n]).collect();
    let g = Graph::new(GraphData {
        node_count: n as usize,
        edges,
        ..Default::default()
    })
    .unwrap();
    let run = || {
        let mut l = GridLayout::new(&g, GridLayoutConfig::default()).unwrap();
        for _ in 0..100 {
            l.step(&g);
        }
        l.positions().to_vec()
    };
    assert_eq!(run(), run());
}

#[test]
fn oracle_center_force_gathers_nodes_at_the_centre_of_mass() {
    let g = Graph::new(GraphData {
        node_count: 2,
        positions: Some(vec![[100.0, 100.0], [200.0, 100.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut config = cfg(0.0, 0.0, 0.0);
    config.base.center = 0.1;
    let mut l = GridLayout::new(&g, config).unwrap();
    for _ in 0..200 {
        l.step(&g);
    }
    for p in l.positions() {
        assert!(
            (p[0] - 150.0).abs() < 0.5 && (p[1] - 100.0).abs() < 0.5,
            "{p:?}"
        );
    }
}

#[test]
fn oracle_center_force_does_not_drift_in_a_large_space() {
    let g = Graph::new(GraphData {
        node_count: 2,
        positions: Some(vec![[100.0, 100.0], [200.0, 100.0]]),
        ..Default::default()
    })
    .unwrap();
    let mut config = cfg(0.0, 0.0, 0.0);
    config.base.center = 0.1;
    config.space_half = 8192.0; // coarsest cell 4096: one fixed-point unit is 1.0
    let mut l = GridLayout::new(&g, config).unwrap();
    for _ in 0..200 {
        l.step(&g);
    }
    let early = l.positions().to_vec();
    for _ in 0..1800 {
        l.step(&g);
    }
    for (p, q) in l.positions().iter().zip(&early) {
        assert!(
            (p[0] - q[0]).abs() < 0.5 && (p[1] - q[1]).abs() < 0.5,
            "drifted from {q:?} to {p:?}"
        );
        assert!(
            (p[0] - 150.0).abs() < 1.5 && (p[1] - 100.0).abs() < 1.5,
            "{p:?}"
        );
    }
}

#[test]
fn grid_config_also_validates_the_forces() {
    let mut config = GridLayoutConfig::default();
    config.base.friction = 1.0;
    assert!(config.validate().is_err());
}

fn two_linked() -> Graph {
    Graph::new(GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[0.0, 0.0], [90.0, 0.0]]),
        ..Default::default()
    })
    .unwrap()
}

#[test]
fn bad_controls_are_errors_and_change_nothing() {
    let graph = two_linked();
    let mut l = GridLayout::new(&graph, GridLayoutConfig::default()).unwrap();
    l.set_pinned(&[1]).unwrap();
    assert!(l.set_pinned(&[0, 2]).is_err());
    assert!(l.hold(2, [0.0; 2], 0.3).is_err());
    assert!(l.hold(0, [f32::NAN, 0.0], 0.3).is_err());
    assert!(l.hold(0, [0.0; 2], 1.5).is_err());
    let bad = LayoutConfig {
        friction: 7.0,
        ..l.settings()
    };
    assert!(l.set_settings(bad).is_err());
    assert_eq!(l.settings(), LayoutConfig::default());
    assert!(!l.has_hold());
    l.step(&graph);
    assert_eq!(l.positions()[1], [90.0, 0.0], "still pinned");
    assert_ne!(l.positions()[0], [0.0, 0.0]);
    l.set_energy(f32::NAN);
    assert_eq!(l.alpha(), 0.0);
    l.set_energy(9.0);
    assert_eq!(l.alpha(), 1.0);
}

#[test]
fn a_hold_keeps_it_awake_and_a_held_step_moves_nothing_else() {
    let graph = two_linked();
    let mut l = GridLayout::new(&graph, GridLayoutConfig::default()).unwrap();
    l.set_energy(0.0);
    assert!(l.is_settled());
    l.hold(0, [5.0, 6.0], 0.0).unwrap();
    assert!(!l.is_settled());
    l.step_held_only();
    assert_eq!(l.positions(), [[5.0, 6.0], [90.0, 0.0]]);
    assert_eq!(l.alpha(), 0.0);
    l.release();
    assert!(l.is_settled());
}

#[test]
fn a_changed_graph_goes_on_moving() {
    let graph = two_linked();
    let config = GridLayoutConfig::default();
    let mut old = GridLayout::new(&graph, config).unwrap();
    old.step(&graph);
    // Node 0 is gone and node 1 became node 0.
    let mut new = GridLayout::new(&graph, config).unwrap();
    new.carry_over(&old, &[(1, 0, 1)]);
    assert_eq!(new.positions()[0], old.positions()[1]);
    assert_eq!(new.velocities[0], old.velocities[1]);
    assert_ne!(new.velocities[0], [0.0; 2]);
    assert_eq!(new.positions()[1], [90.0, 0.0]);
}
