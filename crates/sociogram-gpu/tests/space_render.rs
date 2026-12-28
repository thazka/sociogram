//! Drawing a graph in space, checked by pixels. The camera looks straight at
//! the plane at one pixel per unit, so a point at depth 0 is where it is.

mod common;

use common::{context, picture, px, FORMAT, H, W};
use sociogram_core::Camera3;
use sociogram_gpu::{GpuContext, LinkInstance, NodeInstance, Renderer, View3};
use wgpu::util::DeviceExt;

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const GREEN: [f32; 4] = [0.0, 1.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

const PLAIN: View3 = View3 {
    haze: [0.0, 1.0],
    haze_strength: 0.0,
    background: [0.0; 3],
    spheres: false,
    link_opacity: 1.0,
};

fn camera() -> Camera3 {
    Camera3::new([W as f32, H as f32])
}

fn node(size: f32, color: [f32; 4]) -> NodeInstance {
    NodeInstance { size, color }
}

fn link(src: u32, dst: u32, width: f32) -> LinkInstance {
    LinkInstance {
        src,
        dst,
        color: BLUE,
        width,
        style: 0,
    }
}

fn draw(
    ctx: &GpuContext,
    camera: &Camera3,
    view: &View3,
    places: &[[f32; 3]],
    nodes: &[NodeInstance],
    links: &[LinkInstance],
) -> Vec<u8> {
    let deep: Vec<[f32; 4]> = places.iter().map(|p| [p[0], p[1], p[2], 0.0]).collect();
    let device = &ctx.device;
    let positions = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: None,
        contents: bytemuck::cast_slice(&deep),
        usage: wgpu::BufferUsages::STORAGE,
    });
    let mut r = Renderer::new(device, FORMAT);
    r.set_positions3(device, &positions);
    r.set_nodes(device, nodes);
    r.set_links(device, links);
    r.set_camera3(device, &ctx.queue, camera, view);
    picture(ctx, |enc, v| r.render3(device, enc, v, wgpu::Color::BLACK))
}

#[test]
fn the_nearer_node_hides_the_other_whatever_their_order() {
    let Some(ctx) = context() else { return };
    for (near, far) in [(0, 1), (1, 0)] {
        let mut places = [[0.0; 3]; 2];
        (places[near][2], places[far][2]) = (10.0, -10.0);
        let mut nodes = [node(8.0, RED); 2];
        nodes[far].color = GREEN;
        let data = draw(&ctx, &camera(), &PLAIN, &places, &nodes, &[]);
        assert_eq!(px(&data, 32, 32), [255, 0, 0, 255], "near is {near}");
        assert_eq!(px(&data, 2, 2), [0, 0, 0, 255], "background");
    }
}

#[test]
fn nearer_nodes_are_larger() {
    let Some(ctx) = context() else { return };
    let width = |z: f32| {
        let nodes = [node(8.0, RED)];
        let data = draw(&ctx, &camera(), &PLAIN, &[[0.0, 0.0, z]], &nodes, &[]);
        (0..W).filter(|&x| px(&data, x, 32)[0] > 127).count() as i32
    };
    // The soft edge takes two pixels, as in the plane.
    let far = camera().distance();
    for (z, expected) in [(0.0, 14), (-far, 6), (far * 0.5, 30)] {
        assert!((width(z) - expected).abs() <= 1, "{z}: {}", width(z));
    }
}

#[test]
fn a_link_is_hidden_by_a_node_in_front_of_it_only() {
    let Some(ctx) = context() else { return };
    let nodes = [node(1.0, GREEN), node(1.0, GREEN), node(8.0, RED)];
    for (z, seen) in [(15.0, [255, 0, 0, 255]), (-15.0, [0, 0, 255, 255])] {
        let places = [[-25.0, 0.0, 0.0], [25.0, 0.0, 0.0], [0.0, 0.0, z]];
        let data = draw(&ctx, &camera(), &PLAIN, &places, &nodes, &[link(0, 1, 4.0)]);
        assert_eq!(px(&data, 32, 32), seen, "node at depth {z}");
        assert_eq!(px(&data, 16, 32), [0, 0, 255, 255], "beside the node");
    }
}

#[test]
fn what_is_behind_the_eye_is_not_drawn_and_a_link_to_it_is_cut() {
    let Some(ctx) = context() else { return };
    let behind = camera().distance() * 3.0;
    let places = [[-10.0, 0.0, 0.0], [-10.0, 40.0, behind]];
    let nodes = [node(3.0, RED), node(3.0, GREEN)];
    let data = draw(&ctx, &camera(), &PLAIN, &places, &nodes, &[link(0, 1, 2.0)]);
    let green = (0..W * H)
        .filter(|i| px(&data, i % W, i / W)[1] > 0)
        .count();
    assert_eq!(green, 0, "a node behind the eye");
    let blue = |rows: std::ops::Range<u32>| {
        rows.flat_map(|y| (0..W).map(move |x| (x, y)))
            .filter(|&(x, y)| px(&data, x, y)[2] > 100)
            .count()
    };
    // It leaves over the top, as its other end is up and towards the viewer.
    assert!(blue(0..28) > 10, "the visible part: {}", blue(0..28));
    assert_eq!(blue(36..H), 0, "nothing is mirrored to the other side");
}

#[test]
fn spheres_are_shaded_and_discs_are_not() {
    let Some(ctx) = context() else { return };
    let levels = |spheres: bool| {
        let view = View3 { spheres, ..PLAIN };
        let nodes = [node(20.0, RED)];
        let data = draw(&ctx, &camera(), &view, &[[0.0; 3]], &nodes, &[]);
        let inside = (20..44).map(|k| px(&data, k, k)[0]);
        inside.collect::<std::collections::BTreeSet<u8>>().len()
    };
    assert_eq!(levels(false), 1);
    assert!(levels(true) > 8, "{}", levels(true));
}

#[test]
fn haze_takes_what_is_far_towards_the_background() {
    let Some(ctx) = context() else { return };
    let far = camera().distance();
    let view = View3 {
        haze: [far, far * 2.0],
        haze_strength: 0.5,
        ..PLAIN
    };
    let red = |z: f32| {
        let nodes = [node(12.0, RED)];
        px(
            &draw(&ctx, &camera(), &view, &[[0.0, 0.0, z]], &nodes, &[]),
            32,
            32,
        )[0]
    };
    assert_eq!(red(1.0), 255, "in front of the haze");
    assert!((i32::from(red(-far)) - 128).abs() < 3, "{}", red(-far));
}

#[test]
fn the_share_of_links_makes_them_fainter() {
    let Some(ctx) = context() else { return };
    let view = View3 {
        link_opacity: 0.25,
        ..PLAIN
    };
    let places = [[-25.0, 0.0, 0.0], [25.0, 0.0, 0.0]];
    let nodes = [node(1.0, GREEN); 2];
    let data = draw(&ctx, &camera(), &view, &places, &nodes, &[link(0, 1, 4.0)]);
    let blue = i32::from(px(&data, 32, 32)[2]);
    assert!((blue - 64).abs() < 3, "{blue}");
}

#[test]
fn a_link_with_an_end_far_outside_the_picture_is_as_thin_as_the_others() {
    let Some(ctx) = context() else { return };
    let eye = camera().distance();
    let nodes = [node(1.0, GREEN); 2];
    for (x, y) in [(400.0, 311.0), (3_000.0, 7_000.0), (90_000.0, -61_000.0)] {
        for (src, dst) in [(0, 1), (1, 0)] {
            // The other end is right in front of the eye, but far to the side.
            let places = [[0.0, 0.0, 0.0], [x, y, eye * 0.94]];
            let links = [link(src, dst, 2.0)];
            let data = draw(&ctx, &camera(), &PLAIN, &places, &nodes, &links);
            let lit = |x: u32, y: u32| u32::from(px(&data, x, y)[2] > 60);
            // Across the flatter direction, away from the node.
            let (mut most, mut any) = (0, 0);
            for k in (0..W).filter(|k| k.abs_diff(32) > 8) {
                let column: u32 = (0..H).map(|y| lit(k, y)).sum();
                let row: u32 = (0..W).map(|x| lit(x, k)).sum();
                let across = if x > y.abs() { column } else { row };
                (most, any) = (most.max(across), any + across);
            }
            assert!(any > 20 && most <= 4, "{x} {y} {src}: {most} of {any}");
        }
    }
}
