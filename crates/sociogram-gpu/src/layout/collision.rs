//! Collision in the GPU layouts: overlapping nodes push each other apart (see
//! `collide.wgsl`). It runs as its own passes with its own bindings, before the
//! step, and a layout without collision pays nothing. The layout in space has
//! its own shader (`collide3.wgsl`), and shares the rest of this file.

use super::{bgl_entry, storage_init, GpuError, GpuLayout, WORKGROUP_SIZE};
use sociogram_core::collision::{self, check_collision, tiers_for, MAX_TIERS, MIN_FRICTION};

/// Looks at another node, by all nodes together, that a step can well afford
/// (2 to 3 ms on a laptop GPU): no need for more grids to save some of them.
const ENOUGH_WORK: f64 = 8e6;
/// Cells that one shader invocation adds up; the same as in `collide_runs.wgsl`.
const BLOCK: u32 = 1024;
/// Workgroup size of the passes over blocks in `collide_runs.wgsl`.
const BLOCKS_PER_GROUP: u32 = 16;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct CollideParams {
    counts: [u32; 4],
    f: [f32; 4],
    turn: [u32; 4],
    tiers: [Tier; MAX_TIERS],
    /// Only for the shader of space, which has an end to its work.
    looks: [u32; MAX_TIERS],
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
pub(crate) struct CollidePipelines {
    layout: wgpu::BindGroupLayout,
    /// In the order they run, with what each is dispatched for.
    passes: [(wgpu::ComputePipeline, For); 6],
}

impl CollidePipelines {
    /// `source` goes in front of `collide_runs.wgsl`.
    pub(crate) fn new(device: &wgpu::Device, source: &str) -> Self {
        let source = [source, include_str!("../collide_runs.wgsl")].join("\n");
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
            source: wgpu::ShaderSource::Wgsl(source.into()),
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

/// The buffers of a layout that collision works on.
pub(crate) struct Moving<'a> {
    pub positions: &'a [wgpu::Buffer; 2],
    pub velocities: &'a wgpu::Buffer,
    /// One word per node, not 0 for (or, in space, odd for) a pinned one.
    pub pinned: &'a wgpu::Buffer,
}

/// The state of a layout that a step of collision depends on.
pub(crate) struct Now {
    pub nodes: u32,
    pub held: u32,
    pub friction: f32,
    /// Counts the steps.
    pub turn: u32,
    /// Which of the position buffers is read.
    pub current: usize,
}

/// What collision adds to a layout while it is on.
pub(crate) struct Collision {
    params: wgpu::Buffer,
    radii: wgpu::Buffer,
    starts: wgpu::Buffer,
    sorted: wgpu::Buffer,
    sums: wgpu::Buffer,
    /// One bind group per position buffer: the step reads the one `current` names.
    binds: [wgpu::BindGroup; 2],
    tiers: Vec<Tier>,
    looks: [u32; MAX_TIERS],
    cells: u32,
    strength: f32,
}

impl Collision {
    /// `radii`, one per node, sorted into these grids with `cells` cells.
    pub(crate) fn new(
        device: &wgpu::Device,
        pipelines: &CollidePipelines,
        (tiers, cells): (Vec<collision::Tier>, u32),
        looks: [u32; MAX_TIERS],
        (radii, strength): (&[f32], f32),
        moving: &Moving,
    ) -> Self {
        let zeros = |label, words: u32, usage| {
            storage_init(device, label, &vec![0u8; words as usize * 4], usage)
        };
        let none = wgpu::BufferUsages::empty();
        let nodes = radii.len() as u32;
        let radii = storage_init(device, "collision radii", bytemuck::cast_slice(radii), none);
        let starts = zeros("collision cells", cells + 1, wgpu::BufferUsages::COPY_DST);
        let sorted = zeros("collision order", nodes * 4, none);
        let sums = zeros("collision sums", cells / BLOCK + 1, none);
        let params = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram collide params"),
            size: std::mem::size_of::<CollideParams>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let tiers = tiers.iter().map(|t| Tier {
            widest: t.widest,
            cell: t.cell,
            side: t.side,
            first: t.first,
        });
        let own = [&params, &radii, &starts, &sorted, &sums];
        Collision {
            binds: bind(device, pipelines, own, moving),
            params,
            radii,
            starts,
            sorted,
            sums,
            tiers: tiers.collect(),
            looks,
            cells,
            strength,
        }
    }

    /// After a buffer of the layout was replaced.
    pub(crate) fn bind_again(
        &mut self,
        device: &wgpu::Device,
        pipelines: &CollidePipelines,
        moving: &Moving,
    ) {
        let own = [
            &self.params,
            &self.radii,
            &self.starts,
            &self.sorted,
            &self.sums,
        ];
        self.binds = bind(device, pipelines, own, moving);
    }

    /// Record the passes, which come before the step, into `enc`.
    pub(crate) fn encode(
        &self,
        queue: &wgpu::Queue,
        enc: &mut wgpu::CommandEncoder,
        pipelines: &CollidePipelines,
        now: &Now,
    ) {
        let mut tiers = [Tier::default(); MAX_TIERS];
        tiers[..self.tiers.len()].copy_from_slice(&self.tiers);
        let params = CollideParams {
            counts: [now.nodes, now.held, self.tiers.len() as u32, self.cells],
            // Friction is what stops a node again: never count on none.
            f: [self.strength, now.friction.max(MIN_FRICTION), 0.0, 0.0],
            turn: [now.turn & 1, now.turn, 0, 0],
            tiers,
            looks: self.looks,
        };
        queue.write_buffer(&self.params, 0, bytemuck::bytes_of(&params));
        enc.clear_buffer(&self.starts, 0, None);
        for (pipeline, size) in &pipelines.passes {
            let groups = match size {
                For::Nodes => now.nodes.div_ceil(WORKGROUP_SIZE),
                For::Blocks => (self.cells / BLOCK + 1).div_ceil(BLOCKS_PER_GROUP),
                For::All => 1,
            };
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("sociogram collide"),
                timestamp_writes: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &self.binds[now.current], &[]);
            pass.dispatch_workgroups(groups, 1, 1);
        }
    }
}

fn bind(
    device: &wgpu::Device,
    pipelines: &CollidePipelines,
    [params, radii, starts, sorted, sums]: [&wgpu::Buffer; 5],
    moving: &Moving,
) -> [wgpu::BindGroup; 2] {
    [0, 1].map(|k| {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("sociogram collide bind group"),
            layout: &pipelines.layout,
            entries: &[
                entry(0, params),
                entry(1, &moving.positions[k]),
                entry(2, moving.velocities),
                entry(3, radii),
                entry(4, starts),
                entry(5, sorted),
                entry(6, moving.pinned),
                entry(7, sums),
            ],
        })
    })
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
        let source = include_str!("../collide.wgsl");
        let pipelines = self
            .collide
            .get_or_insert_with(|| CollidePipelines::new(device, source));
        let moving = Moving {
            positions: &self.positions,
            velocities: &self.velocities,
            pinned: &self.pinned,
        };
        let grids = tiers_for(radii, self.config.space_half, ENOUGH_WORK);
        let looks = [u32::MAX; MAX_TIERS];
        let on = Collision::new(device, pipelines, grids, looks, (radii, strength), &moving);
        self.collision = Some(on);
        Ok(())
    }

    /// Whether collision is on.
    pub fn has_collision(&self) -> bool {
        self.collision.is_some()
    }

    /// Record the collision passes (before the step) into `enc`.
    pub(super) fn encode_collision(&self, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder) {
        let (Some(c), Some(pipelines)) = (&self.collision, &self.collide) else {
            return;
        };
        let now = Now {
            nodes: self.node_count,
            held: self.held.map_or(u32::MAX, |(i, _)| i),
            friction: self.config.base.friction,
            turn: self.steps,
            current: self.current,
        };
        c.encode(queue, enc, pipelines, &now);
    }
}
