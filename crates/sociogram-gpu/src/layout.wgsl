struct Params {
    counts: vec4<u32>, // node_count, grid_dim, held_index (0xFFFFFFFF = none), held_only
    a: vec4<f32>,      // gravity, repulsion, link_spring, link_distance
    b: vec4<f32>,      // friction, alpha, space_half, center
    held: vec4<f32>,   // held x, held y, 0, 0
    c: vec4<f32>,      // cluster strength, cluster count, 0, 0
    d: vec4<u32>,      // number of grid cells (the cluster sums follow them), 0, 0, 0
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> pos_in: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> pos_out: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read_write> vel: array<vec2<f32>>;
// The adjacency in one buffer (the limit on storage buffers is tight): the
// node_count + 1 row offsets, then all neighbours back to back.
@group(0) @binding(4) var<storage, read> csr: array<u32>;
// One word per node, 1 = pinned. Pinned nodes ignore the forces but still
// take part in the grid sums, so others are pushed and pulled by them.
@group(0) @binding(5) var<storage, read> pinned: array<u32>;
// One word per node: its cluster, or 0xFFFFFFFF for none. Per cluster: the
// place it is pulled to (x, y, 1 when fixed by the host, else the centre of mass).
@group(0) @binding(6) var<storage, read> cluster_ids: array<u32>;
@group(0) @binding(7) var<storage, read> cluster_targets: array<vec4<f32>>;

// Hierarchical grid, finest level first, one vec4<i32> per cell:
// (count, sum_x, sum_y, unused), the sums in fixed point (FIXED_SCALE)
// relative to the cell origin. The same buffer is bound twice: as atomics for
// the accumulate pass and as plain read-only data for the step pass. The passes
// run separately, so the usages never overlap, and both can use group 1: Firefox
// takes no pipeline that leaves out a group.
@group(1) @binding(0) var<storage, read_write> cells_acc: array<atomic<i32>>;
@group(1) @binding(0) var<storage, read> cells: array<vec4<i32>>;
// The sums per cluster come after the grid cells, in the same buffer and in
// the same form: (count, sum_x, sum_y, unused). They are sums of the positions
// as fractions of the layout space, in fixed point (CLUSTER_SCALE).

// A coordinate becomes 0 to 2 * CLUSTER_SCALE; half a million nodes still fit in an i32.
const CLUSTER_SCALE: f32 = 1024.0;
const NO_CLUSTER: u32 = 0xFFFFFFFFu;

const FIXED_SCALE: f32 = 4096.0;
const MIN_DIST2: f32 = 1.0;

struct Loc0 {
    c0: vec2<i32>, // finest cell coordinates
    u0: vec2<f32>, // continuous coordinates in finest-cell units
};

fn locate0(p: vec2<f32>) -> Loc0 {
    let g = f32(params.counts.y);
    let half = params.b.z;
    let cell_size = 2.0 * half / g;
    var l: Loc0;
    l.u0 = (p + vec2<f32>(half)) / cell_size;
    l.c0 = vec2<i32>(clamp(floor(l.u0), vec2<f32>(0.0), vec2<f32>(g - 1.0)));
    return l;
}

// Coarse cell coordinates come from shifting the finest ones, never from
// floats, so a node is always in exactly the cell the traversal expects.
fn level_fixed(l: Loc0, level: u32) -> vec2<i32> {
    let scale = f32(1u << level);
    let c = vec2<f32>(f32(l.c0.x >> level), f32(l.c0.y >> level));
    let f = clamp(l.u0 / scale - c, vec2<f32>(0.0), vec2<f32>(1.0));
    return vec2<i32>(f * FIXED_SCALE);
}

@compute @workgroup_size(64)
fn accumulate(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x) {
        return;
    }
    let g = params.counts.y;
    let levels = countTrailingZeros(g) - 1u;
    let l = locate0(pos_in[i]);
    var start = 0u;
    for (var level = 0u; level < levels; level = level + 1u) {
        let d = g >> level;
        let cx = u32(l.c0.x >> level);
        let cy = u32(l.c0.y >> level);
        let fixed = level_fixed(l, level);
        let base = (start + cy * d + cx) * 4u;
        atomicAdd(&cells_acc[base], 1);
        atomicAdd(&cells_acc[base + 1u], fixed.x);
        atomicAdd(&cells_acc[base + 2u], fixed.y);
        start = start + d * d;
    }
    let cluster = cluster_ids[i];
    if (params.c.x > 0.0 && cluster < u32(params.c.y)) {
        let q = vec2<i32>((pos_in[i] / params.b.z + vec2<f32>(1.0)) * CLUSTER_SCALE);
        let at = (params.d.x + cluster) * 4u;
        atomicAdd(&cells_acc[at], 1);
        atomicAdd(&cells_acc[at + 1u], q.x);
        atomicAdd(&cells_acc[at + 2u], q.y);
    }
}

// Centre of mass of all nodes, from the coarsest grid level (the last
// 4 x 4 block of cells), which already holds counts and position sums.
fn centre_of_mass(g: u32, half: f32) -> vec2<f32> {
    let levels = countTrailingZeros(g) - 1u;
    var start = 0u;
    for (var level = 0u; level + 1u < levels; level = level + 1u) {
        let side = g >> level;
        start = start + side * side;
    }
    let d = g >> (levels - 1u);
    let cell_size = 2.0 * half / f32(d);
    var sum = vec2<f32>(0.0);
    for (var y = 0u; y < d; y = y + 1u) {
        for (var x = 0u; x < d; x = x + 1u) {
            let cell = cells[start + y * d + x];
            if (cell.x == 0) {
                continue;
            }
            let fc = f32(cell.x) * FIXED_SCALE;
            // Half a fixed-point unit per node undoes the truncation bias of the sums
            // (without it the centre force drags the whole graph along).
            let bias = 0.5 * f32(cell.x);
            let p = vec2<f32>(
                f32(x) + (f32(cell.y) + bias) / fc,
                f32(y) + (f32(cell.z) + bias) / fc,
            ) * cell_size - vec2<f32>(half);
            sum = sum + p * f32(cell.x);
        }
    }
    return sum / f32(params.counts.x);
}

@compute @workgroup_size(64)
fn step(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x) {
        return;
    }
    // A held node follows the pointer; a pinned node stays where it is. Both
    // have no velocity, and both still count in `accumulate`.
    if (i == params.counts.z) {
        let half_space = params.b.z;
        pos_out[i] = clamp(params.held.xy, vec2<f32>(-half_space), vec2<f32>(half_space));
        vel[i] = vec2<f32>(0.0);
        return;
    }
    // Held-only mode: every other node stays where it is and keeps its velocity.
    if (params.counts.w != 0u) {
        pos_out[i] = pos_in[i];
        return;
    }
    if (pinned[i] != 0u) {
        pos_out[i] = pos_in[i];
        vel[i] = vec2<f32>(0.0);
        return;
    }
    let g = params.counts.y;
    let half = params.b.z;
    let alpha = params.b.y;
    let gravity = params.a.x;
    let repulsion = params.a.y;
    let spring = params.a.z;
    let link_distance = params.a.w;
    let friction = params.b.x;

    let p = pos_in[i];
    let own = locate0(p);
    let own_fixed = level_fixed(own, 0u);
    var v = vel[i];

    if (repulsion != 0.0) {
        let levels = countTrailingZeros(g) - 1u;
        var start = 0u;
        for (var level = 0u; level < levels; level = level + 1u) {
            let d = i32(g >> level);
            let cx = own.c0.x >> level;
            let cy = own.c0.y >> level;
            let top = level == levels - 1u;
            var x_lo = 0;
            var x_hi = d - 1;
            var y_lo = 0;
            var y_hi = d - 1;
            if (!top) {
                let px = cx >> 1u;
                let py = cy >> 1u;
                x_lo = max(2 * (px - 1), 0);
                x_hi = min(2 * (px + 1) + 1, d - 1);
                y_lo = max(2 * (py - 1), 0);
                y_hi = min(2 * (py + 1) + 1, d - 1);
            }
            let cell_size = 2.0 * half / f32(d);
            for (var y = y_lo; y <= y_hi; y = y + 1) {
                for (var x = x_lo; x <= x_hi; x = x + 1) {
                    let near = abs(x - cx) <= 1 && abs(y - cy) <= 1;
                    if (near && level != 0u) {
                        continue;
                    }
                    let cell = cells[start + u32(y * d + x)];
                    var cnt = cell.x;
                    if (cnt == 0) {
                        continue;
                    }
                    var sx = cell.y;
                    var sy = cell.z;
                    if (level == 0u && x == own.c0.x && y == own.c0.y) {
                        cnt = cnt - 1;
                        sx = sx - own_fixed.x;
                        sy = sy - own_fixed.y;
                        if (cnt == 0) {
                            continue;
                        }
                    }
                    let fc = f32(cnt) * FIXED_SCALE;
                    let com = vec2<f32>(f32(x) + f32(sx) / fc, f32(y) + f32(sy) / fc) * cell_size
                        - vec2<f32>(half);
                    let dv = p - com;
                    let d2 = dot(dv, dv);
                    if (d2 < 1e-6) {
                        continue;
                    }
                    v = v + dv * (repulsion * alpha * f32(cnt) / max(d2, MIN_DIST2));
                }
            }
            start = start + u32(d * d);
        }
    }

    let first = params.counts.x + 1u;
    for (var k = csr[i]; k < csr[i + 1u]; k = k + 1u) {
        let q = pos_in[csr[first + k]];
        let dq = q - p;
        let dist = max(sqrt(dot(dq, dq)), 1e-3);
        let kk = (dist - link_distance) / dist * spring * alpha * 0.5;
        v = v + dq * kk;
    }

    v = v - p * gravity * alpha;
    let cluster = cluster_ids[i];
    if (params.c.x > 0.0 && cluster < u32(params.c.y)) {
        let place = cluster_targets[cluster];
        var to = place.xy;
        if (place.z < 0.5) {
            let sum = cells[params.d.x + cluster];
            // Half a unit per node undoes the truncation of the sums.
            let mean = (vec2<f32>(f32(sum.y), f32(sum.z)) + vec2<f32>(0.5 * f32(sum.x))) / (f32(sum.x) * CLUSTER_SCALE);
            to = (mean - vec2<f32>(1.0)) * half;
        }
        v = v + (to - p) * params.c.x * alpha;
    }
    let center = params.b.w;
    if (center != 0.0) {
        v = v + (centre_of_mass(g, half) - p) * center * alpha;
    }
    v = v * (1.0 - friction);
    vel[i] = v;
    pos_out[i] = clamp(p + v, vec2<f32>(-half), vec2<f32>(half));
}
