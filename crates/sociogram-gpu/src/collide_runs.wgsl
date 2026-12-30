// Collision in the plane and in space: how the counts of the cells become the
// ends of their runs. Goes behind `collide.wgsl` or `collide3.wgsl`, which have
// the bindings.

// Words of `starts` that one invocation adds up; the same as in collision.rs.
const BLOCK: u32 = 1024u;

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
