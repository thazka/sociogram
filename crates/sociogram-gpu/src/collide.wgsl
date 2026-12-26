// Collision: nodes that overlap push each other apart. Nodes are sorted into
// the cells of up to four grids ("tiers"), small nodes in one with small cells
// and large ones in one with large cells, so a single huge node does not make
// everyone search far. The grids wrap round: a cell also holds the nodes that
// are a whole number of grids away, which only costs a look at their distance.
//
// The sort: `count` the nodes of each cell, add the counts up so that
// `starts[cell]` is the end of the cell's run (`reduce`, `chain`, `scan`), then
// `sort` puts each node in its run from the end, which leaves `starts[cell]` at
// the beginning. The nodes near a node are then close together in memory.
//
// A node in contact is given at least the velocity that will carry it its share
// of the overlap, counting the movement in all later steps too (the step keeps
// a share `1 - friction` of the velocity, so a velocity v travels
// v * (1 - friction) / friction in all). It is a floor, not a sum: adding
// pushes up would build up momentum and fling nodes far past touching.

struct Tier {
    widest: f32, // largest radius in it
    cell: f32,   // side of a cell in world units
    side: u32,   // cells per side, a power of two
    first: u32,  // its first cell in `starts`
};

struct Params {
    counts: vec4<u32>, // node_count, held node (0xFFFFFFFF = none), tiers, cells of all tiers
    f: vec4<f32>,      // strength, friction, unused
    turn: vec4<u32>,   // 1 in every other step, unused
    tiers: array<Tier, 4>, // by size, smallest first
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> pos: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> radii: array<f32>;
// One word per cell, and one more that ends the last run.
@group(0) @binding(4) var<storage, read_write> starts: array<atomic<u32>>;
// The bits of x, y and radius, then the node number. As integers: a small
// number read as a float is so tiny that a GPU may round it to zero.
@group(0) @binding(5) var<storage, read_write> sorted: array<vec4<u32>>;
@group(0) @binding(6) var<storage, read> pinned: array<u32>;
@group(0) @binding(7) var<storage, read_write> sums: array<u32>;

// Words of `starts` that one invocation adds up; the same as in collision.rs.
const BLOCK: u32 = 1024u;

fn cell_of(i: u32) -> u32 {
    var t = 0u;
    while (t + 1u < params.counts.z && radii[i] > params.tiers[t].widest) {
        t = t + 1u;
    }
    let tier = params.tiers[t];
    let c = vec2<u32>(vec2<i32>(floor(pos[i] / tier.cell))) & vec2<u32>(tier.side - 1u);
    return tier.first + c.y * tier.side + c.x;
}

@compute @workgroup_size(64)
fn count(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x < params.counts.x) {
        atomicAdd(&starts[cell_of(gid.x)], 1u);
    }
}

@compute @workgroup_size(16)
fn reduce(@builtin(global_invocation_id) gid: vec3<u32>) {
    let words = params.counts.w + 1u;
    if (gid.x * BLOCK >= words) {
        return;
    }
    var sum = 0u;
    for (var k = gid.x * BLOCK; k < min((gid.x + 1u) * BLOCK, words); k = k + 1u) {
        sum = sum + atomicLoad(&starts[k]);
    }
    sums[gid.x] = sum;
}

// From the sum of each block to the sum of all blocks before it.
@compute @workgroup_size(1)
fn chain() {
    var sum = 0u;
    for (var k = 0u; k * BLOCK <= params.counts.w; k = k + 1u) {
        let own = sums[k];
        sums[k] = sum;
        sum = sum + own;
    }
}

@compute @workgroup_size(16)
fn scan(@builtin(global_invocation_id) gid: vec3<u32>) {
    let words = params.counts.w + 1u;
    if (gid.x * BLOCK >= words) {
        return;
    }
    var sum = sums[gid.x];
    for (var k = gid.x * BLOCK; k < min((gid.x + 1u) * BLOCK, words); k = k + 1u) {
        sum = sum + atomicLoad(&starts[k]);
        atomicStore(&starts[k], sum);
    }
}

@compute @workgroup_size(64)
fn sort(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x) {
        return;
    }
    let slot = atomicSub(&starts[cell_of(i)], 1u) - 1u;
    sorted[slot] = vec4<u32>(bitcast<vec2<u32>>(pos[i]), bitcast<u32>(radii[i]), i);
}

@compute @workgroup_size(64)
fn push(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= params.counts.x) {
        return;
    }
    // In the order of the cells: neighbours look at the same memory at the same time.
    let own = sorted[gid.x];
    let i = own.w;
    if (i == params.counts.y || pinned[i] != 0u) {
        return;
    }
    let p = bitcast<vec2<f32>>(own.xy);
    let ri = bitcast<f32>(own.z);
    let gain = params.f.x * params.f.y / (1.0 - params.f.y);
    var v = vel[i];
    for (var t = 0u; t < params.counts.z; t = t + 1u) {
        // The last push counts most, so the sizes take turns at being last.
        let tier = params.tiers[select(t, params.counts.z - 1u - t, params.turn.x == 1u)];
        let mask = tier.side - 1u;
        let far = vec2<f32>(ri + tier.widest);
        let lo = vec2<i32>(floor((p - far) / tier.cell));
        // Never more than once round.
        let hi = min(vec2<i32>(floor((p + far) / tier.cell)), lo + vec2<i32>(i32(mask)));
        let x0 = u32(lo.x) & mask;
        let x1 = u32(hi.x) & mask;
        for (var y = lo.y; y <= hi.y; y = y + 1) {
            let row = tier.first + (u32(y) & mask) * tier.side;
            // The cells of a row are one run of nodes, or two where the row wraps.
            var wraps = x1 < x0;
            var k = atomicLoad(&starts[row + x0]);
            var end = atomicLoad(&starts[row + select(x1 + 1u, tier.side, wraps)]);
            loop {
                if (k >= end) {
                    if (!wraps) {
                        break;
                    }
                    wraps = false;
                    k = atomicLoad(&starts[row]);
                    end = atomicLoad(&starts[row + x1 + 1u]);
                    continue;
                }
                let other = sorted[k];
                k = k + 1u;
                let rj = bitcast<f32>(other.z);
                let reach = ri + rj;
                var d = p - bitcast<vec2<f32>>(other.xy);
                var d2 = dot(d, d);
                if (d2 >= reach * reach || other.w == i) {
                    continue;
                }
                if (d2 < 1e-8) {
                    // On top of each other: part along a direction taken from the numbers.
                    let a = f32((i ^ other.w) & 255u) * 0.02454369; // 2 * pi / 256
                    d = vec2<f32>(cos(a), sin(a)) * 1e-2;
                    if (i < other.w) {
                        d = -d;
                    }
                    d2 = dot(d, d);
                }
                let dist = sqrt(d2);
                // The lighter node gives way more, as in d3-force.
                let share = rj * rj / max(ri * ri + rj * rj, 1e-12);
                let n = d / dist;
                let wanted = (reach - dist) * gain * share;
                let have = dot(v, n);
                if (have < wanted) {
                    v = v + n * (wanted - have);
                }
            }
        }
    }
    vel[i] = v;
}
