mod common;

use common::{context, target, two_nodes, FORMAT, H, W};
use sociogram_core::{GraphData, GridLayoutConfig, LayoutConfig};
use sociogram_gpu::GpuContext;
use sociogram_web::{Scene, SceneError, SceneOptions, SimulationState};

/// Springs only: the two nodes start 60 apart and are pulled towards 30.
fn springy() -> SceneOptions {
    SceneOptions {
        layout: GridLayoutConfig {
            base: LayoutConfig {
                gravity: 0.0,
                repulsion: 0.0,
                ..Default::default()
            },
            ..Default::default()
        },
        auto_space: false,
        ..Default::default()
    }
}

fn scene_with(ctx: &GpuContext, data: GraphData) -> Scene {
    let mut scene = Scene::new(&ctx.device, FORMAT, [W, H], springy());
    scene.set_data(&ctx.device, data).unwrap();
    scene
}

/// Run frames, waiting for the GPU after each so the next one may step again.
fn run(ctx: &GpuContext, scene: &mut Scene, frames: usize) {
    let view = target(ctx);
    for _ in 0..frames {
        scene.frame(&ctx.device, &ctx.queue, &view);
        ctx.device
            .poll(wgpu::PollType::wait_indefinitely())
            .unwrap();
    }
}

fn positions(ctx: &GpuContext, scene: &mut Scene) -> Vec<[f32; 2]> {
    scene.request_snapshot(&ctx.device, &ctx.queue);
    ctx.device
        .poll(wgpu::PollType::wait_indefinitely())
        .unwrap();
    assert!(scene.poll_snapshot());
    scene.snapshot().to_vec()
}

#[test]
fn pause_freezes_positions_and_energy_and_resume_continues() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    assert_eq!(s.simulation_state(), SimulationState::Running);
    assert_eq!(s.progress(), 0.0);
    run(&ctx, &mut s, 3);
    s.pause();
    assert_eq!(s.simulation_state(), SimulationState::Paused);
    let (p, e) = (positions(&ctx, &mut s), s.energy());
    assert_eq!(s.take_ticks(), 3);
    run(&ctx, &mut s, 5);
    assert_eq!(positions(&ctx, &mut s), p);
    assert_eq!(s.energy(), e);
    assert_eq!(s.take_ticks(), 0);
    s.resume();
    run(&ctx, &mut s, 3);
    assert_ne!(positions(&ctx, &mut s), p);
    assert!(s.progress() > 0.0 && s.progress() < 1.0);
}

#[test]
fn stop_lasts_until_start_and_resume_does_not_restart() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    s.stop();
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    assert_eq!((s.energy(), s.progress()), (0.0, 1.0));
    s.resume();
    s.pause(); // pausing a stopped simulation does nothing
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    let p = positions(&ctx, &mut s);
    run(&ctx, &mut s, 4);
    assert_eq!(positions(&ctx, &mut s), p);
    s.start(0.5).unwrap();
    assert_eq!(
        (s.simulation_state(), s.energy()),
        (SimulationState::Running, 0.5)
    );
    run(&ctx, &mut s, 3);
    assert_ne!(positions(&ctx, &mut s), p);
}

#[test]
fn start_sets_the_energy_and_zero_is_over_at_once() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    s.start(0.0).unwrap();
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    for bad in [-0.1, 1.1, f32::NAN] {
        assert!(matches!(s.start(bad), Err(SceneError::Gpu(_))));
    }
    assert_eq!(s.energy(), 0.0, "rejected calls change nothing");
}

#[test]
fn step_moves_once_leaves_stopped_and_merges_repeated_requests() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    let p = positions(&ctx, &mut s);
    s.step_once();
    s.step_once();
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    run(&ctx, &mut s, 4);
    assert_eq!(s.take_ticks(), 1);
    let q = positions(&ctx, &mut s);
    assert_ne!(q, p);
    let decay = s.layout_settings().alpha_decay;
    assert!((s.energy() - (1.0 - decay)).abs() < 1e-6, "one decay step");
    s.resume();
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    s.step_once();
    run(&ctx, &mut s, 1);
    assert_ne!(
        positions(&ctx, &mut s),
        q,
        "the energy was kept, a further step still moves"
    );
}

#[test]
fn an_empty_graph_is_stopped_and_every_control_is_harmless() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, GraphData::default());
    s.pause();
    s.resume();
    s.start(1.0).unwrap();
    s.step_once();
    s.stop();
    s.reheat();
    run(&ctx, &mut s, 2);
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    assert_eq!((s.progress(), s.take_ticks()), (1.0, 0));
}

#[test]
fn cooling_down_ends_the_simulation_and_reheat_unpauses() {
    let Some(ctx) = context() else { return };
    let mut options = springy();
    options.layout.base.alpha_decay = 0.5;
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], options);
    s.set_data(&ctx.device, two_nodes()).unwrap();
    run(&ctx, &mut s, 20);
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    assert_eq!(s.progress(), 1.0);
    s.reheat();
    s.pause();
    s.reheat();
    assert_eq!(
        (s.simulation_state(), s.energy()),
        (SimulationState::Running, 1.0)
    );
}

#[test]
fn settings_warm_a_stopped_graph_but_not_a_paused_one_and_invalid_ones_are_rejected() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    s.stop();
    let mut wide = s.layout_settings();
    wide.link_distance = 120.0;
    s.set_layout_settings(wide).unwrap();
    assert_eq!(
        (s.simulation_state(), s.energy()),
        (SimulationState::Running, 0.3)
    );
    let p = positions(&ctx, &mut s);
    run(&ctx, &mut s, 5);
    assert_ne!(positions(&ctx, &mut s), p);

    s.pause();
    let e = s.energy();
    let mut other = wide;
    other.gravity = 0.5;
    s.set_layout_settings(other).unwrap();
    assert_eq!(
        (s.simulation_state(), s.energy()),
        (SimulationState::Paused, e)
    );

    let mut bad = other;
    bad.link_distance = 0.0;
    assert!(matches!(
        s.set_layout_settings(bad),
        Err(SceneError::Gpu(_))
    ));
    assert_eq!(s.layout_settings(), other);
    // Settings survive new data.
    s.set_data(&ctx.device, two_nodes()).unwrap();
    assert_eq!(s.layout_settings(), other);
}

#[test]
fn setting_the_same_values_again_does_not_warm_the_layout() {
    let Some(ctx) = context() else { return };
    // A host may pass the same values on every render; that must not keep the
    // layout awake forever.
    let mut s = scene_with(&ctx, two_nodes());
    s.stop();
    let same = s.layout_settings();
    s.set_layout_settings(same).unwrap();
    assert_eq!(
        (s.simulation_state(), s.energy()),
        (SimulationState::Stopped, 0.0)
    );
    // Also before any data, where the settings live in the options.
    let mut empty = Scene::new(&ctx.device, FORMAT, [W, H], springy());
    let same = empty.layout_settings();
    empty.set_layout_settings(same).unwrap();
    assert_eq!(empty.layout_settings(), same);
}

#[test]
fn a_drag_restarts_a_paused_simulation_only_when_the_drag_heat_is_above_zero() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    run(&ctx, &mut s, 1);
    s.set_drag_heat(0.0).unwrap();
    s.pause();
    let before = positions(&ctx, &mut s);
    let at = s.camera().world_to_screen(before[1]);
    assert_eq!(s.begin_drag(at[0], at[1]), Some(1));
    s.drag_to(at[0] + 30.0, at[1]);
    run(&ctx, &mut s, 3);
    assert_eq!(s.simulation_state(), SimulationState::Paused);
    let held = positions(&ctx, &mut s);
    assert_ne!(held[1], before[1], "the dragged node follows the pointer");
    assert_eq!(held[0], before[0], "the other node did not move");
    s.end_drag();

    s.set_drag_heat(0.3).unwrap();
    let at = s.camera().world_to_screen(held[1]);
    assert_eq!(s.begin_drag(at[0], at[1]), Some(1));
    assert_eq!(s.simulation_state(), SimulationState::Running);
}

#[test]
fn a_drag_without_heat_never_wakes_or_warms_the_layout() {
    let Some(ctx) = context() else { return };
    let mut options = springy();
    options.layout.base.alpha_decay = 0.5;
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], options);
    s.set_data(&ctx.device, two_nodes()).unwrap();
    run(&ctx, &mut s, 20); // cooled down, not stopped by a call
    s.take_ticks();
    s.set_drag_heat(0.0).unwrap();
    let before = positions(&ctx, &mut s);
    let at = s.camera().world_to_screen(before[1]);
    assert_eq!(s.begin_drag(at[0], at[1]), Some(1));
    s.drag_to(at[0] + 30.0, at[1]);
    run(&ctx, &mut s, 3);
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    assert_eq!(s.take_ticks(), 0);
    let moved = positions(&ctx, &mut s);
    assert_ne!(moved[1], before[1]);
    assert_eq!(moved[0], before[0]);
    s.end_drag();

    // Paused in the middle of a drag: moving the pointer adds no energy. The heat
    // is raised after pausing, so a hold that still applied it would show.
    s.set_data(&ctx.device, two_nodes()).unwrap();
    run(&ctx, &mut s, 1); // energy is now 0.5 (decay 0.5)
    s.set_drag_heat(0.3).unwrap();
    let now = positions(&ctx, &mut s);
    let at = s.camera().world_to_screen(now[1]);
    assert_eq!(s.begin_drag(at[0], at[1]), Some(1));
    s.pause();
    assert_eq!(s.simulation_state(), SimulationState::Paused);
    s.set_drag_heat(1.0).unwrap();
    let energy = s.energy();
    assert!(energy < 1.0);
    s.drag_to(at[0] + 5.0, at[1]);
    assert_eq!(s.energy(), energy, "a paused drag leaves the energy alone");
}

#[test]
fn a_switched_off_simulation_keeps_positions_and_a_drag_moves_one_node() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    s.set_simulation_enabled(Some(false));
    assert!(!s.simulation_available());
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    s.start(1.0).unwrap();
    s.step_once();
    s.reheat();
    let p = positions(&ctx, &mut s);
    run(&ctx, &mut s, 4);
    assert_eq!(positions(&ctx, &mut s), p);
    let at = s.camera().world_to_screen(p[1]);
    assert_eq!(s.begin_drag(at[0], at[1]), Some(1));
    s.drag_to(at[0] + 20.0, at[1]);
    run(&ctx, &mut s, 2);
    let q = positions(&ctx, &mut s);
    assert_ne!(q[1], p[1]);
    assert_eq!(q[0], p[0]);
    s.end_drag();
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    s.set_simulation_enabled(Some(true));
    assert_eq!(
        (s.simulation_state(), s.energy()),
        (SimulationState::Running, 1.0)
    );
}

#[test]
fn availability_is_automatic_until_the_host_chooses() {
    let Some(ctx) = context() else { return };
    let data = |links: bool, placed: bool| GraphData {
        node_count: 2,
        edges: if links { vec![[0, 1]] } else { vec![] },
        positions: placed.then(|| vec![[-30.0, 0.0], [30.0, 0.0]]),
        ..Default::default()
    };
    let mut s = scene_with(&ctx, two_nodes());
    for (links, placed, want) in [
        (true, true, true),
        (true, false, true),
        (false, false, true),
        (false, true, false),
    ] {
        s.set_data(&ctx.device, data(links, placed)).unwrap();
        assert_eq!(
            s.simulation_available(),
            want,
            "links {links}, placed {placed}"
        );
    }
    s.set_simulation_enabled(Some(true));
    s.set_data(&ctx.device, data(false, true)).unwrap();
    assert!(s.simulation_available(), "an explicit choice stays");
    s.set_simulation_enabled(None);
    assert!(
        !s.simulation_available(),
        "automatic again, from the current data"
    );
}

#[test]
fn new_data_clears_pause_and_stop() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    s.pause();
    s.set_data(&ctx.device, two_nodes()).unwrap();
    assert_eq!(s.simulation_state(), SimulationState::Running);
    s.stop();
    s.set_data(&ctx.device, two_nodes()).unwrap();
    assert_eq!(s.simulation_state(), SimulationState::Running);
}

#[test]
fn only_a_running_layout_or_a_held_node_keeps_the_picture_changing() {
    let Some(ctx) = context() else { return };
    let mut s = scene_with(&ctx, two_nodes());
    assert!(s.is_animating(), "a running layout changes the picture");
    s.pause();
    assert!(!s.is_animating(), "a paused simulation is a still picture");
    s.resume();
    assert!(s.is_animating());
    s.stop();
    assert!(!s.is_animating(), "a stopped simulation is a still picture");
    // Holding a node moves it even while the rest is frozen (no heat: the drag does not restart the layout).
    s.set_drag_heat(0.0).unwrap();
    let at = s.node_screen_position(0).unwrap();
    assert!(s.begin_drag(at[0], at[1]).is_some());
    assert!(s.is_animating(), "a held node is still being placed");
    s.end_drag();
    run(&ctx, &mut s, 2);
    assert!(!s.is_animating());
    // Cooled down: the layout ran out of energy by itself.
    s.start(0.0).unwrap();
    run(&ctx, &mut s, 2);
    assert!(!s.is_animating(), "a cooled layout is a still picture");
}
