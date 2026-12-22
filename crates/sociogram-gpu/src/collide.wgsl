// Collision: nodes that overlap push each other apart. Nodes are bucketed in a
// uniform grid whose cells are at least as wide as the two largest nodes side
// by side, so overlapping nodes are always in the same or in neighbouring
// cells. A cell is a linked list: `head[cell]` holds a node number plus one
// (0 = empty) and `next[node]` the one before it, built with an atomic
// exchange, so no sorting is needed. A node in contact is given at least the
// velocity that will carry it its share of the overlap, counting the movement
// in all later steps too (the step keeps a share `1 - friction` of the
// velocity, so a velocity v travels v * (1 - friction) / friction in all). It
// is a floor, not a sum: adding pushes up would build up momentum and fling
// nodes far past touching.

struct Params {
    counts: vec4<u32>, // node_count, cells per side, held node (0xFFFFFFFF = none), unused
    f: vec4<f32>,      // strength, space_half, cell_size, friction
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> pos: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> radii: array<f32>;
@group(0) @binding(4) var<storage, read_write> head: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> next: array<u32>;
@group(0) @binding(6) var<storage, read> pinned: array<u32>;

fn cell_of(p: vec2<f32>) -> vec2<i32> {
    let side = i32(params.counts.y);
    let c = vec2<i32>(floor((p + vec2<f32>(params.f.y)) / params.f.z));
    return clamp(c, vec2<i32>(0), vec2<i32>(side - 1));
}

@compute @workgroup_size(64)
fn build(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x) {
        return;
    }
    let c = cell_of(pos[i]);
    let cell = u32(c.y) * params.counts.y + u32(c.x);
    next[i] = atomicExchange(&head[cell], i + 1u);
}

@compute @workgroup_size(64)
fn push(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x || i == params.counts.z || pinned[i] != 0u) {
        return;
    }
    let side = i32(params.counts.y);
    let p = pos[i];
    let ri = radii[i];
    let own = cell_of(p);
    var v = vel[i];
    for (var dy = -1; dy <= 1; dy = dy + 1) {
        let y = own.y + dy;
        if (y < 0 || y >= side) {
            continue;
        }
        for (var dx = -1; dx <= 1; dx = dx + 1) {
            let x = own.x + dx;
            if (x < 0 || x >= side) {
                continue;
            }
            var j = atomicLoad(&head[u32(y) * params.counts.y + u32(x)]);
            while (j != 0u) {
                let other = j - 1u;
                j = next[other];
                if (other == i) {
                    continue;
                }
                let rj = radii[other];
                let reach = ri + rj;
                var d = p - pos[other];
                var d2 = dot(d, d);
                if (d2 >= reach * reach) {
                    continue;
                }
                if (d2 < 1e-8) {
                    // On top of each other: part along a direction taken from the numbers.
                    let a = f32((i ^ other) & 255u) * 0.02454369; // 2 * pi / 256
                    d = vec2<f32>(cos(a), sin(a)) * 1e-2;
                    if (i < other) {
                        d = -d;
                    }
                    d2 = dot(d, d);
                }
                let dist = sqrt(d2);
                // The lighter node gives way more, as in d3-force.
                let share = rj * rj / max(ri * ri + rj * rj, 1e-12);
                let n = d / dist;
                let wanted = (reach - dist) * params.f.x * share * params.f.w / (1.0 - params.f.w);
                let have = dot(v, n);
                if (have < wanted) {
                    v = v + n * (wanted - have);
                }
            }
        }
    }
    vel[i] = v;
}
