//! Pictures and the look of links in space, found under the pointer.

mod common;

use common::{context, frozen, FORMAT, H, W};
use sociogram_core::links::LinkLook;
use sociogram_core::GraphData;
use sociogram_gpu::{GpuContext, ImageLook};
use sociogram_web::Scene;

/// Two small nodes 60 pixels apart, seen from the front, with one link.
fn linked(ctx: &GpuContext, look: LinkLook) -> Scene {
    let mut s = Scene::new(&ctx.device, &ctx.queue, FORMAT, [W, H], frozen());
    s.set_dimensions(3, 0.0).unwrap();
    s.set_data(GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[-30.0, 0.0], [30.0, 0.0]]),
        depths: Some(vec![0.0; 2]),
        sizes: Some(vec![2.0; 2]),
        ..Default::default()
    })
    .unwrap();
    s.set_link_look(look).unwrap();
    s.set_orbit(0.0, 0.0, 0.0).unwrap();
    s.set_zoom(1.0, 0.0).unwrap();
    s
}

#[test]
fn a_curved_link_is_found_where_it_is_drawn_from_every_side() {
    let Some(ctx) = context() else { return };
    let curved = LinkLook {
        curved: true,
        ..Default::default()
    };
    for yaw in [0.0, 0.7, 2.8] {
        let mut s = linked(&ctx, curved);
        s.set_orbit(yaw, 0.3, 0.0).unwrap();
        let [a, b] = [0, 1].map(|i| s.node_screen_position(i).unwrap());
        let middle = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        // The top of the curve, to the left of its direction (y is down).
        let (d, w) = (curved.curve_distance, curved.curve_weight);
        let bend = d * w / (1.0 + w);
        let top = [
            middle[0] + (b[1] - a[1]) * bend,
            middle[1] - (b[0] - a[0]) * bend,
        ];
        assert_eq!(s.pick_link(top[0], top[1]), Some(0), "{yaw}");
        let gap = (top[0] - middle[0]).hypot(top[1] - middle[1]);
        assert!(gap > 10.0, "{yaw}: {gap}");
        assert_eq!(s.pick_link(middle[0], middle[1]), None, "{yaw}");
    }
}

#[test]
fn a_node_is_found_by_the_size_of_its_picture() {
    let Some(ctx) = context() else { return };
    let mut s = linked(&ctx, LinkLook::default());
    let at = s.node_screen_position(1).unwrap();
    let beside = [at[0] + 17.0, at[1]];
    assert_eq!(s.pick(beside[0], beside[1]), None);
    let look = ImageLook::default();
    let of = s.set_node_images(&[-1, 0], &[0.0, 20.0], 1, look).unwrap();
    assert!(s.add_image(of, 0, &[255; 64 * 64 * 4]).unwrap());
    assert_eq!(s.pick(beside[0], beside[1]), Some(1));
    assert!((s.node_screen_radius(1) - 20.0).abs() < 0.5);
}

#[test]
fn a_link_that_grows_with_the_zoom_is_found_as_wide_as_it_is() {
    let Some(ctx) = context() else { return };
    let reach = |scale_with_zoom| {
        let mut s = linked(
            &ctx,
            LinkLook {
                scale_with_zoom,
                ..Default::default()
            },
        );
        s.style_link_widths(0, &[], [f32::NAN, f32::NAN], Some(10.0))
            .unwrap();
        s.set_zoom(4.0, 0.0).unwrap();
        let [a, b] = [0, 1].map(|i| s.node_screen_position(i).unwrap());
        let middle = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        let hit = (0..60).take_while(|&d| s.pick_link(middle[0], middle[1] + d as f32).is_some());
        hit.count() as i32
    };
    // 10 pixels wide, or twice that at zoom 4: 5 more on either side.
    let (fixed, grown) = (reach(false), reach(true));
    assert!(
        fixed > 0 && (grown - fixed - 5).abs() <= 1,
        "{fixed} {grown}"
    );
}
