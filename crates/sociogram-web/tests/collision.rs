mod common;

use common::{context, frozen, target, FORMAT, H, W};
use sociogram_core::GraphData;
use sociogram_gpu::GpuContext;
use sociogram_web::{Change, CollisionSettings, Scene};

/// Two nodes that overlap if they are as big as `size`, and a link between them.
fn pair(size: f32) -> GraphData {
    GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[-4.0, 0.0], [4.0, 0.0]]),
        sizes: Some(vec![size; 2]),
        ..Default::default()
    }
}

fn scene(ctx: &GpuContext, size: f32) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, pair(size)).unwrap();
    s
}

fn settle(ctx: &GpuContext, s: &mut Scene) -> Vec<[f32; 2]> {
    let view = target(ctx);
    for _ in 0..80 {
        s.frame(&ctx.device, &ctx.queue, &view);
        ctx.device
            .poll(wgpu::PollType::wait_indefinitely())
            .unwrap();
    }
    assert!(s.request_snapshot(&ctx.device, &ctx.queue));
    ctx.device
        .poll(wgpu::PollType::wait_indefinitely())
        .unwrap();
    assert!(s.poll_snapshot());
    s.snapshot().to_vec()
}

fn gap(p: &[[f32; 2]]) -> f32 {
    (p[0][0] - p[1][0]).hypot(p[0][1] - p[1][1])
}

fn on(strength: f32) -> CollisionSettings {
    CollisionSettings {
        strength,
        ..Default::default()
    }
}

#[test]
fn nodes_keep_apart_by_their_sizes() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, 10.0);
    s.set_collision_settings(&ctx.device, on(1.0)).unwrap();
    let d = gap(&settle(&ctx, &mut s));
    assert!((19.0..24.0).contains(&d), "{d}");
}

#[test]
fn without_collision_nothing_moves() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, 10.0);
    assert_eq!(settle(&ctx, &mut s), [[-4.0, 0.0], [4.0, 0.0]]);
}

#[test]
fn a_fixed_radius_and_padding_replace_and_add_to_the_sizes() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, 10.0);
    let fixed = CollisionSettings {
        strength: 1.0,
        radius: 5.0,
        padding: 2.0,
    };
    s.set_collision_settings(&ctx.device, fixed).unwrap();
    let d = gap(&settle(&ctx, &mut s));
    assert!((13.0..17.0).contains(&d), "{d} (two radii of 7)");
}

#[test]
fn radii_follow_the_sizes_when_they_change() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, 1.0);
    s.set_collision_settings(&ctx.device, on(1.0)).unwrap();
    // Sizes of 1 do not overlap at a distance of 8.
    assert_eq!(settle(&ctx, &mut s), [[-4.0, 0.0], [4.0, 0.0]]);
    s.update_data(
        &ctx.device,
        &ctx.queue,
        Change {
            add_nodes: 1,
            positions: &[[0.0, 1.0]],
            sizes: &[10.0],
            ..Default::default()
        },
    )
    .unwrap();
    let p = settle(&ctx, &mut s);
    // The big new node sits between the two small ones and pushes them off.
    assert!(
        p[0][0] < -4.5 || p[1][0] > 4.5 || p[2][1].abs() > 1.5,
        "{p:?}"
    );
}

#[test]
fn settings_are_checked_kept_for_new_data_and_can_be_read() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, 10.0);
    for bad in [
        CollisionSettings {
            strength: 1.5,
            ..Default::default()
        },
        CollisionSettings {
            strength: f32::NAN,
            ..Default::default()
        },
        CollisionSettings {
            radius: -1.0,
            ..Default::default()
        },
        CollisionSettings {
            padding: f32::INFINITY,
            ..Default::default()
        },
    ] {
        assert!(s.set_collision_settings(&ctx.device, bad).is_err());
    }
    assert_eq!(s.collision_settings(), CollisionSettings::default());
    s.set_collision_settings(&ctx.device, on(0.5)).unwrap();
    s.set_data(&ctx.device, pair(10.0)).unwrap();
    assert_eq!(s.collision_settings().strength, 0.5);
    let d = gap(&settle(&ctx, &mut s));
    assert!(d > 18.0, "collision applies to the new data too: {d}");
}

#[test]
fn the_impulse_of_an_update_sets_how_hard_the_layout_is_warmed() {
    let Some(ctx) = context() else { return };
    let energy_after = |impulse: Option<f32>| {
        let mut s = scene(&ctx, 4.0);
        s.start(0.0).unwrap();
        s.update_data(
            &ctx.device,
            &ctx.queue,
            Change {
                add_nodes: 1,
                impulse,
                ..Default::default()
            },
        )
        .unwrap();
        s.energy()
    };
    assert!((energy_after(None) - 0.3).abs() < 1e-6);
    assert!((energy_after(Some(0.8)) - 0.8).abs() < 1e-6);
    assert_eq!(energy_after(Some(0.0)), 0.0);
}

#[test]
fn a_bad_impulse_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx, 4.0);
    for impulse in [-0.1, 1.5, f32::INFINITY] {
        let err = s.update_data(
            &ctx.device,
            &ctx.queue,
            Change {
                add_nodes: 1,
                impulse: Some(impulse),
                ..Default::default()
            },
        );
        assert!(err.is_err(), "{impulse}");
    }
    assert_eq!(s.node_count(), 2);
}
