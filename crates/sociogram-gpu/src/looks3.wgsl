// Nodes with shapes and pictures, and links with a look, in space. Comes after
// `shader3.wgsl` and `shapes.wgsl`, in a module of its own that is only made
// when a graph needs it.

// The node instances: size, r, g, b, a for every node.
@group(2) @binding(4) var<storage, read> node_data: array<f32>;
// As in `shader.wgsl`: shape, image slot, image radius.
@group(2) @binding(5) var<storage, read> node_extra: array<vec4<f32>>;

struct LookOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) @interpolate(flat) color: vec4<f32>,
    @location(2) @interpolate(flat) radius_px: f32,
    @location(3) @interpolate(flat) shape: u32,
    @location(4) @interpolate(flat) image: i32,
    @location(5) @interpolate(flat) diameter: f32,
    @location(6) @interpolate(flat) haze: f32,
};

// Shapes and pictures always face the camera.
fn look_node(vi: u32, ii: u32, inst: NodeIn, opaque: bool) -> LookOut {
    var o: LookOut;
    o.clip = NOWHERE;
    let v = seen(ii);
    if (v.z <= cam.back.w) {
        return o;
    }
    let extra = node_extra[ii];
    var size = inst.size;
    if (extra.y >= 0.0 && extra.z > 0.0) {
        size = extra.z;
    }
    let radius = max(size * cam.view.w * cam.up.w / v.z, 1.0) * cam.view.z;
    var a = inst.color.a;
    if (dim.v.x > 0.5 && node_flags[ii] == 0u) {
        a = a * dim.v.y;
    }
    if (opaque && a < 0.999) {
        return o;
    }
    o.uv = CORNERS[vi];
    let px = v.xy * cam.right.w / v.z + o.uv * radius;
    let front = max(v.z - radius * v.z / cam.right.w, cam.back.w);
    o.clip = vec4<f32>(px / (cam.view.xy * 0.5), cam.back.w / front, 1.0);
    o.color = vec4<f32>(inst.color.rgb, a);
    o.radius_px = radius;
    o.shape = u32(extra.x);
    o.image = i32(extra.y);
    o.diameter = 2.0 * radius / cam.view.z;
    o.haze = haze(v.z);
    return o;
}

// The colour, and how much of the pixel is covered.
fn look_color(i: LookOut) -> vec4<f32> {
    var s: StyledOut;
    s.uv = i.uv;
    s.color = vec4<f32>(i.color.rgb, 1.0);
    s.radius_px = i.radius_px;
    s.shape = i.shape;
    s.image = i.image;
    s.diameter = i.diameter;
    // A plain node next to them is a sphere, as it is without them.
    if (i.shape == 0u && (i.image < 0 || i.diameter < 14.0)) {
        s.color = vec4<f32>(lit(i.color.rgb, i.uv), 1.0);
    }
    let c = drawn_picture(s);
    return vec4<f32>(mix(c.rgb, cam.background.rgb, i.haze), c.a);
}

@vertex
fn vs_look_inside(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: NodeIn,
) -> LookOut {
    return look_node(vi, ii, inst, true);
}

@fragment
fn fs_look_inside(i: LookOut) -> @location(0) vec4<f32> {
    let c = look_color(i);
    if (c.a < 0.999) {
        discard;
    }
    return vec4<f32>(c.rgb, 1.0);
}

@vertex
fn vs_look_edge(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: NodeIn,
) -> LookOut {
    return look_node(vi, ii, inst, false);
}

@fragment
fn fs_look_edge(i: LookOut) -> @location(0) vec4<f32> {
    let c = look_color(i);
    // The rest of a bright node was drawn with the insides.
    if (c.a <= 0.0 || (c.a >= 0.999 && i.color.a >= 0.999)) {
        discard;
    }
    return vec4<f32>(c.rgb, c.a * i.color.a);
}

struct LookLinkOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec4<f32>,
    // Distance along the straight line on screen, in pixels.
    @location(1) along: f32,
    @location(2) @interpolate(flat) pattern: u32,
    @location(3) @interpolate(flat) dash: vec2<f32>,
    @location(4) @interpolate(flat) half_width: f32,
};

fn node_color(i: u32) -> vec3<f32> {
    let o = i * 5u + 1u;
    return vec3<f32>(node_data[o], node_data[o + 1u], node_data[o + 2u]);
}

// The curve of `sociogram_core::links`, bent on screen: so it shows from every
// side, and the pointer finds links in space like those in the plane.
fn curve(pa: vec2<f32>, pb: vec2<f32>, t: f32) -> vec2<f32> {
    if (look.c.x < 0.5) {
        return mix(pa, pb, t);
    }
    let d = pb - pa;
    let control = (pa + pb) * 0.5 + vec2<f32>(-d.y, d.x) * look.b.x;
    let u = 1.0 - t;
    let k = vec3<f32>(u * u, 2.0 * u * t * look.b.y, t * t);
    return (k.x * pa + k.y * control + k.z * pb) / (k.x + k.y + k.z);
}

fn tangent(pa: vec2<f32>, pb: vec2<f32>, t: f32) -> vec2<f32> {
    let step = curve(pa, pb, min(t + 0.01, 1.0)) - curve(pa, pb, max(t - 0.01, 0.0));
    return normalize(step + vec2<f32>(1e-6, 0.0));
}

struct Ends {
    pa: vec2<f32>,
    pb: vec2<f32>,
    // One over the distance from the eye, which is linear on screen.
    near: vec2<f32>,
    length_px: f32,
    // 0 for a link that is not drawn.
    alpha: f32,
};

fn ends(ii: u32, inst: LinkIn) -> Ends {
    var o: Ends;
    var a = seen(inst.src);
    var b = seen(inst.dst);
    let near = cam.back.w;
    if (a.z <= near && b.z <= near) {
        return o;
    }
    if (a.z < near) {
        a = mix(a, b, (near - a.z) / (b.z - a.z));
    } else if (b.z < near) {
        b = mix(b, a, (near - b.z) / (a.z - b.z));
    }
    o.pa = a.xy * cam.right.w / a.z;
    o.pb = b.xy * cam.right.w / b.z;
    o.near = vec2<f32>(1.0 / a.z, 1.0 / b.z);
    o.length_px = length(o.pb - o.pa);
    o.alpha = link_alpha(ii, inst, o.length_px);
    return o;
}

fn link_color(e: Ends, inst: LinkIn, t: f32) -> vec4<f32> {
    var rgb = inst.color.rgb;
    if (look.c.z > 0.5) {
        rgb = mix(node_color(inst.src), node_color(inst.dst), t);
    }
    return vec4<f32>(rgb, e.alpha * (1.0 - haze(1.0 / mix(e.near.x, e.near.y, t))));
}

// Half the width there. Widths that grow with the zoom do so like nodes.
fn half_width(e: Ends, inst: LinkIn, t: f32) -> f32 {
    var width = inst.width * look.a.y;
    if (look.c.y > 0.5) {
        width = width * cam.view.w * cam.up.w * mix(e.near.x, e.near.y, t);
    }
    return max(width * 0.5, 0.5) * cam.view.z;
}

fn link_clip(e: Ends, px: vec2<f32>, t: f32) -> vec4<f32> {
    return vec4<f32>(px / (cam.view.xy * 0.5), cam.back.w * mix(e.near.x, e.near.y, t), 1.0);
}

// A strip along the link: two corners at every joint.
@vertex
fn vs_look_link(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: LinkIn,
) -> LookLinkOut {
    var o: LookLinkOut;
    o.clip = NOWHERE;
    let e = ends(ii, inst);
    if (e.alpha < 0.002) {
        return o;
    }
    let t = f32(vi >> 1u) / look.b.z;
    let side = f32(vi & 1u) * 2.0 - 1.0;
    let dir = tangent(e.pa, e.pb, t);
    o.half_width = half_width(e, inst, t);
    let px = curve(e.pa, e.pb, t) + vec2<f32>(-dir.y, dir.x) * side * o.half_width;
    o.clip = link_clip(e, px, t);
    o.color = link_color(e, inst, t);
    o.along = t * e.length_px;
    o.pattern = inst.style & 3u;
    var unit = cam.view.z;
    if (look.c.y > 0.5) {
        // Dashes are measured in world units.
        unit = cam.right.w * 0.5 * (e.near.x + e.near.y);
    }
    o.dash = vec2<f32>(look.a.z, look.a.w) * unit;
    return o;
}

@fragment
fn fs_look_link(i: LookLinkOut) -> @location(0) vec4<f32> {
    if (i.pattern != 0u) {
        // Dashes are `dash.x` long; dots are as long as the link is wide.
        let on = select(i.dash.x, 2.0 * i.half_width, i.pattern == 2u);
        let period = on + i.dash.y;
        if (i.along - floor(i.along / period) * period > on) {
            discard;
        }
    }
    return i.color;
}

// An arrow in the middle of the link, pointing at the target. On a link that is
// hardly longer than the arrow it would only hide the nodes, so it fades.
@vertex
fn vs_look_arrow(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: LinkIn,
) -> LinkOut {
    var o: LinkOut;
    o.clip = NOWHERE;
    if ((inst.style & 4u) == 0u) {
        return o;
    }
    let e = ends(ii, inst);
    let size = max(half_width(e, inst, 0.5) * 8.0, 12.0 * cam.view.z) * look.b.w;
    let room = smoothstep(size, 1.5 * size, e.length_px);
    if (e.alpha * room < 0.002) {
        return o;
    }
    let dir = tangent(e.pa, e.pb, 0.5);
    var corner = dir * 0.6;
    if (vi > 0u) {
        corner = dir * -0.4 + vec2<f32>(-dir.y, dir.x) * select(-0.45, 0.45, vi == 1u);
    }
    o.clip = link_clip(e, curve(e.pa, e.pb, 0.5) + corner * size, 0.5);
    o.color = link_color(e, inst, 0.5);
    o.color.a = o.color.a * room;
    return o;
}
