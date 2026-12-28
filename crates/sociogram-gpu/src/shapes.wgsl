// How a node with a shape or a picture is coloured, in the plane and in space.
// Put after `shader.wgsl` and before `looks3.wgsl`.

@group(2) @binding(6) var atlas: texture_2d<f32>;
@group(2) @binding(7) var atlas_sampler: sampler;
// x: image ring (fraction of the radius), y: corner badge, z: hide the shape behind images, w: atlas cells per side.
struct ImageLook { v: vec4<f32> };
@group(2) @binding(8) var<uniform> images: ImageLook;

struct StyledOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
    @location(2) @interpolate(flat) radius_px: f32,
    @location(3) @interpolate(flat) shape: u32,
    @location(4) @interpolate(flat) image: i32,
    // Diameter in logical pixels: icons and images need some room to be read.
    @location(5) @interpolate(flat) diameter: f32,
};

// Signed distances in node space: the node spans -1 to 1, y up.
fn box_sd(p: vec2<f32>, x0: f32, x1: f32, y0: f32, y1: f32) -> f32 {
    let q = abs(p - vec2<f32>(x0 + x1, y0 + y1) * 0.5) - vec2<f32>(x1 - x0, y1 - y0) * 0.5;
    return length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0);
}

// A regular polygon with a corner at the top.
fn polygon_sd(p: vec2<f32>, corners: f32) -> f32 {
    let step = 6.2831853 / corners;
    let a = atan2(p.x, p.y);
    let nearest = floor(a / step) * step + step * 0.5;
    return cos(nearest - a) * length(p) - cos(step * 0.5);
}

fn shape_sd(shape: u32, p: vec2<f32>) -> f32 {
    switch shape {
        case 1u: { return box_sd(p, -0.82, 0.82, -0.82, 0.82); }
        case 2u: { return polygon_sd(p + vec2<f32>(0.0, 0.12), 3.0); }
        case 3u: { return (abs(p.x) + abs(p.y) - 1.0) * 0.7071; }
        case 4u: { return polygon_sd(p, 5.0); }
        case 5u: { return polygon_sd(p, 6.0); }
        case 6u: {
            let step = 6.2831853 / 5.0;
            let tip = abs(fract(atan2(p.x, p.y) / step) - 0.5) * 2.0;
            return (length(p) - mix(0.46, 1.0, tip * tip)) * 0.7;
        }
        case 7u: { return min(box_sd(p, -0.95, 0.95, -0.32, 0.32), box_sd(p, -0.32, 0.32, -0.95, 0.95)); }
        // Circle, and the circles behind the icons.
        default: { return length(p) - 1.0; }
    }
}

// The icons of person, organization and media.
fn icon_sd(shape: u32, p: vec2<f32>) -> f32 {
    if (shape == 9u) {
        let head = length(p - vec2<f32>(0.0, 0.265)) - 0.265;
        let q = vec2<f32>(p.x / 0.515, (p.y + 0.51) / 0.45);
        let shoulders = max((length(q) - 1.0) * 0.45, -0.51 - p.y);
        return min(head, shoulders);
    }
    // Few, thick parts: the icons are often only a dozen pixels wide.
    if (shape == 10u) {
        var gaps = min(box_sd(p, -0.28, 0.0, 0.17, 0.29), box_sd(p, -0.28, 0.0, -0.07, 0.05));
        gaps = min(gaps, box_sd(p, -0.22, -0.06, -0.5, -0.23));
        let main = max(box_sd(p, -0.42, 0.14, -0.48, 0.48), -gaps);
        return min(main, box_sd(p, 0.22, 0.46, -0.48, 0.14));
    }
    var lines = min(box_sd(p, -0.32, 0.32, 0.13, 0.23), box_sd(p, -0.32, 0.32, -0.05, 0.05));
    lines = min(lines, box_sd(p, -0.32, 0.08, -0.23, -0.13));
    return max(box_sd(p, -0.48, 0.48, -0.4, 0.4), -lines);
}

// Like `coverage`, but with the soft edge centred on the outline, so thin parts
// of an icon do not shrink.
fn ink_coverage(distance: f32, edge: f32) -> f32 {
    return 1.0 - smoothstep(-0.5 * edge, 0.5 * edge, distance);
}

fn coverage(distance: f32, edge: f32) -> f32 {
    return 1.0 - smoothstep(-edge, 0.0, distance);
}

// White on most colours, dark on very light ones.
fn ink(color: vec3<f32>) -> vec3<f32> {
    if (dot(color, vec3<f32>(0.299, 0.587, 0.114)) > 0.74) {
        return vec3<f32>(0.07, 0.09, 0.12);
    }
    return vec3<f32>(1.0, 1.0, 1.0);
}

// A shape, with its icon for typed nodes that are large enough.
fn drawn_shape(i: StyledOut) -> vec4<f32> {
    let p = i.uv;
    let edge = 1.5 / i.radius_px;
    var rgb = i.color.rgb;
    let alpha = coverage(shape_sd(i.shape, p), edge);
    if (i.shape >= 9u && i.shape <= 11u && i.diameter >= 14.0) {
        rgb = mix(rgb, ink(rgb), ink_coverage(icon_sd(i.shape, p), edge));
    }
    return vec4<f32>(rgb, i.color.a * alpha);
}

// A shape with its picture, or without one while it is too small on screen.
fn drawn_picture(i: StyledOut) -> vec4<f32> {
    let p = i.uv;
    let edge = 1.5 / i.radius_px;
    var rgb = i.color.rgb;
    var alpha: f32;
    let typed = i.shape >= 9u && i.shape <= 11u;
    if (i.image >= 0 && i.diameter >= 14.0) {
        let hide = images.v.z > 0.5;
        var ring = images.v.x;
        if (ring > 0.0) {
            ring = max(ring, 4.0 / i.diameter);
        }
        var inner = 1.0 - ring;
        var outer = coverage(length(p) - 1.0, edge);
        if (!hide) {
            // The shape stays visible around a smaller picture.
            inner = 0.68;
            outer = coverage(shape_sd(i.shape, p), edge);
            if (i.shape == 8u) {
                outer = 0.0;
            }
        }
        let picture = coverage(length(p) - inner, edge);
        let q = p / max(inner, 0.01);
        let cells = images.v.w;
        let slot = f32(i.image);
        let cell = vec2<f32>(slot % cells, floor(slot / cells));
        // Half a texel in from the border, so neighbours in the atlas do not bleed in.
        let at = clamp(vec2<f32>(q.x, -q.y) * 0.5 + 0.5, vec2<f32>(0.5 / 64.0), vec2<f32>(63.5 / 64.0));
        let texel = textureSampleLevel(atlas, atlas_sampler, (cell + at) / cells, 0.0);
        rgb = mix(rgb, mix(rgb, texel.rgb, texel.a), picture);
        alpha = max(outer, picture);
        if (typed && images.v.y > 0.5 && i.diameter >= 32.0) {
            let b = p - vec2<f32>(0.62, -0.62);
            let rim = coverage(length(b) - 0.38, edge);
            rgb = mix(rgb, vec3<f32>(0.05, 0.06, 0.09), rim);
            rgb = mix(rgb, i.color.rgb, coverage(length(b) - 0.32, edge));
            rgb = mix(rgb, ink(i.color.rgb), ink_coverage(icon_sd(i.shape, b / 0.34) * 0.34, edge));
            alpha = max(alpha, rim);
        }
    } else {
        if (i.shape == 8u) {
            discard;
        }
        return drawn_shape(i);
    }
    return vec4<f32>(rgb, i.color.a * alpha);
}
