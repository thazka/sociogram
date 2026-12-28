// Nodes and links in space. The instances, the flags and the look of links are
// those of `shader.wgsl`; the camera and the depth are what is different.
//
// The order of a frame: the inside of bright nodes, which hides what is behind
// it; the links; then everything about nodes that is not opaque (soft edges,
// tiny nodes and greyed out ones). So nodes too small to have an inside stay
// visible among many links, and links only cover the nodes they are in front of.

struct Camera {
    right: vec4<f32>,  // direction, distance from the eye to the screen in pixels
    up: vec4<f32>,     // direction, distance from the eye to the target
    back: vec4<f32>,   // direction, what is nearer than this is not drawn
    target_: vec4<f32>, // the target, how much of the depth there is (0 flat, 1 all)
    view: vec4<f32>,   // width, height, pixel scale, node radius in pixels per size
    links: vec4<f32>,  // link fade range in pixels (0, 0 = off), link opacity, 0
    haze: vec4<f32>,   // where the haze starts and is thickest, how thick, 1 for spheres
    background: vec4<f32>,
};
@group(0) @binding(0) var<uniform> cam: Camera;
@group(1) @binding(0) var<storage, read> positions: array<vec4<f32>>;
@group(2) @binding(0) var<storage, read> node_flags: array<u32>;
@group(2) @binding(1) var<storage, read> link_flags: array<u32>;
// As in `shader.wgsl`: nodes dimmed, their alpha, the alpha of links, links dimmed.
struct Dim { v: vec4<f32> };
@group(2) @binding(2) var<uniform> dim: Dim;
// As in `shader.wgsl`.
struct Look { a: vec4<f32>, b: vec4<f32>, c: vec4<f32> };
@group(2) @binding(3) var<uniform> look: Look;

var<private> CORNERS: array<vec2<f32>, 6> = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0));

const NOWHERE: vec4<f32> = vec4<f32>(2.0, 2.0, 2.0, 1.0);

// Seen from the camera: right, up and away from it.
fn seen(i: u32) -> vec3<f32> {
    let d = (positions[i].xyz - cam.target_.xyz) * vec3<f32>(1.0, 1.0, cam.target_.w);
    return vec3<f32>(dot(d, cam.right.xyz), dot(d, cam.up.xyz), cam.up.w - dot(d, cam.back.xyz));
}

// 0 in front, up to `haze.z` at the back.
fn haze(away: f32) -> f32 {
    return smoothstep(cam.haze.x, cam.haze.y, away) * cam.haze.z;
}

struct NodeIn {
    @location(0) size: f32,
    @location(1) color: vec4<f32>,
};
struct NodeOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) @interpolate(flat) color: vec4<f32>,
    // How far in, in node radii, the soft edge starts.
    @location(2) @interpolate(flat) inside: f32,
};

fn node(vi: u32, ii: u32, inst: NodeIn, opaque: bool) -> NodeOut {
    var o: NodeOut;
    o.clip = NOWHERE;
    let v = seen(ii);
    if (v.z <= cam.back.w) {
        return o;
    }
    let scale = cam.view.z;
    let radius = max(inst.size * cam.view.w * cam.up.w / v.z, 1.0) * scale;
    var a = inst.color.a;
    if (dim.v.x > 0.5 && node_flags[ii] == 0u) {
        a = a * dim.v.y;
    }
    o.inside = 1.0 - 1.5 / radius;
    let bright = a >= 0.999 && o.inside > 0.0;
    if (opaque && !bright) {
        return o;
    }
    // Nothing of it is drawn with the insides, so all of it is now: a negative
    // number says so, and its size still says where the soft edge starts.
    if (!bright) {
        o.inside = -abs(o.inside);
    }
    o.uv = CORNERS[vi];
    let px = v.xy * cam.right.w / v.z + o.uv * radius;
    // The front of the ball counts, so that links end at its surface.
    let front = max(v.z - radius * v.z / cam.right.w, cam.back.w);
    o.clip = vec4<f32>(px / (cam.view.xy * 0.5), cam.back.w / front, 1.0);
    o.color = vec4<f32>(mix(inst.color.rgb, cam.background.rgb, haze(v.z)), a);
    return o;
}

// Light from the upper left. The middle keeps the colour of the node, so that
// it can be compared with a legend.
fn lit(color: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    if (cam.haze.w < 0.5) {
        return color;
    }
    let normal = vec3<f32>(uv, sqrt(max(1.0 - dot(uv, uv), 0.0)));
    let light = dot(normal, vec3<f32>(-0.36, 0.45, 0.82));
    return color * clamp(0.45 + 0.67 * light, 0.0, 1.0) + vec3<f32>(0.25 * pow(max(light, 0.0), 24.0));
}

@vertex
fn vs_node_inside(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: NodeIn,
) -> NodeOut {
    return node(vi, ii, inst, true);
}

@fragment
fn fs_node_inside(i: NodeOut) -> @location(0) vec4<f32> {
    if (dot(i.uv, i.uv) > i.inside * i.inside) {
        discard;
    }
    return vec4<f32>(lit(i.color.rgb, i.uv), 1.0);
}

@vertex
fn vs_node_edge(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: NodeIn,
) -> NodeOut {
    return node(vi, ii, inst, false);
}

@fragment
fn fs_node_edge(i: NodeOut) -> @location(0) vec4<f32> {
    let d = length(i.uv);
    if (d > 1.0 || d <= i.inside) {
        discard;
    }
    return vec4<f32>(lit(i.color.rgb, i.uv), i.color.a * (1.0 - smoothstep(abs(i.inside), 1.0, d)));
}

struct LinkIn {
    @location(0) src: u32,
    @location(1) dst: u32,
    @location(2) color: vec4<f32>,
    @location(3) width: f32,
    @location(4) style: u32,
};
struct LinkOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec4<f32>,
};

// How strong a link of this length on screen is drawn, haze aside.
fn link_alpha(ii: u32, inst: LinkIn, length_px: f32) -> f32 {
    // A hovered link drawn on top (style bit 8) is not dimmed, nor thinned out.
    if ((inst.style & 8u) != 0u) {
        return inst.color.a;
    }
    var alpha = inst.color.a * look.a.x * cam.links.z;
    if (cam.links.y > 0.0) {
        alpha = alpha * (1.0 - smoothstep(cam.links.x, cam.links.y, length_px));
    }
    if (dim.v.w > 0.5 && link_flags[ii] == 0u) {
        alpha = alpha * dim.v.z;
    }
    return alpha;
}

@vertex
fn vs_link(
    @builtin(vertex_index) vi: u32,
    @builtin(instance_index) ii: u32,
    inst: LinkIn,
) -> LinkOut {
    var o: LinkOut;
    o.clip = NOWHERE;
    var a = seen(inst.src);
    var b = seen(inst.dst);
    let near = cam.back.w;
    if (a.z <= near && b.z <= near) {
        return o;
    }
    // Cut off what is behind the camera.
    if (a.z < near) {
        a = mix(a, b, (near - a.z) / (b.z - a.z));
    } else if (b.z < near) {
        b = mix(b, a, (near - b.z) / (a.z - b.z));
    }
    let pa = a.xy * cam.right.w / a.z;
    let pb = b.xy * cam.right.w / b.z;
    let alpha = link_alpha(ii, inst, length(pb - pa));
    if (alpha < 0.002) {
        return o;
    }
    let c = vec2<f32>(f32(vi & 1u), f32(vi >> 1u)) * 2.0 - 1.0;
    let end = select(a, b, c.x > 0.0);
    let dir = normalize(pb - pa + vec2<f32>(1e-6, 0.0));
    let half_width = max(inst.width * look.a.y * 0.5, 0.5) * cam.view.z;
    let px = select(pa, pb, c.x > 0.0) + vec2<f32>(-dir.y, dir.x) * c.y * half_width;
    o.clip = vec4<f32>(px / (cam.view.xy * 0.5), near / end.z, 1.0);
    o.color = vec4<f32>(inst.color.rgb, alpha * (1.0 - haze(end.z)));
    return o;
}

@fragment
fn fs_link(i: LinkOut) -> @location(0) vec4<f32> {
    return i.color;
}
