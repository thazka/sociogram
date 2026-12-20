mod common;

use common::{context, finish_capture, frozen, FORMAT, H, W};
use sociogram_core::update::REMOVED;
use sociogram_core::{Graph, GraphData, GridLayoutConfig, SelectOp};
use sociogram_gpu::{GpuContext, GpuLayout};
use sociogram_web::{Change, Scene, SceneOptions, SimulationState};

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

/// Four nodes in a row and the path between them.
fn path() -> GraphData {
    GraphData {
        node_count: 4,
        edges: vec![[0, 1], [1, 2], [2, 3]],
        positions: Some(vec![[-60.0, 0.0], [-20.0, 0.0], [20.0, 0.0], [60.0, 0.0]]),
        sizes: Some(vec![6.0; 4]),
        ..Default::default()
    }
}

fn scene(ctx: &GpuContext) -> Scene {
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], frozen());
    s.set_data(&ctx.device, path()).unwrap();
    s.fit_view(0.0, 0.1).unwrap();
    s
}

fn update(ctx: &GpuContext, s: &mut Scene, change: Change) -> sociogram_web::Updated {
    s.update_data(&ctx.device, &ctx.queue, change).unwrap()
}

/// The positions the GPU holds now.
fn positions(ctx: &GpuContext, s: &mut Scene) -> Vec<[f32; 2]> {
    ctx.device
        .poll(wgpu::PollType::wait_indefinitely())
        .unwrap();
    s.poll_snapshot();
    assert!(s.request_snapshot(&ctx.device, &ctx.queue));
    ctx.device
        .poll(wgpu::PollType::wait_indefinitely())
        .unwrap();
    assert!(s.poll_snapshot());
    s.snapshot().to_vec()
}

fn pixel(ctx: &GpuContext, s: &mut Scene, world: [f32; 2]) -> [u8; 3] {
    s.request_capture(&ctx.device, &ctx.queue).unwrap();
    let rgba = finish_capture(ctx, s).rgba;
    let p = s.camera().world_to_screen(world);
    let i = (p[1] as usize * W as usize + p[0] as usize) * 4;
    [rgba[i], rgba[i + 1], rgba[i + 2]]
}

#[test]
fn kept_nodes_stay_where_they_are_and_new_ones_appear() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let camera = *s.camera();
    let done = update(
        &ctx,
        &mut s,
        Change {
            add_nodes: 1,
            positions: &[[0.0, 30.0]],
            colors: &[RED],
            sizes: &[8.0],
            add_edges: &[[3, 4]],
            remove_nodes: &[1],
            ..Default::default()
        },
    );
    assert_eq!(done.node_map, [0, REMOVED, 1, 2]);
    assert_eq!(done.edge_map, [REMOVED, REMOVED, 0]);
    assert_eq!((s.node_count(), s.edge_count()), (4, 2));
    assert_eq!(
        positions(&ctx, &mut s),
        [[-60.0, 0.0], [20.0, 0.0], [60.0, 0.0], [0.0, 30.0]]
    );
    assert_eq!(*s.camera(), camera, "the camera does not move");
    assert_eq!(pixel(&ctx, &mut s, [0.0, 30.0]), [255, 0, 0]);
    let background = pixel(&ctx, &mut s, [0.0, -30.0]);
    assert_eq!(pixel(&ctx, &mut s, [-20.0, 0.0]), background, "removed");
}

#[test]
fn added_nodes_without_positions_start_next_to_their_neighbours() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    update(
        &ctx,
        &mut s,
        Change {
            add_nodes: 1,
            add_edges: &[[3, 4]],
            ..Default::default()
        },
    );
    let p = positions(&ctx, &mut s);
    let spread = s.layout_settings().link_distance * 0.5;
    let d = (p[4][0] - 60.0).hypot(p[4][1]);
    assert!(d > 0.0 && d <= spread + 0.01, "{:?}", p[4]);
}

#[test]
fn look_selection_pins_highlight_and_focus_follow_their_items() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    s.style_node_colors(
        &ctx.device,
        1,
        &[],
        &[BLUE, BLUE, RED, BLUE].concat(),
        &[],
        &[],
        &[],
    )
    .unwrap();
    s.set_pinned(&ctx.queue, &[0, 2]).unwrap();
    s.select_nodes(&ctx.device, &ctx.queue, &[2, 3], SelectOp::Replace)
        .unwrap();
    s.set_link_highlight(&ctx.device, &ctx.queue, Some(&[2]))
        .unwrap();
    s.set_focused_link(&ctx.device, Some(2)).unwrap();
    s.set_label_weights(&[1.0, 2.0, 3.0, 4.0]).unwrap();

    update(
        &ctx,
        &mut s,
        Change {
            remove_nodes: &[0],
            ..Default::default()
        },
    );
    assert_eq!(pixel(&ctx, &mut s, [20.0, 0.0]), [255, 0, 0], "its colour");
    assert_eq!(s.pinned(), [1]);
    assert_eq!(s.selection().selected_nodes(), [1, 2]);
    assert_eq!(s.selection().link_count_selected(), 1);
    assert_eq!(s.focused_link(), Some(1));
    // The highlighted and selected link is bright, the other one greyed.
    let bright = pixel(&ctx, &mut s, [40.0, 0.0]);
    let grey = pixel(&ctx, &mut s, [0.0, 0.0]);
    assert!(bright[2] > grey[2] + 30, "{bright:?} {grey:?}");
}

#[test]
fn a_change_that_is_refused_changes_nothing() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    let before = pixel(&ctx, &mut s, [-20.0, 0.0]);
    let base = Change::default();
    let bad = [
        Change {
            remove_nodes: &[4],
            ..base.clone()
        },
        Change {
            remove_edges: &[3],
            ..base.clone()
        },
        Change {
            add_edges: &[[0, 4]],
            ..base.clone()
        },
        Change {
            add_edges: &[[0, 1]],
            remove_nodes: &[1],
            ..base.clone()
        },
        Change {
            add_nodes: 2,
            sizes: &[1.0],
            ..base.clone()
        },
        Change {
            add_nodes: 1,
            positions: &[[f32::NAN, 0.0]],
            ..base.clone()
        },
        Change {
            add_nodes: usize::MAX / 2,
            ..base
        },
    ];
    for change in bad {
        assert!(s
            .update_data(&ctx.device, &ctx.queue, change.clone())
            .is_err());
    }
    assert_eq!((s.node_count(), s.edge_count()), (4, 3));
    assert_eq!(pixel(&ctx, &mut s, [-20.0, 0.0]), before);
}

#[test]
fn a_graph_can_be_emptied_and_filled_again() {
    let Some(ctx) = context() else { return };
    let mut s = scene(&ctx);
    update(
        &ctx,
        &mut s,
        Change {
            remove_nodes: &[0, 1, 2, 3],
            ..Default::default()
        },
    );
    assert_eq!((s.node_count(), s.edge_count()), (0, 0));
    let done = update(
        &ctx,
        &mut s,
        Change {
            add_nodes: 2,
            add_edges: &[[0, 1]],
            ..Default::default()
        },
    );
    assert!(done.node_map.is_empty());
    assert_eq!((s.node_count(), s.edge_count()), (2, 1));
}

#[test]
fn a_settled_layout_is_warmed_and_a_stopped_one_stays_stopped() {
    let Some(ctx) = context() else { return };
    let add = || Change {
        add_nodes: 1,
        add_edges: &[[0, 4]],
        ..Default::default()
    };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], SceneOptions::default());
    s.set_data(&ctx.device, path()).unwrap();
    s.start(0.0).unwrap();
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    update(&ctx, &mut s, add());
    assert_eq!(s.simulation_state(), SimulationState::Running);
    assert!((s.energy() - 0.3).abs() < 1e-6);

    s.set_data(&ctx.device, path()).unwrap();
    s.stop();
    update(&ctx, &mut s, add());
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    assert_eq!(s.energy(), 0.0);
}

#[test]
fn a_new_layout_takes_over_positions_and_velocities() {
    let Some(ctx) = context() else { return };
    let graph = Graph::new(path()).unwrap();
    let new = |g: &Graph| GpuLayout::new(&ctx.device, g, GridLayoutConfig::default()).unwrap();
    let mut old = new(&graph);
    for _ in 0..5 {
        old.step(&ctx.device, &ctx.queue);
    }
    let mut next = new(&graph);
    next.carry_over(&ctx.device, &ctx.queue, &old, &[(0, 0, 4)]);
    next.set_energy(old.alpha());
    let read = |l: &GpuLayout| l.read_positions(&ctx.device, &ctx.queue);
    assert_eq!(read(&next), read(&old));
    // Same velocities too: the next steps agree.
    for _ in 0..3 {
        old.step(&ctx.device, &ctx.queue);
        next.step(&ctx.device, &ctx.queue);
    }
    assert_eq!(read(&next), read(&old));
}

#[test]
fn a_moving_layout_goes_on_from_where_the_gpu_has_it() {
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, FORMAT, [W, H], SceneOptions::default());
    s.set_data(&ctx.device, path()).unwrap();
    let target = ctx.device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size: wgpu::Extent3d {
            width: W as u32,
            height: H as u32,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    });
    let view = target.create_view(&Default::default());
    for _ in 0..30 {
        s.frame(&ctx.device, &ctx.queue, &view);
        ctx.device
            .poll(wgpu::PollType::wait_indefinitely())
            .unwrap();
    }
    // The CPU copy is still the initial one; the GPU has moved on.
    let stale = s.snapshot().to_vec();
    update(
        &ctx,
        &mut s,
        Change {
            add_nodes: 1,
            ..Default::default()
        },
    );
    let after = positions(&ctx, &mut s);
    let moved = |i: usize| (after[i][0] - stale[i][0]).hypot(after[i][1] - stale[i][1]);
    assert!((0..4).any(|i| moved(i) > 1.0), "{after:?}");
}
