//! Collision in the GPU layout: overlapping nodes push each other apart (see
//! `collide.wgsl`). It runs as its own passes with its own bindings, between
//! the grid sums and the step, and a layout without collision pays nothing.

use super::{bgl_entry, storage_init, GpuError, GpuLayout, WORKGROUP_SIZE};

/// Largest collision strength accepted.
pub const MAX_COLLISION_STRENGTH: f32 = 1.0;
/// Most grids for nodes of different sizes; the same as in `collide.wgsl`.
const MAX_TIERS: usize = 4;
/// Looks at another node, by all nodes together, that a step can well afford
/// (2 to 3 ms on a laptop GPU): no need for more grids to save some of them.
const ENOUGH_WORK: f64 = 8e6;
/// Cells per side of a grid. More would cost more to count than they save.
const SIDES: std::ops::RangeInclusive<u32> = 16..=512;
/// Cells that one shader invocation adds up; the same as in `collide.wgsl`.
const BLOCK: u32 = 1024;
/// Workgroup size of the passes over blocks in `collide.wgsl`.
const BLOCKS_PER_GROUP: u32 = 16;
/// The friction collision assumes at least (without any, a push would never stop).
const MIN_FRICTION: f32 = 0.05;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct CollideParams {
    counts: [u32; 4],
    f: [f32; 4],
    turn: [u32; 4],
    tiers: [Tier; MAX_TIERS],
}

/// The grid for the nodes up to one size.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct Tier {
    /// The largest radius in it, and the side of a cell in world units.
    widest: f32,
    cell: f32,
    /// Cells per side (a power of two), and its first cell in the buffer.
    side: u32,
    first: u32,
}

/// The nodes of one grid: how many, and the largest radius among them.
#[derive(Debug, Clone, Copy, Default)]
struct SizeGroup {
    count: u32,
    widest: f32,
}

/// Which nodes share a grid, smallest first. How far a node has to search
/// depends on the largest one it could touch, so a few huge nodes in the only
/// grid make everyone search far. But nodes come to rest best when all their
/// contacts are visited in the order of their places, which takes a single
/// grid. So: the fewest grids that keep the search under `ENOUGH_WORK`, or
/// those with the least work when none do.
fn size_groups(radii: &[f32]) -> Vec<SizeGroup> {
    let widest = radii.iter().copied().fold(0.0, f32::max);
    let mut quarters = [SizeGroup::default(); MAX_TIERS];
    let (mut sum, mut squares) = (0.0, 0.0);
    for &r in radii {
        // The last quarter is for more than 1/4 of the widest, the one before for more than 1/16...
        let below = (1..MAX_TIERS).take_while(|k| r <= widest / 4f32.powi(*k as i32));
        let group = &mut quarters[MAX_TIERS - 1 - below.count()];
        group.count += 1;
        group.widest = group.widest.max(r);
        sum += f64::from(r);
        squares += f64::from(r) * f64::from(r);
    }
    // A node of radius r searches a square of side 2r + 3w in a grid whose widest
    // is w. Nodes that no longer overlap fill about the sum of their (2r)^2, so
    // this is how many nodes all of them look at together.
    let nodes = radii.len() as f64;
    let work = |groups: &[SizeGroup]| -> f64 {
        let looked_at = groups.iter().map(|g| {
            let w = f64::from(g.widest);
            f64::from(g.count) * (4.0 * squares + 12.0 * w * sum + 9.0 * nodes * w * w)
        });
        (looked_at.sum::<f64>() / (4.0 * squares)).max(ENOUGH_WORK)
    };
    // Every way to join neighbouring quarters: bit k set cuts after quarter k.
    let ways = (0..1u32 << (MAX_TIERS - 1)).map(|cuts| {
        let mut groups = vec![quarters[0]];
        for (k, next) in quarters[1..].iter().enumerate() {
            match groups.last_mut() {
                Some(last) if cuts >> k & 1 == 0 => {
                    last.count += next.count;
                    last.widest = last.widest.max(next.widest);
                }
                _ => groups.push(*next),
            }
        }
        groups.retain(|g| g.count > 0);
        groups
    });
    ways.min_by(|a, b| work(a).total_cmp(&work(b)).then(a.len().cmp(&b.len())))
        .unwrap_or_default()
}

/// Grids for these radii (not all 0), smallest first, and their number of cells.
fn tiers_for(radii: &[f32], space_half: f32) -> (Vec<Tier>, u32) {
    let mut first = 0;
    let tiers = size_groups(radii).into_iter().map(|group| {
        // One to four cells per node.
        let side = 1 << (4 * u64::from(group.count)).ilog2().div_euclid(2);
        let side = side.clamp(*SIDES.start(), *SIDES.end());
        let tier = Tier {
            widest: group.widest,
            // Not so small that cell numbers lose precision.
            cell: group.widest.max(space_half / (1 << 20) as f32),
            side,
            first,
        };
        first += side * side;
        tier
    });
    (tiers.collect(), first)
}

/// What a pass has one workgroup for.
#[derive(Clone, Copy)]
enum For {
    Nodes,
    Blocks,
    All,
}

/// The pipelines, made the first time collision is used.
pub(super) struct CollidePipelines {
    layout: wgpu::BindGroupLayout,
    /// In the order they run, with what each is dispatched for.
    passes: [(wgpu::ComputePipeline, For); 6],
}

impl CollidePipelines {
    fn new(device: &wgpu::Device) -> Self {
        use wgpu::BufferBindingType::{Storage, Uniform};
        let storage = |read_only| Storage { read_only };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("sociogram collide bindings"),
            entries: &[
                bgl_entry(0, Uniform),
                bgl_entry(1, storage(true)),
                bgl_entry(2, storage(false)),
                bgl_entry(3, storage(true)),
                bgl_entry(4, storage(false)),
                bgl_entry(5, storage(false)),
                bgl_entry(6, storage(true)),
                bgl_entry(7, storage(false)),
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sociogram collide layout"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("sociogram collide shader"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../collide.wgsl").into()),
        });
        let make = |entry: &str| {
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: Some(&pipeline_layout),
                module: &shader,
                entry_point: Some(entry),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        CollidePipelines {
            passes: [
                (make("count"), For::Nodes),
                (make("reduce"), For::Blocks),
                (make("chain"), For::All),
                (make("scan"), For::Blocks),
                (make("sort"), For::Nodes),
                (make("push"), For::Nodes),
            ],
            layout,
        }
    }
}

fn entry(binding: u32, buffer: &wgpu::Buffer) -> wgpu::BindGroupEntry<'_> {
    wgpu::BindGroupEntry {
        binding,
        resource: buffer.as_entire_binding(),
    }
}

/// What collision adds to the layout while it is on.
pub(super) struct Collision {
    params: wgpu::Buffer,
    starts: wgpu::Buffer,
    /// One bind group per position buffer: the step reads the one `current` names.
    binds: [wgpu::BindGroup; 2],
    tiers: Vec<Tier>,
    cells: u32,
    strength: f32,
}

impl GpuLayout {
    /// Make overlapping nodes push each other apart. `radii` has one entry per
    /// node (in world units; two nodes overlap when closer than the sum of
    /// theirs), `strength` is the share of an overlap undone per step, 0 to 1.
    /// Empty `radii` or a strength of 0 switch collision off. On error nothing changes.
    pub fn set_collision(
        &mut self,
        device: &wgpu::Device,
        radii: &[f32],
        strength: f32,
    ) -> Result<(), GpuError> {
        let bad = |message: String| Err(GpuError::InvalidInput(message));
        if !strength.is_finite() || !(0.0..=MAX_COLLISION_STRENGTH).contains(&strength) {
            return bad(format!(
                "collision strength must be from 0 to {MAX_COLLISION_STRENGTH}"
            ));
        }
        if !radii.is_empty() && radii.len() != self.node_count as usize {
            return bad(format!(
                "collision needs one radius per node ({} expected, got {})",
                self.node_count,
                radii.len()
            ));
        }
        if radii.iter().any(|r| !r.is_finite() || *r < 0.0) {
            return bad("collision radii must be finite numbers of at least 0".into());
        }
        let widest = radii.iter().copied().fold(0.0, f32::max);
        if radii.is_empty() || strength == 0.0 || widest == 0.0 || self.node_count == 0 {
            self.collision = None;
            return Ok(());
        }
        let pipelines = self
            .collide
            .get_or_insert_with(|| CollidePipelines::new(device));
        let (tiers, cells) = tiers_for(radii, self.config.space_half);
        let radii = storage_init(
            device,
            "collision radii",
            bytemuck::cast_slice(radii),
            wgpu::BufferUsages::empty(),
        );
        let zeros = |label, words: u32, usage| {
            storage_init(device, label, &vec![0u8; words as usize * 4], usage)
        };
        let none = wgpu::BufferUsages::empty();
        let starts = zeros("collision cells", cells + 1, wgpu::BufferUsages::COPY_DST);
        let sorted = zeros("collision order", self.node_count * 4, none);
        let sums = zeros("collision sums", cells / BLOCK + 1, none);
        let params = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram collide params"),
            size: std::mem::size_of::<CollideParams>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind = |positions: &wgpu::Buffer| {
            device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("sociogram collide bind group"),
                layout: &pipelines.layout,
                entries: &[
                    entry(0, &params),
                    entry(1, positions),
                    entry(2, &self.velocities),
                    entry(3, &radii),
                    entry(4, &starts),
                    entry(5, &sorted),
                    entry(6, &self.pinned),
                    entry(7, &sums),
                ],
            })
        };
        self.collision = Some(Collision {
            binds: [bind(&self.positions[0]), bind(&self.positions[1])],
            params,
            starts,
            tiers,
            cells,
            strength,
        });
        Ok(())
    }

    /// Whether collision is on.
    pub fn has_collision(&self) -> bool {
        self.collision.is_some()
    }

    /// Record the collision passes (before the step) into `enc`.
    pub(super) fn encode_collision(&self, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder) {
        let (Some(c), Some(p)) = (&self.collision, &self.collide) else {
            return;
        };
        let held = self.held.map_or(u32::MAX, |(i, _)| i);
        let mut tiers = [Tier::default(); MAX_TIERS];
        tiers[..c.tiers.len()].copy_from_slice(&c.tiers);
        let params = CollideParams {
            counts: [self.node_count, held, c.tiers.len() as u32, c.cells],
            // Friction is what stops a node again: never count on none.
            f: [
                c.strength,
                self.config.base.friction.max(MIN_FRICTION),
                0.0,
                0.0,
            ],
            turn: [self.steps & 1, 0, 0, 0],
            tiers,
        };
        queue.write_buffer(&c.params, 0, bytemuck::bytes_of(&params));
        enc.clear_buffer(&c.starts, 0, None);
        for (pipeline, size) in &p.passes {
            let groups = match size {
                For::Nodes => self.node_count.div_ceil(WORKGROUP_SIZE),
                For::Blocks => (c.cells / BLOCK + 1).div_ceil(BLOCKS_PER_GROUP),
                For::All => 1,
            };
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("sociogram collide"),
                timestamp_writes: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &c.binds[self.current], &[]);
            pass.dispatch_workgroups(groups, 1, 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn widths(radii: &[f32]) -> Vec<f32> {
        let (tiers, _) = tiers_for(radii, 1000.0);
        tiers.iter().map(|t| t.widest).collect()
    }

    /// `count` nodes, one in `every` of them of radius `large` and the rest `small`.
    fn sizes(count: usize, every: usize, small: f32, large: f32) -> Vec<f32> {
        let one = |i| if i % every == 7 { large } else { small };
        (0..count).map(one).collect()
    }

    #[test]
    fn a_few_huge_nodes_do_not_widen_the_search_among_many_others() {
        assert_eq!(widths(&vec![4.0; 100_000]), [4.0]);
        let radii = sizes(100_000, 100_000, 4.0, 200.0);
        assert_eq!(widths(&radii), [4.0, 200.0]);
        let (tiers, _) = tiers_for(&radii, 1000.0);
        assert_eq!(tiers[0].cell, 4.0);
        assert_eq!(widths(&sizes(100_000, 10_000, 4.0, 60.0)), [4.0, 60.0]);
    }

    #[test]
    fn nodes_share_one_grid_while_the_search_is_cheap() {
        assert_eq!(widths(&sizes(1000, 1000, 4.0, 200.0)), [200.0]);
        // Sizes from 1 to 30, many of each: the large ones fill most of the space.
        let mixed: Vec<f32> = (0..100_000).map(|i| 1.0 + (i % 30) as f32).collect();
        assert_eq!(widths(&mixed), [30.0]);
    }

    #[test]
    fn every_step_in_size_can_get_a_grid_and_none_is_empty() {
        let mut radii = vec![0.1; 1_000_000];
        radii[..1000].fill(1.0);
        radii[..100].fill(10.0);
        radii[0] = 40.0;
        assert_eq!(widths(&radii).first(), Some(&0.1));
        assert_eq!(widths(&radii).last(), Some(&40.0));
        for radii in [radii, vec![0.0, 3.0], vec![2.0]] {
            let (tiers, cells) = tiers_for(&radii, 1000.0);
            assert!(tiers.len() <= MAX_TIERS && tiers.iter().all(|t| t.side >= 16));
            assert!(tiers.windows(2).all(|t| t[0].widest < t[1].widest));
            assert_eq!(cells, tiers.iter().map(|t| t.side * t.side).sum::<u32>());
        }
    }

    #[test]
    fn grids_follow_each_other_and_grow_with_their_nodes() {
        let (tiers, cells) = tiers_for(&sizes(100_000, 100, 1.0, 60.0), 1000.0);
        assert_eq!([tiers[0].side, tiers[1].side], [512, 32]);
        assert_eq!([tiers[0].first, tiers[1].first], [0, 512 * 512]);
        assert_eq!(cells, 512 * 512 + 32 * 32);
        let (few, _) = tiers_for(&[1.0], 1000.0);
        assert_eq!(few[0].side, 16);
        let (many, _) = tiers_for(&vec![1.0; 500_000], 1000.0);
        assert_eq!(many[0].side, 512);
    }

    #[test]
    fn cells_are_never_too_small_to_number() {
        let (tiers, _) = tiers_for(&[1e-9, 1e-9], 32_768.0);
        assert!(32_768.0 / tiers[0].cell <= (1 << 20) as f32);
    }
}
