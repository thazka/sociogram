struct Camera { view: vec4<f32>, viewport: vec4<f32> };
@group(0) @binding(0) var<uniform> cam: Camera;

// World positions of all nodes, written by the layout (or uploaded by the CPU).
@group(1) @binding(0) var<storage, read> positions: array<vec2<f32>>;

// Selection state. One word per node and per link instance (0 or 1).
// dim.v.x = 1 while nodes are dimmed and dim.v.w = 1 while links are; dim.v.y
// and dim.v.z are the alpha multipliers for dimmed nodes and links.
@group(2) @binding(0) var<storage, read> node_flags: array<u32>;
@group(2) @binding(1) var<storage, read> link_flags: array<u32>;
struct Dim { v: vec4<f32> };
@group(2) @binding(2) var<uniform> dim: Dim;

fn to_ndc(world: vec2<f32>) -> vec2<f32> {
    let px = (world - cam.view.xy) * cam.view.z;
    return px / (cam.viewport.xy * 0.5);
}

var<private> CORNERS: array<vec2<f32>, 6> = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0));

struct NodeIn {
    @location(0) size: f32,
    @location(1) color: vec4<f32>,
};
struct NodeOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
    @location(2) radius_px: f32,
};

@vertex
fn vs_node(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: NodeIn,
) -> NodeOut {
    let c = CORNERS[vi];
    // view.w is the pixel scale of a scaled capture (1 on screen): sizes follow
    // sqrt(zoom) of the unscaled view and then grow with the picture.
    let ps = cam.view.w;
    let radius_px = max(inst.size * sqrt(cam.view.z / ps), 1.0) * ps;
    let ndc = to_ndc(positions[ii]) + c * radius_px / (cam.viewport.xy * 0.5);
    var o: NodeOut;
    o.clip = vec4<f32>(ndc, 0.0, 1.0);
    o.uv = c;
    var a = inst.color.a;
    if (dim.v.x > 0.5 && node_flags[ii] == 0u) {
        a = a * dim.v.y;
    }
    o.color = vec4<f32>(inst.color.rgb, a);
    o.radius_px = radius_px;
    return o;
}

@fragment
fn fs_node(i: NodeOut) -> @location(0) vec4<f32> {
    let d = length(i.uv);
    let edge = 1.5 / i.radius_px;
    let a = 1.0 - smoothstep(1.0 - edge, 1.0, d);
    return vec4<f32>(i.color.rgb, i.color.a * a);
}

// Nodes with a shape other than a circle, or with an image. Plain circles keep
// the cheaper shader above.

// x: shape code, y: image slot (-1 none), z: image radius at zoom 1 (0 = the node size).
@group(2) @binding(5) var<storage, read> node_extra: array<vec4<f32>>;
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

@vertex
fn vs_node_styled(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: NodeIn,
) -> StyledOut {
    let c = CORNERS[vi];
    let extra = node_extra[ii];
    var size = inst.size;
    if (extra.y >= 0.0 && extra.z > 0.0) {
        size = extra.z;
    }
    let ps = cam.view.w;
    let radius_px = max(size * sqrt(cam.view.z / ps), 1.0) * ps;
    var o: StyledOut;
    o.clip = vec4<f32>(to_ndc(positions[ii]) + c * radius_px / (cam.viewport.xy * 0.5), 0.0, 1.0);
    o.uv = c;
    var a = inst.color.a;
    if (dim.v.x > 0.5 && node_flags[ii] == 0u) {
        a = a * dim.v.y;
    }
    o.color = vec4<f32>(inst.color.rgb, a);
    o.radius_px = radius_px;
    o.shape = u32(extra.x);
    o.image = i32(extra.y);
    o.diameter = 2.0 * radius_px / ps;
    return o;
}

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

// Graphs with shapes but no pictures. Kept apart from the picture shader:
// some shader compilers run every branch, and the picture one is much longer.
@fragment
fn fs_node_shape(i: StyledOut) -> @location(0) vec4<f32> {
    if (i.shape == 8u) {
        discard;
    }
    return drawn_shape(i);
}

@fragment
fn fs_node_styled(i: StyledOut) -> @location(0) vec4<f32> {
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

struct LinkIn {
    @location(0) src: u32,
    @location(1) dst: u32,
    @location(2) color: vec4<f32>,
    @location(3) width: f32,
    // Stroke pattern in the low two bits (0 solid, 1 dashed, 2 dotted), 4 = arrow.
    @location(4) style: u32,
};
struct LinkOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec4<f32>,
    // Distance along the link in pixels, measured on the straight line (on a
    // curve the dashes are only about evenly spaced).
    @location(1) along: f32,
    @location(2) @interpolate(flat) pattern: u32,
    @location(3) @interpolate(flat) dash: vec2<f32>,
    @location(4) @interpolate(flat) half_width: f32,
};

// a: opacity, width scale, dash length, dash gap
// b: curve distance, curve weight, segments, arrow scale
// c: curved, scale with zoom, gradient, unused
struct Look { a: vec4<f32>, b: vec4<f32>, c: vec4<f32> };
@group(2) @binding(3) var<uniform> look: Look;
// The node instances: size, r, g, b, a for every node.
@group(2) @binding(4) var<storage, read> node_data: array<f32>;

fn node_color(i: u32) -> vec3<f32> {
    let o = i * 5u + 1u;
    return vec3<f32>(node_data[o], node_data[o + 1u], node_data[o + 2u]);
}

// The same curve as `sociogram_core::links`: a rational quadratic Bezier whose
// control point is off the middle of the link, to the left of its direction.
fn curve(pa: vec2<f32>, pb: vec2<f32>, t: f32) -> vec2<f32> {
    if (look.c.x < 0.5) {
        return mix(pa, pb, t);
    }
    let d = pb - pa;
    let control = (pa + pb) * 0.5 + vec2<f32>(-d.y, d.x) * look.b.x;
    let u = 1.0 - t;
    let ka = u * u;
    let kc = 2.0 * u * t * look.b.y;
    let kb = t * t;
    return (ka * pa + kc * control + kb * pb) / (ka + kc + kb);
}

fn tangent(pa: vec2<f32>, pb: vec2<f32>, t: f32) -> vec2<f32> {
    if (look.c.x < 0.5) {
        return normalize(pb - pa + vec2<f32>(1e-6, 0.0));
    }
    let e = 0.01;
    return normalize(curve(pa, pb, min(t + e, 1.0)) - curve(pa, pb, max(t - e, 0.0)) + vec2<f32>(1e-6, 0.0));
}

fn outside() -> LinkOut {
    var o: LinkOut;
    o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return o;
}

// Links with nothing special about them: straight, solid, no arrow, default
// look. They are most links of most graphs, so they keep the cheapest shader
// (no extra outputs and no `discard`). The renderer picks it.
struct PlainOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec4<f32>,
};

// 1 for a link shorter than the fade range on screen, 0 for one that is not drawn.
// Long links cost the most to draw (fill rate) and add the least to the picture.
// viewport.z/w hold the fade range in pixels (0/0 = off).
fn fade(length_px: f32) -> f32 {
    if (cam.viewport.w > 0.0) {
        return 1.0 - smoothstep(cam.viewport.z, cam.viewport.w, length_px);
    }
    return 1.0;
}

@vertex
fn vs_link_plain(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: LinkIn,
) -> PlainOut {
    // Drawn as a strip: four corners instead of six.
    let c = vec2<f32>(f32(vi & 1u), f32(vi >> 1u)) * 2.0 - 1.0;
    let pa = (positions[inst.src] - cam.view.xy) * cam.view.z;
    let pb = (positions[inst.dst] - cam.view.xy) * cam.view.z;
    var o: PlainOut;
    let visibility = fade(length(pb - pa));
    if (visibility <= 0.0) {
        // Outside the clip volume, so it is never rasterized.
        o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        return o;
    }
    let dir = normalize(pb - pa + vec2<f32>(1e-6, 0.0));
    let half_w = max(inst.width * 0.5, 0.5) * cam.view.w;
    let px = mix(pa, pb, c.x * 0.5 + 0.5) + vec2<f32>(-dir.y, dir.x) * c.y * half_w;
    o.clip = vec4<f32>(px / (cam.viewport.xy * 0.5), 0.0, 1.0);
    var shade = 1.0;
    if (dim.v.w > 0.5 && link_flags[ii] == 0u) {
        shade = dim.v.z;
    }
    o.color = vec4<f32>(inst.color.rgb, inst.color.a * visibility * shade);
    return o;
}

@fragment
fn fs_link_plain(i: PlainOut) -> @location(0) vec4<f32> {
    return i.color;
}

@vertex
fn vs_link(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: LinkIn,
) -> LinkOut {
    let ps = cam.view.w;
    let pa = (positions[inst.src] - cam.view.xy) * cam.view.z;
    let pb = (positions[inst.dst] - cam.view.xy) * cam.view.z;
    let length_px = length(pb - pa);
    let visibility = fade(length_px);
    if (visibility <= 0.0) {
        return outside();
    }
    var width_factor = look.a.y;
    var dash_unit = ps;
    if (look.c.y > 0.5) {
        // Widths grow like node sizes; dashes are measured in world units.
        width_factor = width_factor * sqrt(cam.view.z / ps);
        dash_unit = cam.view.z;
    }
    let half_w = max(inst.width * width_factor * 0.5, 0.5) * ps;

    let segments = u32(look.b.z);
    let body = 6u * segments;
    var px: vec2<f32>;
    var at: f32;
    var pattern = inst.style & 3u;
    if (vi < body) {
        let c = CORNERS[vi % 6u];
        at = (f32(vi / 6u) + c.x * 0.5 + 0.5) / f32(segments);
        let dir = tangent(pa, pb, at);
        px = curve(pa, pb, at) + vec2<f32>(-dir.y, dir.x) * c.y * half_w;
    } else {
        // An arrow in the middle of the link, pointing at the target.
        if ((inst.style & 4u) == 0u) {
            return outside();
        }
        at = 0.5;
        pattern = 0u;
        let dir = tangent(pa, pb, at);
        let n = vec2<f32>(-dir.y, dir.x);
        let size = max(half_w * 8.0, 12.0 * ps) * look.b.w;
        let mid = curve(pa, pb, at);
        let k = vi - body;
        if (k == 0u) {
            px = mid + dir * size * 0.6;
        } else if (k == 1u) {
            px = mid - dir * size * 0.4 + n * size * 0.45;
        } else {
            px = mid - dir * size * 0.4 - n * size * 0.45;
        }
    }

    var o: LinkOut;
    o.clip = vec4<f32>(px / (cam.viewport.xy * 0.5), 0.0, 1.0);
    var shade = 1.0;
    // A hovered link drawn on top (style bit 8) is not dimmed with the others.
    if (dim.v.w > 0.5 && link_flags[ii] == 0u && (inst.style & 8u) == 0u) {
        shade = dim.v.z;
    }
    var rgb = inst.color.rgb;
    if (look.c.z > 0.5) {
        rgb = mix(node_color(inst.src), node_color(inst.dst), at);
    }
    o.color = vec4<f32>(rgb, inst.color.a * look.a.x * visibility * shade);
    o.along = at * length_px;
    o.pattern = pattern;
    o.dash = vec2<f32>(look.a.z, look.a.w) * dash_unit;
    o.half_width = half_w;
    return o;
}

@fragment
fn fs_link(i: LinkOut) -> @location(0) vec4<f32> {
    if (i.pattern != 0u) {
        // Dashes are `dash.x` long; dots are as long as the link is wide.
        var on = i.dash.x;
        if (i.pattern == 2u) {
            on = 2.0 * i.half_width;
        }
        let period = on + i.dash.y;
        if (i.along - floor(i.along / period) * period > on) {
            discard;
        }
    }
    return i.color;
}
