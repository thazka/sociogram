// Collision in space: what `collide.wgsl` does in the plane, which also explains
// it, with one more coordinate. New here is an end to the work: a node looks at
// no more than `looks` others in a step. Where more are near, as in a graph that
// starts out in one place, it takes some of them, and others in the next step.

struct Tier {
    widest: f32, // largest radius in it
    cell: f32,   // side of a cell in world units
    side: u32,   // cells per side, a power of two
    first: u32,  // its first cell in `starts`
};

struct Params {
    counts: vec4<u32>, // node_count, held node (0xFFFFFFFF = none), tiers, cells of all tiers
    f: vec4<f32>,      // strength, friction, unused
    turn: vec4<u32>,   // 1 in every other step, number of the step, unused
    tiers: array<Tier, 4>, // by size, smallest first
    looks: vec4<u32>,  // for a node of each tier: how many others it looks at per tier
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> radii: array<f32>;
// One word per cell, and one more that ends the last run.
@group(0) @binding(4) var<storage, read_write> starts: array<atomic<u32>>;
// The bits of x, y and z, then the node number.
@group(0) @binding(5) var<storage, read_write> sorted: array<vec4<u32>>;
// The words of `layout3.wgsl`: the lowest bit says that a node is pinned.
@group(0) @binding(6) var<storage, read> nodes: array<u32>;
@group(0) @binding(7) var<storage, read_write> sums: array<u32>;

fn tier_of(radius: f32) -> u32 {
    var t = 0u;
    while (t + 1u < params.counts.z && radius > params.tiers[t].widest) {
        t = t + 1u;
    }
    return t;
}

fn cell_of(i: u32) -> u32 {
    let tier = params.tiers[tier_of(radii[i])];
    let c = vec3<u32>(vec3<i32>(floor(pos[i].xyz / tier.cell))) & vec3<u32>(tier.side - 1u);
    return tier.first + (c.z * tier.side + c.y) * tier.side + c.x;
}

@compute @workgroup_size(64)
fn count(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x < params.counts.x) {
        atomicAdd(&starts[cell_of(gid.x)], 1u);
    }
}

@compute @workgroup_size(64)
fn sort(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x) {
        return;
    }
    let slot = atomicSub(&starts[cell_of(i)], 1u) - 1u;
    sorted[slot] = vec4<u32>(bitcast<vec3<u32>>(pos[i].xyz), i);
}

// A direction for two nodes in the same place, taken from their numbers: the
// opposite one for the other of the two.
fn way_out(i: u32, j: u32) -> vec3<f32> {
    let mixed = (i ^ j) * 2654435769u; // spreads neighbouring numbers
    let up = f32(mixed >> 16u) / 32767.5 - 1.0;
    let a = f32(mixed & 0xFFFFu) * 9.5873799e-5; // 2 * pi / 65536
    let d = vec3<f32>(vec2<f32>(cos(a), sin(a)) * sqrt(max(1.0 - up * up, 0.0)), up);
    return select(d, -d, i < j);
}

// The velocity of a node after it met those in a run, every `every`th of them.
fn meet(v_in: vec3<f32>, p: vec3<f32>, i: u32, ri: f32, gain: f32, begin: u32, end: u32, every: u32) -> vec3<f32> {
    var v = v_in;
    for (var k = begin; k < end; k = k + every) {
        let other = sorted[k];
        if (other.w == i) {
            continue;
        }
        let rj = radii[other.w];
        let reach = ri + rj;
        let d = p - bitcast<vec3<f32>>(other.xyz);
        let d2 = dot(d, d);
        if (d2 >= reach * reach) {
            continue;
        }
        var dist = sqrt(d2);
        var n: vec3<f32>;
        if (d2 < 1e-8) {
            dist = 0.0;
            n = way_out(i, other.w);
        } else {
            n = d / dist;
        }
        let share = rj * rj / max(ri * ri + rj * rj, 1e-12);
        let wanted = (reach - dist) * gain * share;
        let have = dot(v, n);
        if (have < wanted) {
            v = v + n * (wanted - have);
        }
    }
    return v;
}

@compute @workgroup_size(64)
fn push(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= params.counts.x) {
        return;
    }
    let own = sorted[gid.x];
    let i = own.w;
    if (i == params.counts.y || (nodes[i] & 1u) != 0u) {
        return;
    }
    let p = bitcast<vec3<f32>>(own.xyz);
    let ri = radii[i];
    let gain = params.f.x * params.f.y / (1.0 - params.f.y);
    let looks = params.looks[tier_of(ri)];
    // Which ones it takes where it does not look at all of them.
    let pick = i + params.turn.y;
    var v = vel[i].xyz;
    for (var t = 0u; t < params.counts.z; t = t + 1u) {
        let tier = params.tiers[select(t, params.counts.z - 1u - t, params.turn.x == 1u)];
        let mask = tier.side - 1u;
        let far = vec3<f32>(ri + tier.widest);
        let lo = vec3<i32>(floor((p - far) / tier.cell));
        // Never more than once round.
        let hi = min(vec3<i32>(floor((p + far) / tier.cell)), lo + vec3<i32>(i32(mask)));
        let x0 = u32(lo.x) & mask;
        let x1 = u32(hi.x) & mask;
        let wraps = x1 < x0;
        let high = u32(hi.y - lo.y) + 1u;
        let rows = high * (u32(hi.z - lo.z) + 1u);
        // Half of the looks at most go into finding the rows.
        let row_step = (rows + looks / 2u - 1u) / (looks / 2u);
        // Moves on once all rows had their turn, so every pair gets one.
        let item = pick / row_step;
        let per_row = max(looks / ((rows + row_step - 1u) / row_step), 1u);
        for (var q = pick % row_step; q < rows; q = q + row_step) {
            let y = u32(lo.y + i32(q % high)) & mask;
            let z = u32(lo.z + i32(q / high)) & mask;
            let row = tier.first + (z * tier.side + y) * tier.side;
            // The cells of a row are one run of nodes, or two where the row wraps.
            var begin = atomicLoad(&starts[row + x0]);
            var end = atomicLoad(&starts[row + select(x1 + 1u, tier.side, wraps)]);
            var every = max((end - begin + per_row - 1u) / per_row, 1u);
            v = meet(v, p, i, ri, gain, begin + item % every, end, every);
            if (wraps) {
                begin = atomicLoad(&starts[row]);
                end = atomicLoad(&starts[row + x1 + 1u]);
                every = max((end - begin + per_row - 1u) / per_row, 1u);
                v = meet(v, p, i, ri, gain, begin + item % every, end, every);
            }
        }
    }
    vel[i] = vec4<f32>(v, 0.0);
}
