use crate::context::GpuError;
use bytemuck::{Pod, Zeroable};
use sociogram_core::grid_layout::total_cells;
use sociogram_core::{Graph, GridLayoutConfig, LayoutConfig};
use wgpu::util::DeviceExt;

mod binds;
mod carry;
mod clusters;
mod collision;

use binds::{make_binds, Buffers, Layouts};
use clusters::ClusterBuffers;
pub use clusters::{check_clusters, MAX_CLUSTERS, MAX_CLUSTER_STRENGTH};
pub use collision::MAX_COLLISION_STRENGTH;
use collision::{CollidePipelines, Collision};

/// Per-cell fixed-point sums are `i32`; this many nodes in a single cell
/// (`FIXED_SCALE` = 4096 per node) is the most that cannot overflow.
pub const MAX_GPU_NODES: usize = 500_000;
const WORKGROUP_SIZE: u32 = 64;
/// One `vec4<i32>` per cell: count, sum_x, sum_y, unused.
const CELL_BYTES: usize = 16;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Params {
    counts: [u32; 4],
    a: [f32; 4],
    b: [f32; 4],
    held: [f32; 4],
    /// Cluster strength, cluster count, unused.
    c: [f32; 4],
    /// Number of grid cells; the cluster sums follow them in the same buffer.
    d: [u32; 4],
}

/// Force-directed layout running on the GPU. Positions are double buffered:
/// each step reads one buffer and writes the other, so results do not depend
/// on thread scheduling.
pub struct GpuLayout {
    config: GridLayoutConfig,
    node_count: u32,
    alpha: f32,
    /// Steps taken so far (it wraps round).
    steps: u32,
    params: wgpu::Buffer,
    positions: [wgpu::Buffer; 2],
    cells: wgpu::Buffer,
    binds: [wgpu::BindGroup; 2],
    cells_acc_bind: wgpu::BindGroup,
    cells_ro_bind: wgpu::BindGroup,
    accumulate: wgpu::ComputePipeline,
    step: wgpu::ComputePipeline,
    /// Index into `positions` of the buffer holding the latest positions.
    current: usize,
    /// One word per node (0 or 1): pinned nodes ignore the forces.
    pinned: wgpu::Buffer,
    /// A node held at a world position (a drag), with the heat floor kept while held.
    held: Option<(u32, [f32; 2])>,
    heat_floor: f32,
    /// Kept to hand the motion over to a layout of a changed graph.
    velocities: wgpu::Buffer,
    csr: wgpu::Buffer,
    layouts: Layouts,
    clusters: ClusterBuffers,
    cluster_count: u32,
    cluster_strength: f32,
    /// Made the first time collision is switched on.
    collide: Option<CollidePipelines>,
    collision: Option<Collision>,
}

fn storage_init(
    device: &wgpu::Device,
    label: &str,
    bytes: &[u8],
    extra: wgpu::BufferUsages,
) -> wgpu::Buffer {
    // Zero-sized buffers cannot be bound, so pad empty data to one vec4.
    let padded;
    let contents = if bytes.is_empty() {
        padded = [0u8; 16];
        &padded[..]
    } else {
        bytes
    };
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some(label),
        contents,
        usage: wgpu::BufferUsages::STORAGE | extra,
    })
}

fn bgl_entry(binding: u32, ty: wgpu::BufferBindingType) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility: wgpu::ShaderStages::COMPUTE,
        ty: wgpu::BindingType::Buffer {
            ty,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
        count: None,
    }
}

impl GpuLayout {
    pub fn new(
        device: &wgpu::Device,
        graph: &Graph,
        config: GridLayoutConfig,
    ) -> Result<Self, GpuError> {
        let n = graph.node_count();
        if n > MAX_GPU_NODES {
            return Err(GpuError::InvalidInput(format!(
                "{n} nodes exceeds the GPU layout limit of {MAX_GPU_NODES}"
            )));
        }
        config.validate().map_err(|e| GpuError::InvalidInput(e.0))?;

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("sociogram layout shader"),
            source: wgpu::ShaderSource::Wgsl(include_str!("layout.wgsl").into()),
        });

        let layouts = Layouts::new(device);
        let acc_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sociogram accumulate layout"),
            bind_group_layouts: &[Some(&layouts.main), Some(&layouts.accumulate)],
            immediate_size: 0,
        });
        let step_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sociogram step layout"),
            bind_group_layouts: &[Some(&layouts.main), None, Some(&layouts.read)],
            immediate_size: 0,
        });
        let make = |entry: &str, layout: &wgpu::PipelineLayout| {
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: Some(layout),
                module: &shader,
                entry_point: Some(entry),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        let accumulate = make("accumulate", &acc_layout);
        let step = make("step", &step_layout);

        let params = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram layout params"),
            size: std::mem::size_of::<Params>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let pos_bytes: &[u8] = bytemuck::cast_slice(graph.positions());
        let both = wgpu::BufferUsages::COPY_SRC | wgpu::BufferUsages::COPY_DST;
        let positions = [
            storage_init(device, "positions A", pos_bytes, both),
            storage_init(device, "positions B", pos_bytes, both),
        ];
        let vel = storage_init(
            device,
            "velocities",
            &vec![0u8; n * std::mem::size_of::<[f32; 2]>()],
            both,
        );
        let cells = storage_init(
            device,
            "cells",
            &vec![0u8; total_cells(config.grid_dim) * CELL_BYTES],
            wgpu::BufferUsages::COPY_DST,
        );
        // The row offsets, then the neighbours: one buffer, as the shader may
        // use few storage buffers.
        let csr: Vec<u32> = graph
            .offsets()
            .iter()
            .chain(graph.neighbors())
            .copied()
            .collect();
        let csr = storage_init(
            device,
            "csr",
            bytemuck::cast_slice(&csr),
            wgpu::BufferUsages::empty(),
        );

        let pinned = storage_init(
            device,
            "pinned flags",
            &vec![0u8; n * std::mem::size_of::<u32>()],
            wgpu::BufferUsages::COPY_DST,
        );

        let clusters = ClusterBuffers::none(device, n);
        let (binds, cells_acc_bind, cells_ro_bind) = make_binds(
            device,
            &layouts,
            &Buffers {
                params: &params,
                positions: &positions,
                velocities: &vel,
                csr: &csr,
                pinned: &pinned,
                cells: &cells,
                clusters: &clusters,
            },
        );

        Ok(GpuLayout {
            config,
            node_count: n as u32,
            alpha: 1.0,
            steps: 0,
            params,
            positions,
            cells,
            binds,
            cells_acc_bind,
            cells_ro_bind,
            accumulate,
            step,
            current: 0,
            pinned,
            held: None,
            heat_floor: 0.0,
            velocities: vel,
            csr,
            layouts,
            clusters,
            cluster_count: 0,
            cluster_strength: 0.0,
            collide: None,
            collision: None,
        })
    }

    /// Half the side of the square the layout works in.
    pub fn space_half(&self) -> f32 {
        self.config.space_half
    }

    pub fn alpha(&self) -> f32 {
        self.alpha
    }

    pub fn is_settled(&self) -> bool {
        self.held.is_none() && self.alpha < self.config.base.alpha_min
    }

    pub fn node_count(&self) -> usize {
        self.node_count as usize
    }

    /// Buffer holding the latest positions (`array<vec2<f32>>`), usable as a
    /// storage buffer by the renderer. It changes after every `step`.
    pub fn positions_buffer(&self) -> &wgpu::Buffer {
        &self.positions[self.current]
    }

    /// Upload the parameters and run both passes once. `held_only` moves just
    /// the held node: everything else, and every velocity, stays as it is.
    fn dispatch(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, held_only: bool) {
        let c = self.config.base;
        if self.node_count == 0 {
            return;
        }
        let (held_index, held_xy) = self.held.unwrap_or((u32::MAX, [0.0; 2]));
        let params = Params {
            counts: [
                self.node_count,
                self.config.grid_dim,
                held_index,
                held_only as u32,
            ],
            a: [c.gravity, c.repulsion, c.link_spring, c.link_distance],
            b: [c.friction, self.alpha, self.config.space_half, c.center],
            held: [held_xy[0], held_xy[1], 0.0, 0.0],
            c: [self.cluster_strength, self.cluster_count as f32, 0.0, 0.0],
            d: [total_cells(self.config.grid_dim) as u32, 0, 0, 0],
        };
        queue.write_buffer(&self.params, 0, bytemuck::bytes_of(&params));

        let groups = self.node_count.div_ceil(WORKGROUP_SIZE);
        let mut enc = device.create_command_encoder(&Default::default());
        enc.clear_buffer(&self.cells, 0, None);
        // Two passes: the cell buffer is written with atomics in the first
        // and read as plain data in the second, which must not share a
        // usage scope.
        {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("sociogram accumulate"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.accumulate);
            pass.set_bind_group(0, &self.binds[self.current], &[]);
            pass.set_bind_group(1, &self.cells_acc_bind, &[]);
            pass.dispatch_workgroups(groups, 1, 1);
        }
        if !held_only {
            self.encode_collision(queue, &mut enc);
        }
        {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("sociogram step"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.step);
            pass.set_bind_group(0, &self.binds[self.current], &[]);
            pass.set_bind_group(2, &self.cells_ro_bind, &[]);
            pass.dispatch_workgroups(groups, 1, 1);
        }
        queue.submit([enc.finish()]);
        self.current = 1 - self.current;
    }

    /// Run one layout iteration and submit it. Each call uploads its own
    /// parameters, so several steps per frame are several calls.
    pub fn step(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) {
        self.dispatch(device, queue, false);
        self.steps = self.steps.wrapping_add(1);
        self.alpha *= 1.0 - self.config.base.alpha_decay;
        if self.held.is_some() {
            // While a node is held the layout stays warm (a floor under alpha).
            self.alpha = self.alpha.max(self.heat_floor);
        }
    }

    /// Move only the held node to its target; everything else, the energy and
    /// all velocities stay as they are. Does nothing without a hold.
    pub fn step_held_only(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) {
        if self.held.is_some() {
            self.dispatch(device, queue, true);
        }
    }

    /// The force settings in use.
    pub fn settings(&self) -> LayoutConfig {
        self.config.base
    }

    /// Replace the force settings; used from the next step. On error nothing changes.
    pub fn set_settings(&mut self, settings: LayoutConfig) -> Result<(), GpuError> {
        settings
            .validate()
            .map_err(|e| GpuError::InvalidInput(e.0))?;
        self.config.base = settings;
        Ok(())
    }

    /// Set the layout energy (alpha), clamped to 0..=1.
    pub fn set_energy(&mut self, energy: f32) {
        self.alpha = if energy.is_nan() {
            0.0
        } else {
            energy.clamp(0.0, 1.0)
        };
    }

    /// Block until the GPU is idle and copy the latest positions back.
    /// Native only (it polls the device); intended for tests and tooling.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn read_positions(&self, device: &wgpu::Device, queue: &wgpu::Queue) -> Vec<[f32; 2]> {
        let size = self.node_count as u64 * std::mem::size_of::<[f32; 2]>() as u64;
        if size == 0 {
            return Vec::new();
        }
        let staging = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("positions readback"),
            size,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut enc = device.create_command_encoder(&Default::default());
        enc.copy_buffer_to_buffer(self.positions_buffer(), 0, &staging, 0, size);
        queue.submit([enc.finish()]);

        let slice = staging.slice(..);
        slice.map_async(wgpu::MapMode::Read, |r| r.unwrap());
        device
            .poll(wgpu::PollType::wait_indefinitely())
            .expect("device poll failed");
        let mapped = slice.get_mapped_range().expect("mapped range");
        let out = bytemuck::pod_collect_to_vec::<u8, [f32; 2]>(&mapped);
        drop(mapped);
        out
    }
}

impl GpuLayout {
    /// Restart the cooling schedule so the layout moves again (for example
    /// after the data or the settings changed).
    pub fn reheat(&mut self) {
        self.alpha = 1.0;
    }

    /// Pin exactly these nodes (an empty slice unpins everything). Pinned nodes
    /// do not move from the forces but still push and pull the others.
    pub fn set_pinned(&mut self, queue: &wgpu::Queue, indices: &[u32]) -> Result<(), GpuError> {
        if let Some(&bad) = indices.iter().find(|&&i| i >= self.node_count) {
            return Err(GpuError::InvalidInput(format!(
                "pinned node {bad} is out of range ({} nodes)",
                self.node_count
            )));
        }
        if self.node_count == 0 {
            return Ok(());
        }
        let mut flags = vec![0u32; self.node_count as usize];
        for &i in indices {
            flags[i as usize] = 1;
        }
        queue.write_buffer(&self.pinned, 0, bytemuck::cast_slice(&flags));
        Ok(())
    }

    /// Hold one node at `world` (a drag). Alpha is raised to at least `heat`
    /// (0..=1) and kept there until [`GpuLayout::release`], so the layout
    /// around the node reacts. Call again on every pointer move.
    pub fn hold(&mut self, index: u32, world: [f32; 2], heat: f32) -> Result<(), GpuError> {
        if index >= self.node_count {
            return Err(GpuError::InvalidInput(format!(
                "held node {index} is out of range ({} nodes)",
                self.node_count
            )));
        }
        if !(world[0].is_finite() && world[1].is_finite()) {
            return Err(GpuError::InvalidInput("held position is not finite".into()));
        }
        if !(0.0..=1.0).contains(&heat) {
            return Err(GpuError::InvalidInput(format!(
                "drag heat {heat} is not in 0..=1"
            )));
        }
        self.held = Some((index, world));
        self.heat_floor = heat;
        self.alpha = self.alpha.max(heat);
        Ok(())
    }

    /// End a hold: the node obeys the forces again (unless it is pinned).
    pub fn release(&mut self) {
        self.held = None;
        self.heat_floor = 0.0;
    }

    pub fn has_hold(&self) -> bool {
        self.held.is_some()
    }
}
