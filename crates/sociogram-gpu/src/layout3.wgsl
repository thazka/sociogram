// The layout of `layout.wgsl` in space: the same forces, a grid of 32 cells a
// side instead of 128, and the grid only as large as the graph is.

struct Params {
    counts: vec4<u32>, // node_count, held_index (0xFFFFFFFF = none), held_only, per_cell
    a: vec4<f32>,      // gravity, repulsion, link_spring, link_distance
    b: vec4<f32>,      // friction, alpha, space_half, center
    held: vec4<f32>,   // held position, how much larger than the graph the grid is
    clusters: vec4<f32>, // strength, 0, 0, 0
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> pos_in: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> pos_out: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> vel: array<vec4<f32>>;
// The node_count + 1 row offsets, then all neighbours back to back.
@group(0) @binding(4) var<storage, read> csr: array<u32>;
// One word per node: 1 if it is pinned plus twice its cluster (from 1; 0 for
// none). Then four per cluster: its place, and 1 if it has one.
@group(0) @binding(5) var<storage, read> nodes: array<u32>;
// The largest coordinate there is, from the last step.
@group(0) @binding(6) var<uniform> extent: vec4<u32>;

// Hierarchical grid, finest level first, one vec4<i32> per cell: (count, sums)
// in fixed point relative to the cell origin. The clusters follow, with sums
// relative to the origin of the grid. Every pass has its own group 1.
@group(1) @binding(0) var<storage, read_write> cells_acc: array<atomic<i32>>;
@group(1) @binding(0) var<storage, read> cells: array<vec4<i32>>;
// What everything but the nearest cells does to a finest cell: the force in its
// middle, then how the force changes from there (three on and three off the
// diagonal of a symmetric matrix).
@group(1) @binding(1) var<storage, read_write> field_out: array<vec4<f32>>;
@group(1) @binding(1) var<storage, read> field: array<vec4<f32>>;
@group(1) @binding(2) var<storage, read_write> next_extent: atomic<u32>;

const GRID: i32 = 32;
// The levels have 32, 16, 8 and 4 cells a side.
const LEVELS: u32 = 4u;
const TOP: u32 = 3u;
// The cells of all levels: 32^3 + 16^3 + 8^3 + 4^3.
const ALL_CELLS: i32 = 37440;
// Half a million nodes in one cell or cluster still fit in an i32.
const FIXED_SCALE: f32 = 4096.0;
const MIN_DIST2: f32 = 1.0;

// Half the side of the grid. A node that has moved out of it since the last
// step counts as on its border.
fn grid_half() -> f32 {
    return clamp(f32(extent.x) * params.held.w, 1.0, params.b.z);
}

struct Place {
    cell: vec3<i32>, // finest cell
    at: vec3<f32>,   // the same in cells, with the fraction
};

fn place(p: vec3<f32>, half: f32) -> Place {
    var o: Place;
    o.at = (p + half) * (f32(GRID) * 0.5 / half);
    o.cell = vec3<i32>(clamp(floor(o.at), vec3<f32>(0.0), vec3<f32>(f32(GRID - 1))));
    return o;
}

// Coarse cells come from shifting the finest ones, never from floats, so a node
// is always in exactly the cell the walk expects.
fn in_cell(o: Place, level: u32) -> vec3<i32> {
    let within = o.at / f32(1u << level) - vec3<f32>(o.cell >> vec3<u32>(level));
    return vec3<i32>(clamp(within, vec3<f32>(0.0), vec3<f32>(1.0)) * FIXED_SCALE);
}

// The cluster that pulls a node, from 0; negative for none.
fn cluster_of(i: u32) -> i32 {
    if (params.clusters.x == 0.0) {
        return -1;
    }
    return i32(nodes[i] >> 1u) - 1;
}

@compute @workgroup_size(64)
fn accumulate(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x) {
        return;
    }
    let o = place(pos_in[i].xyz, grid_half());
    var start = 0;
    for (var level = 0u; level < LEVELS; level = level + 1u) {
        let d = GRID >> level;
        let c = o.cell >> vec3<u32>(level);
        let fixed = in_cell(o, level);
        let base = (start + (c.z * d + c.y) * d + c.x) * 4;
        atomicAdd(&cells_acc[base], 1);
        atomicAdd(&cells_acc[base + 1], fixed.x);
        atomicAdd(&cells_acc[base + 2], fixed.y);
        atomicAdd(&cells_acc[base + 3], fixed.z);
        start = start + d * d * d;
    }
    let cluster = cluster_of(i);
    if (cluster >= 0) {
        let fixed = vec3<i32>(clamp(o.at / f32(GRID), vec3<f32>(0.0), vec3<f32>(1.0)) * FIXED_SCALE);
        let base = (ALL_CELLS + cluster) * 4;
        atomicAdd(&cells_acc[base], 1);
        atomicAdd(&cells_acc[base + 1], fixed.x);
        atomicAdd(&cells_acc[base + 2], fixed.y);
        atomicAdd(&cells_acc[base + 3], fixed.z);
    }
}

// Where the nodes of a cell are on average. Half a unit per node undoes the
// truncation of the sums.
fn middle(cell: vec4<i32>, c: vec3<i32>, size: f32, half: f32) -> vec3<f32> {
    let n = f32(cell.x);
    return (vec3<f32>(c) + (vec3<f32>(cell.yzw) + 0.5 * n) / (n * FIXED_SCALE)) * size - half;
}

struct Pull {
    force: vec3<f32>,
    diagonal: vec3<f32>,
    rest: vec3<f32>, // xy, xz, yz
};

// The push on a point in finest cell `own` of all nodes that are not in the 27
// cells around it, by the largest cells that do not touch it.
fn push_from_afar(p: vec3<f32>, own: vec3<i32>, half: f32, with_change: bool) -> Pull {
    var o: Pull;
    var start = 0;
    for (var level = 0u; level < LEVELS; level = level + 1u) {
        let d = GRID >> level;
        let c = own >> vec3<u32>(level);
        var lo = vec3<i32>(0);
        var hi = vec3<i32>(d - 1);
        if (level != TOP) {
            let parent = c >> vec3<u32>(1u);
            lo = max(2 * (parent - 1), lo);
            hi = min(2 * (parent + 1) + 1, hi);
        }
        let size = 2.0 * half / f32(d);
        for (var z = lo.z; z <= hi.z; z = z + 1) {
            let near_z = abs(z - c.z) <= 1;
            for (var y = lo.y; y <= hi.y; y = y + 1) {
                let near_yz = near_z && abs(y - c.y) <= 1;
                for (var x = lo.x; x <= hi.x; x = x + 1) {
                    if (near_yz && abs(x - c.x) <= 1) {
                        continue;
                    }
                    let cell = cells[start + (z * d + y) * d + x];
                    if (cell.x == 0) {
                        continue;
                    }
                    let v = p - middle(cell, vec3<i32>(x, y, z), size, half);
                    let d2 = max(dot(v, v), MIN_DIST2);
                    let w = f32(cell.x) / d2;
                    o.force = o.force + v * w;
                    if (with_change) {
                        let t = 2.0 * w / d2;
                        o.diagonal = o.diagonal + vec3<f32>(w) - t * v * v;
                        o.rest = o.rest - t * v.xxy * v.yzz;
                    }
                }
            }
        }
        start = start + d * d * d;
    }
    return o;
}

// For large graphs: once per cell that has nodes instead of once per node.
@compute @workgroup_size(64)
fn far(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = i32(gid.x);
    if (i >= GRID * GRID * GRID || cells[i].x == 0) {
        return;
    }
    let half = grid_half();
    let c = vec3<i32>(i % GRID, (i / GRID) % GRID, i / (GRID * GRID));
    let p = (vec3<f32>(c) + 0.5) * (2.0 * half / f32(GRID)) - half;
    let o = push_from_afar(p, c, half, true);
    field_out[i * 3] = vec4<f32>(o.force, 0.0);
    field_out[i * 3 + 1] = vec4<f32>(o.diagonal, 0.0);
    field_out[i * 3 + 2] = vec4<f32>(o.rest, 0.0);
}

fn push(p: vec3<f32>, half: f32) -> vec3<f32> {
    let o = place(p, half);
    let c = o.cell;
    let size = 2.0 * half / f32(GRID);
    var force: vec3<f32>;
    if (params.counts.w != 0u) {
        let at = ((c.z * GRID + c.y) * GRID + c.x) * 3;
        let h = p - ((vec3<f32>(c) + 0.5) * size - half);
        let m = field[at + 2].xyz;
        let turned = vec3<f32>(m.x * h.y + m.y * h.z, m.x * h.x + m.z * h.z, m.y * h.x + m.z * h.y);
        force = field[at].xyz + field[at + 1].xyz * h + turned;
    } else {
        force = push_from_afar(p, c, half, false).force;
    }
    let lo = max(c - 1, vec3<i32>(0));
    let hi = min(c + 1, vec3<i32>(GRID - 1));
    for (var z = lo.z; z <= hi.z; z = z + 1) {
        for (var y = lo.y; y <= hi.y; y = y + 1) {
            for (var x = lo.x; x <= hi.x; x = x + 1) {
                let k = vec3<i32>(x, y, z);
                var cell = cells[(z * GRID + y) * GRID + x];
                if (all(k == c)) {
                    cell = cell - vec4<i32>(1, in_cell(o, 0u));
                }
                if (cell.x == 0) {
                    continue;
                }
                let v = p - middle(cell, k, size, half);
                let d2 = dot(v, v);
                if (d2 >= 1e-6) {
                    force = force + v * (f32(cell.x) / max(d2, MIN_DIST2));
                }
            }
        }
    }
    return force;
}

// The middle of all nodes, from the coarsest level: the last 4 x 4 x 4 cells.
fn centre_of_mass(half: f32) -> vec3<f32> {
    let d = GRID >> TOP;
    let start = ALL_CELLS - d * d * d;
    var sum = vec3<f32>(0.0);
    for (var i = 0; i < d * d * d; i = i + 1) {
        let cell = cells[start + i];
        if (cell.x != 0) {
            let c = vec3<i32>(i % d, (i / d) % d, i / (d * d));
            sum = sum + middle(cell, c, 2.0 * half / f32(d), half) * f32(cell.x);
        }
    }
    return sum / f32(params.counts.x);
}

// Where a cluster gathers: its place, or else the middle of its nodes.
fn gathering(cluster: i32, half: f32) -> vec3<f32> {
    let at = params.counts.x + u32(cluster) * 4u;
    if (nodes[at + 3u] != 0u) {
        return bitcast<vec3<f32>>(vec3<u32>(nodes[at], nodes[at + 1u], nodes[at + 2u]));
    }
    return middle(cells[ALL_CELLS + cluster], vec3<i32>(0), 2.0 * half, half);
}

fn put(i: u32, p: vec3<f32>) {
    let space = vec3<f32>(params.b.z);
    let q = clamp(p, -space, space);
    pos_out[i] = vec4<f32>(q, 0.0);
    let a = abs(q);
    atomicMax(&next_extent, u32(ceil(max(a.x, max(a.y, a.z)))));
}

@compute @workgroup_size(64)
fn step(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.counts.x) {
        return;
    }
    let p = pos_in[i].xyz;
    // A held node follows the pointer; a pinned node stays where it is. Both
    // have no velocity, and both still push and pull the others.
    if (i == params.counts.y) {
        put(i, params.held.xyz);
        vel[i] = vec4<f32>(0.0);
        return;
    }
    // Held-only mode: every other node stays where it is and keeps its velocity.
    if (params.counts.z != 0u) {
        put(i, p);
        return;
    }
    if ((nodes[i] & 1u) != 0u) {
        put(i, p);
        vel[i] = vec4<f32>(0.0);
        return;
    }
    let alpha = params.b.y;
    let half = grid_half();
    var v = vel[i].xyz;
    if (params.a.y != 0.0) {
        v = v + push(p, half) * params.a.y * alpha;
    }
    let first = params.counts.x + 1u;
    for (var k = csr[i]; k < csr[i + 1u]; k = k + 1u) {
        let to = pos_in[csr[first + k]].xyz - p;
        let dist = max(length(to), 1e-3);
        v = v + to * ((dist - params.a.w) / dist * params.a.z * alpha * 0.5);
    }
    v = v - p * params.a.x * alpha;
    let cluster = cluster_of(i);
    if (cluster >= 0) {
        v = v + (gathering(cluster, half) - p) * params.clusters.x * alpha;
    }
    if (params.b.w != 0.0) {
        v = v + (centre_of_mass(half) - p) * params.b.w * alpha;
    }
    v = v * (1.0 - params.b.x);
    vel[i] = vec4<f32>(v, 0.0);
    put(i, p + v);
}
