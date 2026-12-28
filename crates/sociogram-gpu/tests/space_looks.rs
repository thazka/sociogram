//! Shapes, pictures and the look of links in space, checked by pixels. The
//! camera looks straight at the plane at one pixel per unit.

mod common;

use common::{context, picture, px, FORMAT, H, W};
use sociogram_core::links::LinkLook;
use sociogram_core::Camera3;
use sociogram_gpu::{GpuContext, LinkInstance, NodeInstance, Renderer, View3};
use wgpu::util::DeviceExt;

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const GREEN: [f32; 4] = [0.0, 1.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const RED8: [u8; 4] = [255, 0, 0, 255];
const GREEN8: [u8; 4] = [0, 255, 0, 255];
const BLUE8: [u8; 4] = [0, 0, 255, 255];
const BLACK8: [u8; 4] = [0, 0, 0, 255];
const NONE: f32 = -1.0;
const ARROW: u32 = 4;
/// Pixels a side of a picture in the atlas.
const IMAGE_CELL: usize = 64;

struct Picture {
    places: Vec<[f32; 3]>,
    nodes: Vec<NodeInstance>,
    extras: Vec<[f32; 4]>,
    links: Vec<LinkInstance>,
    look: LinkLook,
    view: View3,
    zoom: f32,
    /// Drawn again on top of the links.
    emphasis: Vec<LinkInstance>,
    /// Nodes and links that are not greyed out, when any are.
    selected: Option<[Vec<u32>; 2]>,
}

impl Picture {
    fn of(nodes: &[([f32; 3], f32, [f32; 4], u32)]) -> Self {
        Picture {
            places: nodes.iter().map(|n| n.0).collect(),
            nodes: nodes
                .iter()
                .map(|n| NodeInstance {
                    size: n.1,
                    color: n.2,
                })
                .collect(),
            extras: nodes.iter().map(|n| [n.3 as f32, NONE, 0.0, 0.0]).collect(),
            links: Vec::new(),
            look: LinkLook::default(),
            view: View3 {
                haze: [0.0, 1.0],
                haze_strength: 0.0,
                background: [0.0; 3],
                spheres: false,
                link_opacity: 1.0,
            },
            zoom: 1.0,
            emphasis: Vec::new(),
            selected: None,
        }
    }

    /// A blue link between two green dots, `half` to the left and right of the middle.
    fn linked(half: f32, style: u32, look: LinkLook) -> Self {
        let mut p = Picture::of(&[
            ([-half, 0.0, 0.0], 1.0, GREEN, 0),
            ([half, 0.0, 0.0], 1.0, GREEN, 0),
        ]);
        p.links = vec![LinkInstance {
            src: 0,
            dst: 1,
            color: BLUE,
            width: 2.0,
            style,
        }];
        p.look = look;
        p
    }

    fn draw(&self, ctx: &GpuContext) -> Vec<u8> {
        let (device, queue) = (&ctx.device, &ctx.queue);
        let deep: Vec<[f32; 4]> = self
            .places
            .iter()
            .map(|p| [p[0], p[1], p[2], 0.0])
            .collect();
        let positions = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: None,
            contents: bytemuck::cast_slice(&deep),
            usage: wgpu::BufferUsages::STORAGE,
        });
        let mut r = Renderer::new(device, FORMAT);
        r.set_positions3(device, &positions);
        r.set_nodes(device, &self.nodes);
        r.set_node_extras(device, &self.extras);
        r.new_image_atlas(device, 1);
        let blue = [0u8, 0, 255, 255].repeat(IMAGE_CELL * IMAGE_CELL);
        r.write_image(queue, 0, &blue);
        r.set_links(device, &self.links);
        r.set_link_look(self.look);
        r.set_link_emphasis(device, &self.emphasis);
        if let Some([nodes, links]) = &self.selected {
            r.set_dimming(device, queue, Some(nodes), Some(links));
        }
        let camera = Camera3 {
            zoom: self.zoom,
            ..Camera3::new([W as f32, H as f32])
        };
        r.set_camera3(device, queue, &camera, &self.view);
        picture(ctx, |enc, v| r.render3(device, enc, v, wgpu::Color::BLACK))
    }
}

/// Pixels that are at least half blue, among those that are asked for.
fn blue(data: &[u8], wanted: impl Fn(u32, u32) -> bool) -> usize {
    (0..W * H)
        .map(|i| (i % W, i / W))
        .filter(|&(x, y)| wanted(x, y) && px(data, x, y)[2] > 127)
        .count()
}

#[test]
fn shapes_have_their_outline_and_hide_only_what_is_behind_it() {
    let Some(ctx) = context() else { return };
    let (square, diamond) = (1, 3);
    let behind = ([0.0, 0.0, -10.0], 34.0, GREEN, 0);
    let front = |shape| Picture::of(&[([0.0, 0.0, 10.0], 20.0, RED, shape), behind]).draw(&ctx);
    // Up and to the right: in the corner of the square, outside the diamond.
    let corner = (32 + 14, 32 - 14);
    assert_eq!(px(&front(square), corner.0, corner.1), RED8);
    let data = front(diamond);
    assert_eq!(px(&data, corner.0, corner.1), GREEN8, "seen past the shape");
    assert_eq!(px(&data, 32, 32), RED8);
    // Whatever is drawn first, the nearer one is in front.
    let turned = Picture::of(&[behind, ([0.0, 0.0, 10.0], 20.0, RED, diamond)]).draw(&ctx);
    assert!(data == turned, "the order of the nodes shows");
}

#[test]
fn a_shape_has_no_seam_between_its_inside_and_its_edge() {
    let Some(ctx) = context() else { return };
    let data = Picture::of(&[([0.0; 3], 20.0, RED, 1)]).draw(&ctx);
    for y in 0..H {
        let row: Vec<i32> = (0..=32).map(|x| i32::from(px(&data, x, y)[0])).collect();
        assert!(row.windows(2).all(|w| w[1] >= w[0]), "row {y}: {row:?}");
    }
    let left = (0..32).map(|x| px(&data, x, 32)[0]);
    assert!(
        left.filter(|v| (20..235).contains(v)).count() > 0,
        "a hard edge"
    );
}

#[test]
fn pictures_have_their_own_size_and_fade_with_the_node() {
    let Some(ctx) = context() else { return };
    let mut p = Picture::of(&[([0.0; 3], 4.0, RED, 0)]);
    p.extras[0] = [0.0, 0.0, 20.0, 0.0];
    let data = p.draw(&ctx);
    assert_eq!(px(&data, 32, 32), BLUE8);
    assert_eq!(px(&data, 32 + 12, 32), BLUE8, "wider than the node itself");
    assert_eq!(px(&data, 32 + 22, 32), BLACK8);
    p.nodes[0].color[3] = 0.5;
    let faint = px(&p.draw(&ctx), 32, 32)[2];
    assert!((i32::from(faint) - 128).abs() < 3, "{faint}");
}

#[test]
fn plain_nodes_stay_spheres_next_to_shapes_and_shapes_get_the_haze() {
    let Some(ctx) = context() else { return };
    let mut p = Picture::of(&[
        ([-16.0, 0.0, 0.0], 14.0, RED, 0),
        ([16.0, 0.0, 0.0], 14.0, RED, 1),
    ]);
    p.view.spheres = true;
    let shades = |data: &[u8], from: u32| {
        let inside = (from..from + 14).map(|x| px(data, x, 32)[0]);
        inside.collect::<std::collections::BTreeSet<u8>>().len()
    };
    let data = p.draw(&ctx);
    assert!(shades(&data, 9) > 5, "{}", shades(&data, 9));
    assert_eq!(shades(&data, 41), 1, "a shape is flat");
    p.view.haze_strength = 0.5;
    let hazy = px(&p.draw(&ctx), 48, 32)[0];
    assert!((i32::from(hazy) - 128).abs() < 3, "{hazy}");
}

#[test]
fn a_curved_link_bends_and_nodes_in_front_of_it_hide_it() {
    let Some(ctx) = context() else { return };
    let curved = LinkLook {
        curved: true,
        ..Default::default()
    };
    let middle = |x: u32, _: u32| (24..40).contains(&x);
    let straight = Picture::linked(26.0, 0, LinkLook::default()).draw(&ctx);
    assert!(blue(&straight, |x, y| middle(x, y) && (31..33).contains(&y)) > 20);
    let mut p = Picture::linked(26.0, 0, curved);
    let data = p.draw(&ctx);
    // To the left of its direction, which is up.
    assert_eq!(blue(&data, |x, y| middle(x, y) && y >= 28), 0);
    assert!(blue(&data, |x, y| middle(x, y) && y < 28) > 20);
    for (z, visible) in [(15.0, false), (-15.0, true)] {
        p.places.truncate(2);
        p.nodes.truncate(2);
        p.extras.truncate(2);
        p.places.push([0.0, 12.0, z]);
        p.nodes.push(NodeInstance {
            size: 14.0,
            color: RED,
        });
        p.extras.push([0.0, NONE, 0.0, 0.0]);
        let seen = blue(&p.draw(&ctx), |x, _| (28..36).contains(&x)) > 0;
        assert_eq!(seen, visible, "the node is at depth {z}");
    }
}

#[test]
fn a_gradient_goes_from_one_node_to_the_other_and_dashes_have_gaps() {
    let Some(ctx) = context() else { return };
    let gradient = LinkLook {
        gradient: true,
        ..Default::default()
    };
    let mut p = Picture::linked(26.0, 0, gradient);
    p.nodes[0].color = RED;
    let data = p.draw(&ctx);
    let [near, far] = [12, 52].map(|x| px(&data, x, 32));
    assert!(near[0] > 180 && near[1] < 80, "{near:?}");
    assert!(far[1] > 180 && far[0] < 80, "{far:?}");

    let row = |style| {
        let data = Picture::linked(26.0, style, LinkLook::default()).draw(&ctx);
        blue(&data, |x, y| y == 32 && (8..56).contains(&x))
    };
    let (solid, dashed) = (row(0), row(1));
    // 8 pixels on, 4 off.
    assert!(
        solid >= 46 && (28..38).contains(&dashed),
        "{solid} {dashed}"
    );
}

#[test]
fn an_arrow_is_there_when_the_link_has_room_for_it() {
    let Some(ctx) = context() else { return };
    let wide = |half: f32| {
        let data = Picture::linked(half, ARROW, LinkLook::default()).draw(&ctx);
        blue(&data, |_, y| !(30..34).contains(&y))
    };
    // 12 pixels long, so on a link of 52 pixels but not on one of 10.
    assert!(wide(26.0) > 15, "{}", wide(26.0));
    assert_eq!(wide(5.0), 0);
}

#[test]
fn widths_that_grow_with_the_zoom_do_so_with_nearness_too() {
    let Some(ctx) = context() else { return };
    let look = LinkLook {
        scale_with_zoom: true,
        ..Default::default()
    };
    let across = |z: f32, zoom: f32| {
        let mut p = Picture::linked(26.0, 0, look);
        p.links[0].width = 4.0;
        p.places.iter_mut().for_each(|at| at[2] = z);
        p.zoom = zoom;
        blue(&p.draw(&ctx), |x, _| x == 32) as i32
    };
    let eye = Camera3::new([W as f32, H as f32]).distance();
    for (z, zoom, expected) in [(0.0, 1.0, 4), (eye * 0.5, 1.0, 8), (0.0, 4.0, 8)] {
        assert!(
            (across(z, zoom) - expected).abs() <= 1,
            "{z} {zoom}: {}",
            across(z, zoom)
        );
    }
}

#[test]
fn what_is_not_selected_is_greyed_out() {
    let Some(ctx) = context() else { return };
    let mut p = Picture::linked(20.0, 1, LinkLook::default());
    for (node, extra) in p.nodes.iter_mut().zip(&mut p.extras) {
        (node.size, extra[0]) = (6.0, 1.0);
    }
    let level = |p: &Picture| {
        let data = p.draw(&ctx);
        let link = (22..42).map(|x| px(&data, x, 32)[2]).max().unwrap();
        [px(&data, 12, 32)[1], px(&data, 52, 32)[1], link]
    };
    assert_eq!(level(&p), [255; 3]);
    p.selected = Some([vec![1, 0], vec![0]]);
    let [first, second, link] = level(&p);
    assert_eq!(first, 255);
    assert!(second < 128 && link < 128, "{second} {link}");
}

#[test]
fn a_link_is_as_far_away_along_its_way_as_its_ends_say() {
    let Some(ctx) = context() else { return };
    // Only just not a plain line.
    let wider = LinkLook {
        width_scale: 1.01,
        ..Default::default()
    };
    let mut p = Picture::linked(20.0, 0, wider);
    (p.places[0][2], p.places[1][2]) = (30.0, -30.0);
    // On the far half; the first is in front of the link there, the other behind.
    for (z, visible) in [(0.0, false), (-60.0, true)] {
        let mut q = Picture::linked(20.0, 0, wider);
        q.places = p.places.clone();
        q.places.push([10.0 * (1.0 - z / 77.0), 0.0, z]);
        q.nodes.push(NodeInstance {
            size: 6.0,
            color: RED,
        });
        q.extras.push([0.0, NONE, 0.0, 0.0]);
        let seen = blue(&q.draw(&ctx), |x, y| (40..45).contains(&x) && y == 32) > 0;
        assert_eq!(seen, visible, "the node is at depth {z}");
    }
    // The haze takes the far end only.
    let eye = Camera3::new([W as f32, H as f32]).distance();
    p.view.haze = [eye, eye + 30.0];
    p.view.haze_strength = 0.9;
    let data = p.draw(&ctx);
    let most = |xs: std::ops::Range<u32>| xs.map(|x| px(&data, x, 32)[2]).max().unwrap();
    assert!(
        most(5..25) > 200 && most(41..45) < 160,
        "{} {}",
        most(5..25),
        most(41..45)
    );
}

#[test]
fn a_link_with_a_look_is_cut_where_it_goes_behind_the_eye() {
    let Some(ctx) = context() else { return };
    let eye = Camera3::new([W as f32, H as f32]).distance();
    let mut p = Picture::linked(10.0, 1, LinkLook::default());
    p.places = vec![[-10.0, 0.0, 0.0], [-10.0, 40.0, eye * 3.0]];
    for turned in [false, true] {
        if turned {
            (p.links[0].src, p.links[0].dst) = (1, 0);
        }
        let data = p.draw(&ctx);
        assert!(blue(&data, |_, y| y < 28) > 8, "the visible part");
        assert_eq!(blue(&data, |_, y| y >= 36), 0, "nothing on the other side");
    }
}

#[test]
fn a_link_drawn_on_top_has_its_arrow_when_the_others_are_plain() {
    let Some(ctx) = context() else { return };
    let mut p = Picture::linked(26.0, 0, LinkLook::default());
    let beside = |p: &Picture| blue(&p.draw(&ctx), |_, y| !(30..34).contains(&y));
    assert_eq!(beside(&p), 0);
    p.emphasis = p.links.clone();
    p.emphasis[0].style = ARROW | 8;
    assert!(beside(&p) > 15, "{}", beside(&p));
}

#[test]
fn dashes_that_grow_with_the_zoom_get_longer() {
    let Some(ctx) = context() else { return };
    let dashes = |scale_with_zoom| {
        let look = LinkLook {
            scale_with_zoom,
            ..Default::default()
        };
        let mut p = Picture::linked(6.5, 1, look);
        p.zoom = 4.0;
        let data = p.draw(&ctx);
        let on: Vec<bool> = (8..56).map(|x| px(&data, x, 32)[2] > 127).collect();
        on.windows(2).filter(|w| w[0] && !w[1]).count()
    };
    // Along 52 pixels: 8 on and 4 off, or 32 on and 16 off.
    assert!(
        dashes(false) >= 3 && dashes(true) == 1,
        "{} {}",
        dashes(false),
        dashes(true)
    );
}
