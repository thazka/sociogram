//! What a scene without a GPU tells its host to draw.

mod common;

use common::{context, draw, frozen, two_nodes, FORMAT, H, W};
use sociogram_core::links::LinkLook;
use sociogram_core::{GraphData, SelectOp};
use sociogram_gpu::{DIM_LINK_ALPHA, DIM_NODE_ALPHA};
use sociogram_web::{LinkFade, Picture, Scene};

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

fn on_cpu(data: GraphData) -> Scene {
    let mut s = Scene::new_on_cpu([W, H], frozen());
    s.set_data(data).unwrap();
    s
}

fn picture(s: &mut Scene) -> Picture {
    s.advance();
    s.picture_on_screen().unwrap()
}

/// Nodes at -60, -20, 20 and 60 with a link between neighbours, one pixel per unit.
fn row() -> Scene {
    let mut s = on_cpu(GraphData {
        node_count: 4,
        edges: vec![[0, 1], [1, 2], [2, 3]],
        positions: Some([-60.0, -20.0, 20.0, 60.0].map(|x| [x, 0.0]).to_vec()),
        sizes: Some(vec![6.0; 4]),
        colors: Some(vec![RED, RED, BLUE, RED]),
    });
    s.set_zoom(1.0, 0.0).unwrap();
    s
}

/// The radius on a canvas that looks like `r` on the GPU, whose edge is softer.
fn soft(r: f32) -> f32 {
    ((r - 0.75) * (r - 0.75) + 0.1125).sqrt()
}

fn near(a: &[f32], b: &[f32]) {
    let same = a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-3);
    assert!(same, "{a:?} is not {b:?}");
}

#[test]
fn nodes_and_links_are_where_the_camera_shows_them() {
    let p = picture(&mut row());
    near(
        &p.links,
        &[
            40.0, 50.0, 80.0, 50.0, 80.0, 50.0, 120.0, 50.0, 120.0, 50.0, 160.0, 50.0,
        ],
    );
    let r = soft(6.0);
    near(
        &p.nodes,
        &[40.0, 50.0, r, 80.0, 50.0, r, 120.0, 50.0, r, 160.0, 50.0, r],
    );
    let background = frozen().background;
    near(
        &p.background,
        &[
            background.r as f32,
            background.g as f32,
            background.b as f32,
            1.0,
        ],
    );
}

#[test]
fn items_in_a_row_that_look_the_same_share_a_run() {
    let p = picture(&mut row());
    near(
        &p.node_runs,
        &[
            2.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 1.0,
        ],
    );
    let [r, g, b, a] = frozen().link_color;
    near(&p.link_runs, &[3.0, 1.0, r, g, b, a]);
}

#[test]
fn sizes_grow_with_the_square_root_of_the_zoom_and_never_vanish() {
    let mut s = row();
    s.set_zoom(4.0, 0.0).unwrap();
    near(&picture(&mut s).nodes[2..3], &[soft(12.0)]);
    s.set_zoom(0.01, 0.0).unwrap();
    // Never less than a pixel, which is slow to draw, but fainter instead.
    let p = picture(&mut s);
    near(&[p.nodes[2], p.node_runs[4]], &[1.0, 11.0 / 64.0]);
}

#[test]
fn links_follow_the_shared_look() {
    let mut s = row();
    s.set_zoom(4.0, 0.0).unwrap();
    let look = LinkLook {
        width_scale: 3.0,
        opacity: 0.5,
        ..Default::default()
    };
    s.set_link_look(look).unwrap();
    let alpha = frozen().link_color[3] * 0.5;
    let p = picture(&mut s);
    near(&[p.link_runs[1], p.link_runs[5]], &[3.0, alpha]);
    s.set_link_look(LinkLook {
        scale_with_zoom: true,
        ..look
    })
    .unwrap();
    near(&picture(&mut s).link_runs[1..2], &[6.0]);
}

#[test]
fn what_is_not_selected_is_dimmed() {
    let mut s = row();
    s.select_nodes(&[0, 1], SelectOp::Replace).unwrap();
    let p = picture(&mut s);
    let link = frozen().link_color[3];
    // The link between the two chosen nodes, then the others.
    near(&[p.link_runs[0], p.link_runs[5]], &[1.0, link]);
    near(
        &[p.link_runs[6], p.link_runs[11]],
        &[2.0, link * DIM_LINK_ALPHA],
    );
    let alphas: Vec<f32> = p.node_runs.chunks(5).map(|r| r[4]).collect();
    near(&alphas, &[1.0, DIM_NODE_ALPHA, DIM_NODE_ALPHA]);
    s.clear_selection();
    assert_eq!(picture(&mut s), picture(&mut row()));
}

#[test]
fn a_hovered_link_is_drawn_again_on_top_also_when_dimmed() {
    let mut s = row();
    s.select_nodes(&[0], SelectOp::Replace).unwrap();
    s.set_link_emphasis(RED, 2.0, 0.0).unwrap();
    s.set_hovered_link(Some(2)).unwrap();
    let p = picture(&mut s);
    assert_eq!(p.links.len(), 4 * 4);
    near(&p.links[12..], &[120.0, 50.0, 160.0, 50.0]);
    let last = &p.link_runs[p.link_runs.len() - 6..];
    near(last, &[1.0, 3.0, 1.0, 0.0, 0.0, 1.0]);
}

#[test]
fn long_links_fade_out_in_shades_and_then_are_left_out() {
    let mut s = on_cpu(GraphData {
        node_count: 6,
        edges: vec![[0, 1], [0, 2], [0, 3], [0, 4], [1, 0], [2, 0], [0, 5]],
        positions: Some(
            [-60.0, -50.0, -20.0, 0.0, 60.0, 23.0]
                .map(|x| [x, 0.0])
                .to_vec(),
        ),
        ..Default::default()
    });
    s.set_zoom(1.0, 0.0).unwrap();
    s.set_link_fade(LinkFade::Px {
        start: 20.0,
        end: 100.0,
    });
    let p = picture(&mut s);
    // 10 px in full, 40 px a little less, 60 px at the middle of the range in half,
    // 83 px only just, 120 px not at all. Equal ones are together, the faintest first.
    let a = frozen().link_color[3];
    assert_eq!(p.links.len(), 6 * 4);
    let runs: Vec<f32> = p.link_runs.chunks(6).flat_map(|r| [r[0], r[5]]).collect();
    near(
        &runs,
        &[1.0, a / 8.0, 1.0, a / 2.0, 2.0, a * 7.0 / 8.0, 2.0, a],
    );
}

#[test]
fn what_is_off_screen_is_left_out_but_not_a_link_across_it() {
    let mut s = on_cpu(GraphData {
        node_count: 4,
        edges: vec![[0, 1], [2, 3]],
        positions: Some(vec![
            [-500.0, 0.0],
            [500.0, 0.0],
            [-500.0, 90.0],
            [500.0, 90.0],
        ]),
        ..Default::default()
    });
    s.set_zoom(1.0, 0.0).unwrap();
    let up = s.camera().world_to_screen([0.0, 0.0])[1];
    s.pan_by_pixels(0.0, H / 2.0 - up);
    let p = picture(&mut s);
    assert_eq!((p.nodes.len(), p.links.len()), (0, 4), "{p:?}");
}

#[test]
fn a_scaled_picture_shows_the_same_larger_and_leaves_the_screen_alone() {
    let mut s = row();
    s.set_link_fade(LinkFade::Px {
        start: 20.0,
        end: 60.0,
    });
    let screen = picture(&mut s);
    let large = s.picture(3.0).unwrap();
    near(
        &large.links,
        &screen.links.iter().map(|v| v * 3.0).collect::<Vec<_>>(),
    );
    near(&[large.nodes[2]], &[soft(6.0 * 3.0)]);
    // Three times as wide, and faded just as much.
    near(&large.link_runs[1..2], &[3.0]);
    near(&large.link_runs[2..], &screen.link_runs[2..]);
    assert_eq!(picture(&mut s), screen);
    for scale in [0.0, -1.0, f32::NAN, 1000.0] {
        assert!(s.picture(scale).is_err(), "{scale}");
    }
}

#[test]
fn only_a_scene_without_a_gpu_has_a_picture() {
    let mut empty = Scene::new_on_cpu([W, H], frozen());
    assert!(picture(&mut empty).nodes.is_empty());
    assert!(empty.request_capture().is_err());
    let Some(ctx) = context() else { return };
    let mut s = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
    s.set_data(two_nodes()).unwrap();
    assert!(s.picture_on_screen().is_none());
    assert!(s.picture(1.0).is_err());
}

/// Colour in a picture the way a 2D canvas does: an item covers a pixel by how
/// far its edge is from the middle of it.
fn paint(p: &Picture) -> Vec<[f32; 3]> {
    let rgb = [p.background[0], p.background[1], p.background[2]];
    let mut out = vec![rgb; (W * H) as usize];
    let mut cover = |look: &[f32], distance: &dyn Fn(f32, f32) -> f32| {
        for (i, px) in out.iter_mut().enumerate() {
            let (x, y) = (i as f32 % W, (i as f32 / W).floor());
            let a = (0.5 - distance(x + 0.5, y + 0.5)).clamp(0.0, 1.0) * look[3];
            for k in 0..3 {
                px[k] += (look[k] - px[k]) * a;
            }
        }
    };
    let mut links = p.links.chunks(4);
    for run in p.link_runs.chunks(6) {
        for l in links.by_ref().take(run[0] as usize) {
            let (dx, dy) = (l[2] - l[0], l[3] - l[1]);
            cover(&run[2..], &|x, y| {
                let (px, py) = (x - l[0], y - l[1]);
                let t = ((px * dx + py * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                (px - t * dx).hypot(py - t * dy) - run[1] / 2.0
            });
        }
    }
    let mut nodes = p.nodes.chunks(3);
    for run in p.node_runs.chunks(5) {
        for n in nodes.by_ref().take(run[0] as usize) {
            // An edge one pixel wide gives a circle 1/12 more; a browser goes by its area.
            let r = (n[2] * n[2] - 1.0 / 12.0).sqrt();
            cover(&run[1..], &|x, y| (x - n[0]).hypot(y - n[1]) - r);
        }
    }
    out
}

#[test]
fn small_nodes_are_as_bright_as_on_the_gpu() {
    let Some(ctx) = context() else { return };
    for size in [0.5, 1.2, 1.5, 1.8, 2.5] {
        // Not on whole pixels, so that all ways to lie on them take part.
        let at = |i: u32| [(i % 20) as f32 * 9.13 - 86.0, (i / 20) as f32 * 9.37 - 42.0];
        let set = |s: &mut Scene| {
            s.set_data(GraphData {
                node_count: 200,
                positions: Some((0..200).map(at).collect()),
                sizes: Some(vec![size; 200]),
                colors: Some(vec![[1.0; 4]; 200]),
                ..Default::default()
            })
            .unwrap();
            s.set_zoom(1.0, 0.0).unwrap();
        };
        let mut gpu = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
        let mut cpu = Scene::new_on_cpu([W, H], frozen());
        set(&mut gpu);
        set(&mut cpu);
        let base = frozen().background.r as f32;
        let want = draw(&ctx, &mut gpu, W as u32, H as u32);
        let want: f32 = want.chunks(4).map(|p| f32::from(p[0]) / 255.0 - base).sum();
        let got: f32 = paint(&picture(&mut cpu)).iter().map(|p| p[0] - base).sum();
        println!("size {size}: {}", got / want);
        assert!(
            (got / want - 1.0).abs() < 0.15,
            "size {size}: {got}, not {want}"
        );
    }
}

#[test]
fn it_looks_like_the_picture_of_the_gpu() {
    let Some(ctx) = context() else { return };
    let data = || GraphData {
        node_count: 6,
        edges: vec![[0, 1], [1, 2], [2, 3], [3, 4], [4, 0], [1, 4], [5, 2]],
        positions: Some(vec![
            [-70.0, -20.0],
            [-30.0, 25.0],
            [10.0, -28.0],
            [45.0, 10.0],
            [70.0, -25.0],
            [-5.0, 5.0],
        ]),
        sizes: Some(vec![4.0, 7.0, 10.0, 5.0, 8.0, 3.0]),
        colors: Some(vec![RED, BLUE, [0.2, 0.9, 0.3, 0.6], RED, BLUE, RED]),
    };
    let set = |s: &mut Scene| {
        s.set_data(data()).unwrap();
        s.set_zoom(1.3, 0.0).unwrap();
        s.set_link_look(LinkLook {
            width_scale: 4.0,
            opacity: 0.8,
            ..Default::default()
        })
        .unwrap();
        s.set_link_fade(LinkFade::Px {
            start: 30.0,
            end: 180.0,
        });
        s.select_nodes(&[1, 2, 4, 5], SelectOp::Replace).unwrap();
    };
    let mut gpu = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
    let mut cpu = Scene::new_on_cpu([W, H], frozen());
    set(&mut gpu);
    set(&mut cpu);
    let want = draw(&ctx, &mut gpu, W as u32, H as u32);
    let got = paint(&picture(&mut cpu));
    let (mut sum, mut worst, mut lit) = (0.0f32, 0.0f32, 0);
    for (w, g) in want.chunks(4).zip(&got) {
        let off = (0..3)
            .map(|k| (f32::from(w[k]) - g[k] * 255.0).abs())
            .fold(0.0, f32::max);
        sum += off;
        worst = worst.max(off);
        lit += usize::from(w[..3].iter().any(|&v| v > 40));
    }
    let mean = sum / got.len() as f32;
    println!("mean {mean}, worst {worst}, lit {lit}");
    assert!(lit > 1000, "the graph is in the picture ({lit})");
    assert!(mean < 1.0 && worst < 64.0, "mean {mean}, worst {worst}");
}
