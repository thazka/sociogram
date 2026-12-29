//! A scene without a GPU behaves like one with: the layout runs, nodes can be
//! held and pinned, and only graphs up to the limit are taken.

mod common;

use common::canvas::{of_kind, LINE, POLYGON};
use common::{frozen, two_nodes, H, W};
use sociogram_core::links::LinkLook;
use sociogram_core::GraphData;
use sociogram_web::{
    Change, CollisionSettings, GraphSize, LinkFade, Picture, Scene, SceneError, SceneOptions,
    SimulationState,
};

fn ring(n: u32) -> GraphData {
    GraphData {
        node_count: n as usize,
        edges: (0..n).map(|i| [i, (i + 1) % n]).collect(),
        ..Default::default()
    }
}

fn running(n: u32) -> Scene {
    let mut s = Scene::new_on_cpu([W, H], SceneOptions::default());
    s.set_data(ring(n)).unwrap();
    s
}

/// One frame as a host makes it; returns the positions after it.
fn frame(s: &mut Scene) -> Vec<[f32; 2]> {
    s.advance();
    s.request_snapshot();
    assert!(
        s.poll_snapshot(),
        "without a GPU there is nothing to wait for"
    );
    s.snapshot().to_vec()
}

#[test]
fn the_layout_runs_until_it_settles() {
    let mut s = running(30);
    let start = frame(&mut s);
    assert_ne!(frame(&mut s), start);
    let mut frames = 0;
    while s.is_animating() {
        assert!(!s.awaits_gpu(false) && !s.awaits_gpu(true));
        frame(&mut s);
        frames += 1;
        assert!(frames < 5000, "never settles");
    }
    assert!(s.is_settled());
    assert_eq!(s.simulation_state(), SimulationState::Stopped);
    let rest = frame(&mut s);
    assert_eq!(frame(&mut s), rest);
    assert!(rest.iter().flatten().all(|v| v.is_finite()));
    s.request_idle();
    assert!(s.poll_idle());
}

#[test]
fn pausing_holds_the_picture_and_a_step_is_one_step() {
    let mut s = running(30);
    frame(&mut s);
    s.take_ticks();
    s.pause();
    let held = frame(&mut s);
    assert_eq!(frame(&mut s), held);
    assert_eq!(s.take_ticks(), 0);
    s.step_once();
    assert_ne!(frame(&mut s), held);
    assert_eq!(s.take_ticks(), 1);
    s.start(1.0).unwrap();
    frame(&mut s);
    assert_eq!(s.take_ticks(), 1);
}

#[test]
fn pinned_nodes_stay_while_the_others_move() {
    let mut s = running(30);
    let start = frame(&mut s);
    s.set_pinned(&[3, 7]).unwrap();
    for _ in 0..20 {
        frame(&mut s);
    }
    let end = s.snapshot().to_vec();
    assert_eq!((end[3], end[7]), (start[3], start[7]));
    assert_ne!(end[4], start[4]);
    assert!(s.set_pinned(&[30]).is_err());
}

#[test]
fn a_dragged_node_follows_the_pointer_also_while_the_layout_rests() {
    let mut s = Scene::new_on_cpu([W, H], frozen());
    s.set_data(two_nodes()).unwrap();
    s.stop();
    let from = s.node_screen_position(0).unwrap();
    assert_eq!(s.begin_drag(from[0], from[1]), Some(0));
    s.drag_to(from[0] + 25.0, from[1] - 10.0);
    frame(&mut s);
    let to = s.node_screen_position(0).unwrap();
    assert!((to[0] - from[0] - 25.0).abs() < 0.01 && (to[1] - from[1] + 10.0).abs() < 0.01);
    s.end_drag();
    let other = s.node_screen_position(1).unwrap();
    assert_eq!(s.pick(to[0], to[1]), Some(0));
    assert_eq!(s.pick(other[0], other[1]), Some(1));
}

fn too_large(e: SceneError) -> (GraphSize, GraphSize) {
    match e {
        SceneError::TooLarge { size, limit } => (size, limit),
        other => panic!("another error: {other}"),
    }
}

#[test]
fn a_graph_over_the_limit_is_refused_and_the_old_one_stays() {
    let limit = GraphSize { nodes: 4, links: 4 };
    let mut s = Scene::new_on_cpu([W, H], SceneOptions::default());
    s.set_size_limit(Some(limit));
    s.set_data(ring(4)).unwrap(); // exactly the limit
    let before = frame(&mut s);

    let e = s.set_data(ring(5)).unwrap_err();
    let text = e.to_string();
    assert!(
        text.contains("5 nodes") && text.contains("4 links"),
        "{text}"
    );
    let nodes = GraphSize { nodes: 5, links: 5 };
    assert_eq!(too_large(e), (nodes, limit));
    let mut many_links = ring(4);
    many_links.edges.push([0, 2]);
    let links = GraphSize { nodes: 4, links: 5 };
    assert_eq!(
        too_large(s.set_data(many_links).unwrap_err()),
        (links, limit)
    );

    // By adding, too; but not when as much goes away.
    let more_nodes = Change {
        add_nodes: 1,
        ..Default::default()
    };
    let e = s.update_data(more_nodes.clone()).unwrap_err();
    assert_eq!(too_large(e), (GraphSize { nodes: 5, links: 4 }, limit));
    let more_links = Change {
        add_edges: &[[0, 2]],
        ..Default::default()
    };
    assert_eq!(
        too_large(s.update_data(more_links).unwrap_err()),
        (links, limit)
    );
    assert_eq!((s.node_count(), s.edge_count()), (4, 4));
    assert_eq!(s.snapshot(), before);
    let swap = Change {
        remove_nodes: &[0],
        ..more_nodes
    };
    s.update_data(swap).unwrap();

    s.set_size_limit(None);
    s.set_data(ring(500)).unwrap();
    assert_eq!(s.node_count(), 500);
}

/// The longest link in a picture, in pixels.
fn longest_in(p: &Picture) -> f32 {
    let length = |l: &Vec<f32>| (l[2] - l[0]).hypot(l[3] - l[1]);
    let links = of_kind(p, LINE);
    let all = links.iter().flat_map(|g| &g.items);
    all.map(length).fold(0.0, f32::max)
}

fn longest(s: &mut Scene) -> f32 {
    longest_in(&s.picture_on_screen().unwrap())
}

#[test]
fn long_links_are_left_out_only_while_a_slow_picture_moves() {
    let wide = || {
        let mut s = Scene::new_on_cpu([W, H], frozen());
        s.set_data(two_nodes()).unwrap();
        s.stop();
        s
    };
    let mut s = wide();
    let mut now = 1000.0;
    let mut zoom = |s: &mut Scene, ms: f32, frames: u32| {
        for i in 0..frames {
            now += f64::from(ms);
            s.set_time(now);
            s.zoom_at(if i % 2 == 0 { 1.01 } else { 1.0 / 1.01 }, W / 2.0, H / 2.0);
            s.advance();
            s.report_frame_time(ms);
        }
        now
    };
    zoom(&mut s, 10.0, 60);
    assert!(longest(&mut s) > 50.0, "a fast one shows everything");
    let now = zoom(&mut s, 60.0, 60);
    assert_eq!(longest(&mut s), 0.0);
    assert!(!s.lacks_detail(), "not before it rests");
    assert!(
        longest_in(&s.picture(1.0).unwrap()) > 50.0,
        "a screenshot shows everything"
    );
    s.set_time(now + 1000.0);
    assert!(s.lacks_detail());
    s.advance();
    assert!(longest(&mut s) > 50.0);
    assert!(!s.lacks_detail());

    // The host's own choice is left alone.
    let mut off = wide();
    off.set_link_fade(LinkFade::Off);
    zoom(&mut off, 60.0, 60);
    assert!(longest(&mut off) > 50.0);
}

/// A ring whose links have every look, with the layout running.
fn styled() -> Scene {
    let mut s = Scene::new_on_cpu([W, H], SceneOptions::default());
    let colors = (0..30).map(|i| [(i % 2) as f32, 0.5, 1.0, 1.0]);
    s.set_data(GraphData {
        colors: Some(colors.collect()),
        ..ring(30)
    })
    .unwrap();
    s.set_link_look(LinkLook {
        curved: true,
        gradient: true,
        ..Default::default()
    })
    .unwrap();
    s.set_link_patterns(&[1; 30]).unwrap();
    s.set_link_arrows(&[1; 30]).unwrap();
    s
}

/// What is left of the look: arrows, dashes or gradients, and how many links.
fn detail(p: &Picture) -> (bool, bool, usize) {
    let lines: usize = of_kind(p, LINE).iter().map(|g| g.items.len()).sum();
    (!of_kind(p, POLYGON).is_empty(), lines > 30, lines)
}

#[test]
fn a_slow_moving_picture_gets_simpler_step_by_step_and_detail_waits_for_a_rest() {
    let mut s = styled();
    let run = |s: &mut Scene, ms: f32, frames: u32| {
        for _ in 0..frames {
            s.reheat();
            s.advance();
            s.report_frame_time(ms);
        }
        s.advance();
        detail(&s.picture_on_screen().unwrap())
    };
    assert!(matches!(run(&mut s, 16.0, 30), (true, true, _)));
    // Arrows and dashes go first; the gradient still takes several pieces.
    assert!(matches!(run(&mut s, 25.0, 4), (false, true, _)));
    assert_eq!(run(&mut s, 25.0, 4), (false, false, 30));
    assert_eq!(s.link_lod_scale(), 1.0, "every link is still there");
    run(&mut s, 25.0, 4);
    assert!(s.link_lod_scale() < 1.0, "the longest links go last");
    let least = run(&mut s, 60.0, 100);
    assert!(least.2 < 30, "{least:?}");
    // Quick frames in the same movement bring nothing back, so nothing flickers.
    let scale = s.link_lod_scale();
    assert!(matches!(run(&mut s, 5.0, 300), (false, false, _)));
    assert_eq!(s.link_lod_scale(), scale);
    // A screenshot has everything all the same, and changes nothing.
    assert!(matches!(detail(&s.picture(1.0).unwrap()), (true, true, _)));
    assert!(matches!(run(&mut s, 5.0, 1), (false, false, _)));
    assert!(!s.lacks_detail());
    s.stop();
    assert!(s.lacks_detail());
    s.advance();
    let rest = detail(&s.picture_on_screen().unwrap());
    assert!(matches!(rest, (true, true, _)), "{rest:?}");
    assert!(!s.lacks_detail());

    // Also when only the arrows and dashes are missing.
    let mut s = styled();
    assert!(matches!(run(&mut s, 25.0, 5), (false, true, _)));
    s.stop();
    assert!(s.lacks_detail());
}

#[test]
fn a_link_fade_of_the_host_keeps_the_whole_look() {
    for fade in [
        LinkFade::Off,
        LinkFade::Px {
            start: 500.0,
            end: 900.0,
        },
    ] {
        let mut s = styled();
        s.set_link_fade(fade);
        for _ in 0..60 {
            s.advance();
            s.report_frame_time(60.0);
            s.reheat();
        }
        s.advance();
        let left = detail(&s.picture_on_screen().unwrap());
        assert!(matches!(left, (true, true, _)), "{left:?}");
    }
}

/// Six nodes on a line, and what happens to them in 100 frames.
fn row_after(prepare: impl Fn(&mut Scene)) -> Vec<[f32; 2]> {
    let mut s = Scene::new_on_cpu([W, H], frozen());
    s.set_data(GraphData {
        node_count: 6,
        edges: vec![[0, 1]], // without links the layout does not run
        positions: Some((0..6).map(|i| [i as f32 * 8.0 - 20.0, 0.0]).collect()),
        sizes: Some(vec![10.0; 6]),
        ..Default::default()
    })
    .unwrap();
    prepare(&mut s);
    (0..100).for_each(|_| s.advance());
    frame(&mut s)
}

fn closest(p: &[[f32; 2]]) -> f32 {
    let far = |i: usize, j: usize| (p[i][0] - p[j][0]).hypot(p[i][1] - p[j][1]);
    (0..p.len())
        .flat_map(|i| (0..i).map(move |j| (i, j)))
        .map(|(i, j)| far(i, j))
        .fold(f32::MAX, f32::min)
}

#[test]
fn collision_and_clusters_work_as_with_a_gpu() {
    let still = row_after(|_| ());
    assert!((closest(&still) - 8.0).abs() < 0.1, "{still:?}");
    let keep_apart = |s: &mut Scene| {
        let on = CollisionSettings {
            strength: 1.0,
            ..Default::default()
        };
        s.set_collision_settings(on).unwrap();
    };
    let apart = row_after(keep_apart);
    assert!(closest(&apart) > 19.0, "{apart:?}");
    // On and off again.
    let off = row_after(|s| {
        keep_apart(s);
        s.set_collision_settings(CollisionSettings::default())
            .unwrap();
    });
    assert_eq!(off, still);
    // They follow the sizes of an update.
    let joined = row_after(|s| {
        keep_apart(s);
        s.update_data(Change {
            add_nodes: 1,
            positions: &[[0.0, 1.0]],
            sizes: &[30.0],
            ..Default::default()
        })
        .unwrap();
    });
    let near = |i: usize| (joined[i][0] - joined[6][0]).hypot(joined[i][1] - joined[6][1]);
    assert!((0..6).all(|i| near(i) > 38.0), "{joined:?}");
    let grouped = row_after(|s| {
        let places = [-50.0, 0.0, 0.0, 50.0, 0.0, 9.0];
        s.set_clusters(&[0, 1, 0, 1, 0, 1], 2, &places, 0.5)
            .unwrap();
    });
    for (i, p) in grouped.iter().enumerate() {
        let x = [-50.0, 50.0][i % 2];
        assert!((p[0] - x).abs() < 5.0, "{grouped:?}");
    }
}
