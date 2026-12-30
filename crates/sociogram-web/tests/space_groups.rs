//! Clusters and collision in space, and which labels are to be seen there.

mod common;

use common::{context, draw, frozen, FORMAT, H, W};
use sociogram_core::{GraphData, SelectOp};
use sociogram_gpu::GpuContext;
use sociogram_web::{Change, CollisionSettings, Scene, SceneOptions, SpaceLook};

fn on(ctx: &GpuContext, options: SceneOptions) -> Scene {
    Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], options)
}

/// Only clusters move the nodes.
fn only_clusters() -> SceneOptions {
    let mut options = SceneOptions::default();
    let base = &mut options.layout.base;
    (base.gravity, base.center, base.repulsion, base.link_spring) = (0.0, 0.0, 0.0, 0.0);
    base.alpha_decay = 0.0;
    options
}

fn four() -> GraphData {
    GraphData {
        node_count: 4,
        positions: Some(vec![[-40.0, 0.0], [40.0, 0.0], [0.0, 40.0], [0.0, -40.0]]),
        depths: Some(vec![0.0, 5.0, 10.0, 15.0]),
        ..Default::default()
    }
}

fn run(s: &mut Scene, ctx: &GpuContext) -> Vec<[f32; 3]> {
    let wait = || {
        ctx.device
            .poll(wgpu::PollType::wait_indefinitely())
            .unwrap()
    };
    for _ in 0..60 {
        draw(ctx, s, W as u32, H as u32);
    }
    s.request_snapshot();
    wait();
    assert!(s.poll_snapshot());
    (0..s.node_count())
        .map(|i| s.node_position(i).unwrap())
        .collect()
}

fn assert_at(got: &[[f32; 3]], expected: &[[f32; 3]]) {
    for (i, (a, b)) in got.iter().zip(expected).enumerate() {
        let gap = (0..3).map(|k| (a[k] - b[k]).abs()).fold(0.0, f32::max);
        assert!(gap < 3.0, "node {i}: {got:?}");
    }
}

const PLACES: [f32; 6] = [-50.0, 0.0, 30.0, 50.0, 0.0, -30.0];
const LEFT: [f32; 3] = [-50.0, 0.0, 30.0];
const RIGHT: [f32; 3] = [50.0, 0.0, -30.0];

fn gap(p: &[[f32; 3]], a: usize, b: usize) -> f32 {
    (0..3)
        .map(|k| (p[a][k] - p[b][k]).powi(2))
        .sum::<f32>()
        .sqrt()
}

#[test]
fn collision_comes_along_into_space_and_back_and_with_every_change() {
    let Some(ctx) = context() else { return };
    let on_by = |strength| CollisionSettings {
        strength,
        ..Default::default()
    };
    // The third is behind the first two.
    let crowd = || GraphData {
        node_count: 3,
        positions: Some(vec![[-2.0, 0.0], [2.0, 0.0], [0.0, 1.0]]),
        depths: Some(vec![0.0, 0.0, 4.0]),
        sizes: Some(vec![10.0; 3]),
        ..Default::default()
    };
    let apart = |p: &[[f32; 3]], at_least: f32| {
        let gaps = [gap(p, 0, 1), gap(p, 0, 2), gap(p, 1, 2)];
        assert!(gaps.iter().all(|&g| g > at_least), "{gaps:?} {p:?}");
    };
    let mut s = on(&ctx, only_clusters());
    s.set_simulation_enabled(Some(true));
    s.set_dimensions(3, 0.0).unwrap();
    s.set_data(crowd()).unwrap();
    let still = run(&mut s, &ctx);
    assert!(gap(&still, 0, 1) < 5.0, "it is off at first: {still:?}");
    s.set_collision_settings(on_by(1.0)).unwrap();
    apart(&run(&mut s, &ctx), 18.0);
    // New data, a new node and new sizes.
    s.set_data(crowd()).unwrap();
    apart(&run(&mut s, &ctx), 18.0);
    s.update_data(Change {
        add_nodes: 1,
        positions: &[[0.0, 0.0]],
        sizes: &[30.0],
        ..Default::default()
    })
    .unwrap();
    let p = run(&mut s, &ctx);
    assert!((0..3).all(|i| gap(&p, i, 3) > 37.0), "{p:?}");
    // Off, and on in the plane before going into space.
    s.set_collision_settings(on_by(0.0)).unwrap();
    s.set_data(crowd()).unwrap();
    assert!(gap(&run(&mut s, &ctx), 0, 1) < 5.0);
    let mut s = on(&ctx, only_clusters());
    s.set_simulation_enabled(Some(true));
    s.set_collision_settings(on_by(1.0)).unwrap();
    s.set_data(crowd()).unwrap();
    s.set_dimensions(3, 0.0).unwrap();
    apart(&run(&mut s, &ctx), 18.0);
}

#[test]
fn clusters_gather_in_space_and_stay_with_a_changed_graph() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, only_clusters());
    s.set_dimensions(3, 0.0).unwrap();
    s.set_data(four()).unwrap();
    s.set_simulation_enabled(Some(true));
    s.set_clusters(&[0, 1, 0, 1], 2, &PLACES, 0.5).unwrap();
    assert_at(&run(&mut s, &ctx), &[LEFT, RIGHT, LEFT, RIGHT]);
    s.update_data(Change {
        add_nodes: 1,
        clusters: &[1],
        remove_nodes: &[0],
        ..Default::default()
    })
    .unwrap();
    assert_at(&run(&mut s, &ctx), &[RIGHT, LEFT, RIGHT, RIGHT]);
}

#[test]
fn clusters_come_along_into_space_and_back() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, only_clusters());
    s.set_data(four()).unwrap();
    s.set_simulation_enabled(Some(true));
    s.set_clusters(&[0, 1, 0, 1], 2, &PLACES, 0.5).unwrap();
    let flat = [LEFT, RIGHT].map(|p| [p[0], p[1], 0.0]);
    assert_at(&run(&mut s, &ctx), &[flat[0], flat[1], flat[0], flat[1]]);
    s.set_dimensions(3, 0.0).unwrap();
    assert_at(&run(&mut s, &ctx), &[LEFT, RIGHT, LEFT, RIGHT]);
    // Other places, given in space, count in the plane too.
    let swapped = [PLACES[3], 0.0, 0.0, PLACES[0], 0.0, 0.0];
    s.set_clusters(&[0, 1, 0, 1], 2, &swapped, 0.5).unwrap();
    s.set_dimensions(2, 0.0).unwrap();
    s.advance_camera(1.0);
    assert!(s.camera3().is_none());
    assert_at(&run(&mut s, &ctx), &[flat[1], flat[0], flat[1], flat[0]]);
}

#[test]
fn a_bad_depth_of_a_place_is_refused_in_the_plane_too() {
    let Some(ctx) = context() else { return };
    let mut s = on(&ctx, frozen());
    s.set_data(four()).unwrap();
    for z in [f32::INFINITY, f32::NAN] {
        assert!(s.set_clusters(&[0; 4], 1, &[0.0, 0.0, z], 0.5).is_err());
    }
    assert_eq!(s.cluster_count(), 0);
}

/// From the front: node 1 is right behind node 0, and 2 is beside them, as far
/// away as 1. The last is behind the camera.
fn in_a_row(ctx: &GpuContext, front_alpha: f32) -> Scene {
    let mut s = on(ctx, frozen());
    s.set_dimensions(3, 0.0).unwrap();
    s.set_data(GraphData {
        node_count: 4,
        positions: Some(vec![[0.0, 0.0], [0.0, 0.0], [40.0, 0.0], [0.0, 0.0]]),
        depths: Some(vec![30.0, -60.0, -60.0, 1e6]),
        sizes: Some(vec![6.0; 4]),
        colors: Some(vec![
            [1.0, 1.0, 1.0, front_alpha],
            [1.0; 4],
            [1.0; 4],
            [1.0; 4],
        ]),
        ..Default::default()
    })
    .unwrap();
    s.set_orbit(0.0, 0.0, 0.0).unwrap();
    s.set_zoom(1.0, 0.0).unwrap();
    s.zoom_to_node(0, 0.0, None).unwrap();
    s
}

fn hidden(s: &mut Scene) -> Vec<bool> {
    let seen = s.labels_in_space(&[0, 1, 2]);
    seen.iter().map(|l| l.hidden).collect()
}

#[test]
fn a_label_is_hidden_with_its_node_and_as_faint() {
    let Some(ctx) = context() else { return };
    let mut s = in_a_row(&ctx, 1.0);
    assert_eq!(hidden(&mut s), [false, true, false]);
    let seen = s.labels_in_space(&[0, 1, 2, 3, 99]);
    let picks = s.label_picks(&[0, 2], 0, 0, 0, true).unwrap();
    assert_eq!(seen[0].at, [picks[0].x, picks[0].y]);
    assert_eq!(seen[2].at, [picks[1].x, picks[1].y]);
    assert!(seen[0].strength > 0.95, "{seen:?}");
    assert!((0.2..0.9).contains(&seen[2].strength), "{seen:?}");
    assert!(seen[3].at[0].is_nan() && seen[4].at[0].is_nan());
    s.set_space_look(SpaceLook {
        depth_fade: 0.0,
        ..Default::default()
    })
    .unwrap();
    assert!(s.labels_in_space(&[1, 2]).iter().all(|l| l.strength == 1.0));
    // From the side nothing is in the way.
    s.set_orbit(0.5, 0.0, 0.0).unwrap();
    assert_eq!(hidden(&mut s), [false; 3]);
    s.set_dimensions(2, 0.0).unwrap();
    s.advance_camera(1.0);
    assert!(s.labels_in_space(&[0, 1]).is_empty());
}

#[test]
fn only_what_is_solid_hides_a_label() {
    let Some(ctx) = context() else { return };
    assert_eq!(hidden(&mut in_a_row(&ctx, 0.5)), [false; 3]);
    let mut s = in_a_row(&ctx, 1.0);
    // Selected nodes are to be seen, whatever is before them.
    s.select_nodes(&[0, 1], SelectOp::Replace).unwrap();
    let seen = s.labels_in_space(&[0, 1, 2]);
    assert!(!seen[1].hidden && seen[1].strength == 1.0 && seen[2].strength < 0.9);
    // Greyed nodes hide nothing, unless greying is off.
    s.set_data(GraphData {
        node_count: 3,
        positions: Some(vec![[0.0, 0.0], [0.0, 0.0], [40.0, 0.0]]),
        depths: Some(vec![30.0, -60.0, -60.0]),
        sizes: Some(vec![6.0; 3]),
        ..Default::default()
    })
    .unwrap();
    s.set_orbit(0.0, 0.0, 0.0).unwrap();
    s.zoom_to_node(0, 0.0, None).unwrap();
    s.select_nodes(&[2], SelectOp::Replace).unwrap();
    assert_eq!(hidden(&mut s), [false; 3]);
    s.set_dim_unselected(false);
    assert_eq!(hidden(&mut s), [false, true, false]);
}
