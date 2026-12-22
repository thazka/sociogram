//! Collision in the GPU layout: overlapping nodes push each other apart (see
//! `collide.wgsl`). It runs as its own passes with its own bindings, between
//! the grid sums and the step, and a layout without collision pays nothing.

use super::{bgl_entry, storage_init, GpuError, GpuLayout, WORKGROUP_SIZE};

/// Largest collision strength accepted.
pub const MAX_COLLISION_STRENGTH: f32 = 1.0;
/// Most cells per side of the collision grid (one word per cell).
const MAX_SIDE: u32 = 1024;
/// The friction collision assumes at least (without any, a push would never stop).
const MIN_FRICTION: f32 = 0.05;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct CollideParams {
    counts: [u32; 4],
    f: [f32; 4],
}

/// The pipelines, made the first time collision is used.
pub(super) struct CollidePipelines {
    layout: wgpu::BindGroupLayout,
    build: wgpu::ComputePipeline,
    push: wgpu::ComputePipeline,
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
            build: make("build"),
            push: make("push"),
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
    head: wgpu::Buffer,
    /// One bind group per position buffer: the step reads the one `current` names.
    binds: [wgpu::BindGroup; 2],
    side: u32,
    cell_size: f32,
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
        // Cells at least as wide as the widest pair; more cells than the cap just get wider.
        let space = 2.0 * self.config.space_half;
        let side = ((space / (2.0 * widest)).floor() as u32).clamp(1, MAX_SIDE);
        let radii = storage_init(
            device,
            "collision radii",
            bytemuck::cast_slice(radii),
            wgpu::BufferUsages::empty(),
        );
        let head = storage_init(
            device,
            "collision cells",
            &vec![0u8; (side * side) as usize * 4],
            wgpu::BufferUsages::COPY_DST,
        );
        let next = storage_init(
            device,
            "collision links",
            &vec![0u8; self.node_count as usize * 4],
            wgpu::BufferUsages::empty(),
        );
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
                    entry(4, &head),
                    entry(5, &next),
                    entry(6, &self.pinned),
                ],
            })
        };
        self.collision = Some(Collision {
            binds: [bind(&self.positions[0]), bind(&self.positions[1])],
            params,
            head,
            side,
            cell_size: space / side as f32,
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
        let params = CollideParams {
            counts: [self.node_count, c.side, held, 0],
            f: [
                c.strength,
                self.config.space_half,
                c.cell_size,
                // Friction is what stops a node again: never count on none.
                self.config.base.friction.max(MIN_FRICTION),
            ],
        };
        queue.write_buffer(&c.params, 0, bytemuck::bytes_of(&params));
        enc.clear_buffer(&c.head, 0, None);
        let groups = self.node_count.div_ceil(WORKGROUP_SIZE);
        for (label, pipeline) in [("collide build", &p.build), ("collide push", &p.push)] {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some(label),
                timestamp_writes: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &c.binds[self.current], &[]);
            pass.dispatch_workgroups(groups, 1, 1);
        }
    }
}
