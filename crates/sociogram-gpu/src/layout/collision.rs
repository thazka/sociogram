//! Collision in the GPU layout: overlapping nodes push each other apart (see
//! `collide.wgsl`). It runs as its own passes with its own bindings, between
//! the grid sums and the step, and a layout without collision pays nothing.

use super::{bgl_entry, storage_init, GpuError, GpuLayout, WORKGROUP_SIZE};
use sociogram_core::collision::{check_collision, tiers_for, MAX_TIERS, MIN_FRICTION};

/// Looks at another node, by all nodes together, that a step can well afford
/// (2 to 3 ms on a laptop GPU): no need for more grids to save some of them.
const ENOUGH_WORK: f64 = 8e6;
/// Cells that one shader invocation adds up; the same as in `collide.wgsl`.
const BLOCK: u32 = 1024;
/// Workgroup size of the passes over blocks in `collide.wgsl`.
const BLOCKS_PER_GROUP: u32 = 16;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct CollideParams {
    counts: [u32; 4],
    f: [f32; 4],
    turn: [u32; 4],
    tiers: [Tier; MAX_TIERS],
}

/// The grid for the nodes up to one size, as the shader has it.
#[repr(C)]
#[derive(Clone, Copy, Default, bytemuck::Pod, bytemuck::Zeroable)]
struct Tier {
    widest: f32,
    cell: f32,
    side: u32,
    first: u32,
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
        let nodes = self.node_count as usize;
        if !check_collision(nodes, radii, strength).map_err(|e| GpuError::InvalidInput(e.0))? {
            self.collision = None;
            return Ok(());
        }
        let pipelines = self
            .collide
            .get_or_insert_with(|| CollidePipelines::new(device));
        let (tiers, cells) = tiers_for(radii, self.config.space_half, ENOUGH_WORK);
        let tiers = tiers.iter().map(|t| Tier {
            widest: t.widest,
            cell: t.cell,
            side: t.side,
            first: t.first,
        });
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
            tiers: tiers.collect(),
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
