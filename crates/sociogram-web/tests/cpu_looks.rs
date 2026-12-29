//! Shapes, images and the looks of links without a GPU, compared with the
//! pictures of the GPU.

mod common;

use common::canvas::{compare, groups, of_kind, Difference, Host, CIRCLE, IMAGE, POLYGON, STAMP};
use common::{context, draw, finish_capture, frozen, FORMAT, H, W};
use sociogram_core::links::LinkLook;
use sociogram_core::shapes::IMAGE_CELL;
use sociogram_core::{GraphData, SelectOp};
use sociogram_gpu::{GpuContext, ImageLook};
use sociogram_web::{CollisionSettings, Scene, SceneOptions};

const COLORS: [[f32; 4]; 4] = [
    [1.0, 0.2, 0.1, 1.0],
    [0.1, 0.4, 1.0, 1.0],
    [0.2, 0.9, 0.3, 1.0],
    [0.95, 0.9, 0.6, 1.0],
];

/// The difference between both ways to draw the same scene.
fn difference(ctx: &GpuContext, set: impl Fn(&mut Scene)) -> Difference {
    let mut gpu = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
    let mut cpu = Scene::new_on_cpu([W, H], frozen());
    set(&mut gpu);
    set(&mut cpu);
    let want = draw(ctx, &mut gpu, W as u32, H as u32);
    let got = Host::default().frame(&mut cpu);
    compare(&want, &got, W as usize)
}

/// Twelve nodes in two rows, one of every shape, not on whole pixels.
fn all_shapes(s: &mut Scene, size: f32) {
    let at = |i: u32| [(i % 6) as f32 * 31.37 - 79.1, (i / 6) as f32 * 42.61 - 21.7];
    s.set_data(GraphData {
        node_count: 12,
        positions: Some((0..12).map(at).collect()),
        sizes: Some(vec![size; 12]),
        colors: Some((0..12).map(|i| COLORS[i % 4]).collect()),
        ..Default::default()
    })
    .unwrap();
    s.zoom_to_node(0, 0.0, Some(1.0)).unwrap();
    s.set_zoom(1.0, 0.0).unwrap();
    let from = s.node_screen_position(0).unwrap();
    s.pan_by_pixels(21.3 - from[0], 71.4 - from[1]);
    let shown = |i| {
        let [x, y] = s.node_screen_position(i).unwrap();
        (15.0..W - 15.0).contains(&x) && (15.0..H - 15.0).contains(&y)
    };
    assert!((0..12).all(shown));
    s.set_node_shapes(&(0..12).collect::<Vec<u8>>()).unwrap();
}

#[test]
fn shapes_and_icons_look_like_those_of_the_gpu() {
    let Some(ctx) = context() else { return };
    // Stamps of every size, and large ones by themselves.
    for size in [3.5, 5.0, 6.5, 9.0, 14.0, 19.0, 33.0] {
        let d = difference(&ctx, |s| all_shapes(s, size));
        println!("size {size}: {d:?}");
        assert!(d.lit > 300, "size {size}: {d:?}");
        assert!(d.mean < 6.0 && d.worst < 45.0, "size {size}: {d:?}");
        assert!((d.light - 1.0).abs() < 0.05, "size {size}: {d:?}");
    }
}

#[test]
fn the_smallest_shapes_are_circles_that_are_as_bright() {
    let Some(ctx) = context() else { return };
    // How they lie on the pixels matters on the GPU, so it is the mean that counts.
    let light = |i: u32| {
        let by = [(i % 4) as f32 / 4.0, (i / 4) as f32 / 4.0];
        let set = |s: &mut Scene| {
            all_shapes(s, 2.5);
            s.pan_by_pixels(by[0], by[1]);
        };
        difference(&ctx, set).light
    };
    let mean = (0..16).map(light).sum::<f32>() / 16.0;
    println!("light {mean}");
    assert!((mean - 1.0).abs() < 0.05, "{mean}");
}

/// A picture of four colours, one of them with this alpha.
fn photo(alpha: u8) -> Vec<u8> {
    let n = IMAGE_CELL;
    (0..n * n)
        .flat_map(|i| match (i % n < n / 2, i / n < n / 2) {
            (true, true) => [250, 220, 40, 255],
            (false, true) => [30, 160, 70, 255],
            (true, false) => [230, 60, 160, alpha],
            (false, false) => [240, 240, 240, 255],
        })
        .collect()
}

fn with_photos(s: &mut Scene, size: f32, look: ImageLook, alpha: u8) {
    all_shapes(s, size);
    // Every other node; one is larger than its node.
    let slots: Vec<i32> = (0..12)
        .map(|i| if i % 2 == 1 { i / 2 % 2 } else { -1 })
        .collect();
    let radii: Vec<f32> = (0..12).map(|i| if i == 3 { 20.0 } else { 0.0 }).collect();
    let batch = s.set_node_images(&slots, &radii, 2, look).unwrap();
    for slot in 0..2 {
        assert!(s.add_image(batch, slot, &photo(alpha)).unwrap());
    }
}

#[test]
fn images_with_ring_and_badge_look_like_those_of_the_gpu_also_dimmed() {
    let Some(ctx) = context() else { return };
    let ring = ImageLook {
        hide_shape: true,
        ring: 0.12,
        badge: true,
    };
    let bare = ImageLook {
        hide_shape: true,
        ring: 0.0,
        badge: false,
    };
    let in_shape = ImageLook {
        hide_shape: false,
        ..bare
    };
    for (name, look) in [("ring", ring), ("bare", bare), ("in its shape", in_shape)] {
        for size in [5.0, 9.0, 18.0] {
            for dim in [false, true] {
                let d = difference(&ctx, |s| {
                    with_photos(s, size, look, if dim { 255 } else { 120 });
                    if dim {
                        s.select_nodes(&[0], SelectOp::Replace).unwrap();
                    }
                });
                println!("{name}, size {size}, dimmed {dim}: {d:?}");
                assert!(d.lit > 300, "{name} {size} {dim}: {d:?}");
                // Also where a dimmed node lies on the bright one.
                let ok = d.mean < 11.0 && d.worst < 75.0 && (d.light - 1.0).abs() < 0.06;
                assert!(!dim || d.worst < 25.0, "{name} {size}: {d:?}");
                assert!(ok, "{name} {size} {dim}: {d:?}");
            }
        }
    }
}

/// Links in many directions, of some widths.
fn star(s: &mut Scene, look: LinkLook) {
    let turn = |i: usize| i as f32 * std::f32::consts::TAU / 10.0 + 0.13;
    let around = (0..10).map(|i| [85.0 * turn(i).cos(), 42.0 * turn(i).sin()]);
    s.set_data(GraphData {
        node_count: 11,
        edges: (0..10)
            .map(|i| if i % 2 == 0 { [10, i] } else { [i, 10] })
            .collect(),
        positions: Some(around.chain([[1.3, 0.7]]).collect()),
        sizes: Some(vec![2.0; 11]),
        colors: Some((0..11).map(|i| COLORS[i % 4]).collect()),
        depths: None,
    })
    .unwrap();
    s.set_zoom(1.0, 0.0).unwrap();
    s.style_link_widths(0, &[], [f32::NAN, f32::NAN], Some(2.0))
        .unwrap();
    s.style_link_colors(0, &[], &[], &[], &[], &[0.9, 0.6, 0.2, 0.9])
        .unwrap();
    s.set_link_look(look).unwrap();
}

#[test]
fn links_of_every_look_are_like_those_of_the_gpu() {
    let Some(ctx) = context() else { return };
    let plain = LinkLook::default();
    let curved = LinkLook {
        curved: true,
        ..plain
    };
    let sharp = LinkLook {
        curve_weight: 5.0,
        curve_distance: -0.4,
        ..curved
    };
    let gradient = LinkLook {
        gradient: true,
        ..plain
    };
    let growing = LinkLook {
        scale_with_zoom: true,
        width_scale: 2.0,
        ..curved
    };
    let fine = LinkLook {
        dash_length: 0.6,
        dash_gap: 0.8,
        ..plain
    };
    let looks = [
        ("plain", plain, 0, 0),
        ("arrows", plain, 0, 1),
        ("dashed", plain, 1, 0),
        ("dotted", plain, 2, 0),
        ("dashes too fine to see", fine, 1, 0),
        ("curved", curved, 0, 0),
        ("sharp bends to the other side", sharp, 0, 1),
        ("curved, dotted, with arrows", growing, 2, 1),
        ("gradient", gradient, 0, 0),
        (
            "all",
            LinkLook {
                gradient: true,
                ..growing
            },
            1,
            1,
        ),
    ];
    for (name, look, pattern, arrow) in looks {
        for zoom in [1.0, 1.7] {
            let d = difference(&ctx, |s| {
                star(s, look);
                s.set_link_patterns(&[pattern; 10]).unwrap();
                s.set_link_arrows(&[arrow; 10]).unwrap();
                s.set_zoom(zoom, 0.0).unwrap();
            });
            println!("{name}, zoom {zoom}: {d:?}");
            assert!(d.lit > 1000, "{name} {zoom}: {d:?}");
            // Fine dashes flicker on the GPU. An arrow lies on all links here,
            // there only on those before its own: seen where colours differ.
            let worst = if name == "all" { 110.0 } else { 70.0 };
            let ok = d.mean < 14.5 && d.worst < worst && (d.light - 1.0).abs() < 0.05;
            assert!(ok, "{name} {zoom}: {d:?}");
        }
    }
}

#[test]
fn a_larger_picture_has_the_same_looks() {
    let Some(ctx) = context() else { return };
    let set = |s: &mut Scene| {
        let look = ImageLook {
            hide_shape: true,
            ring: 0.12,
            badge: true,
        };
        with_photos(s, 9.0, look, 120);
        let edges: Vec<[u32; 2]> = (0..11).map(|i| [i, i + 1]).collect();
        s.update_data(sociogram_web::Change {
            add_edges: &edges,
            ..Default::default()
        })
        .unwrap();
        s.set_link_look(LinkLook {
            curved: true,
            gradient: true,
            ..Default::default()
        })
        .unwrap();
        s.set_link_patterns(&[1; 11]).unwrap();
        s.set_link_arrows(&[1; 11]).unwrap();
    };
    let mut gpu = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
    let mut cpu = Scene::new_on_cpu([W, H], frozen());
    set(&mut gpu);
    set(&mut cpu);
    gpu.request_capture_scaled(3.0).unwrap();
    let want = finish_capture(&ctx, &mut gpu);
    let picture = cpu.picture(3.0).unwrap();
    let got = Host::default().paint(&mut cpu, &picture, 600, 300);
    let d = compare(&want.rgba, &got, 600);
    println!("{d:?}");
    assert!(d.lit > 10_000 && d.mean < 5.0 && d.worst < 90.0, "{d:?}");
    assert!((d.light - 1.0).abs() < 0.03, "{d:?}");
}

#[test]
fn everything_at_once_can_be_drawn_while_the_layout_runs() {
    let mut s = Scene::new_on_cpu([W, H], SceneOptions::default());
    let n = 120usize;
    s.set_data(GraphData {
        node_count: n,
        edges: (0..n as u32).map(|i| [i, (i * 7 + 1) % 120]).collect(),
        sizes: Some((0..n).map(|i| 2.0 + (i % 9) as f32 * 2.0).collect()),
        colors: Some((0..n).map(|i| COLORS[i % 4]).collect()),
        ..Default::default()
    })
    .unwrap();
    let of = |k: usize| (0..n).map(|i| (i % k) as u8).collect::<Vec<_>>();
    s.set_node_shapes(&of(12)).unwrap();
    s.set_link_patterns(&of(3)).unwrap();
    s.set_link_arrows(&of(2)).unwrap();
    s.set_link_look(LinkLook {
        curved: true,
        gradient: true,
        ..Default::default()
    })
    .unwrap();
    let look = ImageLook {
        hide_shape: true,
        ring: 0.1,
        badge: true,
    };
    let slots: Vec<i32> = (0..n as i32).map(|i| i % 5 - 1).collect();
    let batch = s.set_node_images(&slots, &vec![0.0; n], 4, look).unwrap();
    for slot in 0..4 {
        s.add_image(batch, slot, &photo(255)).unwrap();
    }
    let groups_of: Vec<u32> = (0..n as u32).map(|i| i % 3).collect();
    let anywhere = [f32::NAN; 9];
    s.set_clusters(&groups_of, 3, &anywhere, 0.2).unwrap();
    s.set_collision_settings(CollisionSettings {
        strength: 0.7,
        ..Default::default()
    })
    .unwrap();
    s.select_nodes(&(0..60).collect::<Vec<_>>(), SelectOp::Replace)
        .unwrap();
    let mut host = Host::default();
    // Quick at first, then so slow that it is made ever simpler.
    for i in 0..90 {
        s.fit_view(0.0, 0.1).unwrap();
        let picture = next(&mut s);
        // Reading the lists checks that they go up and hold only numbers.
        assert!(groups(&picture.items).len() > 60, "frame {i}");
        if i % 30 == 0 {
            let shown = host.paint(&mut s, &picture, W as usize, H as usize);
            let lit = shown.iter().filter(|p| **p != shown[0]).count();
            assert!(lit > 1000, "frame {i}: {lit}");
        }
        s.report_frame_time(if i < 20 { 16.0 } else { 40.0 });
        s.reheat();
    }
    assert!(s.link_lod_scale() < 1.0);
}

fn next(s: &mut Scene) -> sociogram_web::Picture {
    s.advance();
    s.picture_on_screen().unwrap()
}

#[test]
fn a_shape_is_drawn_once_and_copied_until_the_colours_change() {
    let mut s = Scene::new_on_cpu([W, H], frozen());
    all_shapes(&mut s, 9.0);
    let first = next(&mut s);
    // All but the circle and the none shape.
    let copies = |p: &_| {
        of_kind(p, STAMP)
            .iter()
            .map(|g| g.items.len())
            .sum::<usize>()
    };
    assert_eq!(copies(&first), 10);
    assert!(of_kind(&first, POLYGON).is_empty());
    assert!(first.new_stamps);
    // The icon on the lightest colour is dark.
    let dark = |g: &common::canvas::Group| g.color == [0.07, 0.09, 0.12, 1.0];
    assert!(groups(&first.stamps).iter().any(dark));
    let second = next(&mut s);
    assert_eq!(second.items, first.items);
    assert!(second.stamps.runs.is_empty() && !second.new_stamps);
    // Icons are for nodes of 14 pixels and more.
    let icons = |size: f32| {
        let mut s = Scene::new_on_cpu([W, H], frozen());
        all_shapes(&mut s, size);
        let stamps = groups(&next(&mut s).stamps);
        stamps.iter().any(|g| g.color == [1.0; 4])
    };
    assert_eq!([6.5, 7.5].map(icons), [false, true]);
    // Dimmed ones are the same, only fainter.
    s.select_nodes(&[0], SelectOp::Replace).unwrap();
    let dimmed = next(&mut s);
    assert_eq!(copies(&dimmed), 10);
    assert!(dimmed.stamps.runs.is_empty());
    assert!(of_kind(&dimmed, STAMP).iter().all(|g| g.color[3] < 0.5));
    // Another size is new, another graph starts over.
    s.set_zoom(3.0, 0.0).unwrap();
    let larger = next(&mut s);
    assert!(!larger.stamps.runs.is_empty() && !larger.new_stamps);
    all_shapes(&mut s, 9.0);
    let again = next(&mut s);
    assert!(again.new_stamps);
    assert_eq!(
        again.stamps, first.stamps,
        "all are drawn on the empty sheet"
    );
}

#[test]
fn more_different_shapes_than_the_sheet_holds_are_all_drawn() {
    let n = 1500;
    let mut s = Scene::new_on_cpu([W, H], frozen());
    s.set_data(GraphData {
        node_count: n,
        positions: Some((0..n).map(|i| [(i % 60) as f32, (i / 60) as f32]).collect()),
        sizes: Some(vec![8.0; n]),
        colors: Some(
            (0..n)
                .map(|i| [(i % 250) as f32 / 255.0, (i / 250) as f32 / 255.0, 0.5, 1.0])
                .collect(),
        ),
        ..Default::default()
    })
    .unwrap();
    s.set_zoom(1.0, 0.0).unwrap();
    s.set_node_shapes(&vec![1; n]).unwrap();
    for _ in 0..2 {
        let p = next(&mut s);
        assert_eq!(of_kind(&p, STAMP).len(), 1024);
        assert_eq!(of_kind(&p, POLYGON).len(), n - 1024);
        for stamp in of_kind(&p, STAMP) {
            let [x, y, side] = [3, 4, 5].map(|k| stamp.items[0][k]);
            assert!(x + side <= 2048.0 && y + side <= 2048.0);
        }
    }
}

#[test]
fn images_go_to_the_host_once_and_wait_for_their_node() {
    let mut s = Scene::new_on_cpu([W, H], frozen());
    all_shapes(&mut s, 9.0);
    assert_eq!(s.take_new_images(), None);
    let look = ImageLook {
        hide_shape: true,
        ring: 0.0,
        badge: false,
    };
    let mut slots = [-1; 12];
    slots[4] = 5;
    let batch = s.set_node_images(&slots, &[0.0; 12], 7, look).unwrap();
    // Until it has arrived the node keeps its shape.
    assert!(of_kind(&next(&mut s), IMAGE).is_empty());
    s.add_image(batch, 5, &photo(255)).unwrap();
    let shown = of_kind(&next(&mut s), IMAGE);
    assert_eq!((shown.len(), shown[0].items[0][3]), (1, 5.0));
    let new = s.take_new_images().unwrap();
    assert_eq!((new.cells, &new.slots[..]), (Some(3), &[5][..]));
    let side = IMAGE_CELL as usize;
    assert_eq!(new.rgba.len(), side * side * 4);
    let alpha = |x: usize, y: usize| new.rgba[(y * side + x) * 4 + 3];
    assert_eq!((alpha(0, 0), alpha(20, 20)), (0, 255), "cut to a circle");
    assert_eq!(s.take_new_images(), None);
    // Without images again.
    s.set_node_images(&[], &[], 0, look).unwrap();
    assert!(of_kind(&next(&mut s), IMAGE).is_empty());
    assert!(!of_kind(&next(&mut s), CIRCLE).is_empty());
}
