//! The force-directed layout in space. It does what [`GpuLayout`] does in the
//! plane, with one more coordinate: a separate shader and separate buffers, so
//! that flat graphs pay nothing for it.
//!
//! [`GpuLayout`]: crate::GpuLayout

use crate::context::GpuError;
use crate::layout::collision::{CollidePipelines, Collision};
use crate::layout::{bgl_entry, storage_init, MAX_GPU_NODES};
use bytemuck::{Pod, Zeroable};
use sociogram_core::{Graph, LayoutConfig};
use wgpu::BufferBindingType::{Storage, Uniform};
use wgpu::BufferUsages;

mod clusters;
mod collision;
mod control;

const WORKGROUP_SIZE: u32 = 64;
/// As in the shader: cells a side of the finest of the four levels.
const GRID: u32 = 32;
const CELLS: u32 = GRID * GRID * GRID;
/// The cells of all levels.
const ALL_CELLS: u32 = CELLS + CELLS / 8 + CELLS / 64 + CELLS / 512;
/// From this many nodes on, the push from afar is worked out once per cell that
/// has nodes, not once per node (measured: even at about 30,000).
const PER_CELL_FROM: usize = 30_000;
/// How much larger than the graph the grid is. A tighter grid is more precise,
/// but more of its cells have nodes, which costs time in large graphs.
const MARGIN: f32 = 1.05;
const MARGIN_PER_CELL: f32 = 1.5;
/// A position or a velocity: three numbers and one that is unused.
const STRIDE: u64 = 16;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Params {
    counts: [u32; 4],
    a: [f32; 4],
    b: [f32; 4],
    held: [f32; 4],
    clusters: [f32; 4],
}

pub struct GpuLayout3 {
    config: LayoutConfig,
    space_half: f32,
    node_count: u32,
    per_cell: bool,
    alpha: f32,
    params: wgpu::Buffer,
    /// Double buffered, like in the plane.
    positions: [wgpu::Buffer; 2],
    current: usize,
    velocities: wgpu::Buffer,
    csr: wgpu::Buffer,
    /// What `words` says, on the GPU.
    nodes: wgpu::Buffer,
    /// One word per node, 1 for a pinned one plus twice its cluster (counted
    /// from 1, 0 for none), then four per cluster: its place, and whether it
    /// has one. A step already uses as many buffers as WebGPU guarantees, so
    /// all of this shares one.
    words: Vec<u32>,
    cluster_strength: f32,
    /// Sums of the grid cells, then of the clusters.
    cells: wgpu::Buffer,
    field: wgpu::Buffer,
    /// The largest coordinate: read by a step, and found by it for the next.
    extent: wgpu::Buffer,
    next_extent: wgpu::Buffer,
    main_layout: wgpu::BindGroupLayout,
    main: [wgpu::BindGroup; 2],
    accumulate: Pass,
    far: Pass,
    step: Pass,
    held: Option<(u32, [f32; 3])>,
    heat_floor: f32,
    /// Made the first time collision is used.
    collide: Option<CollidePipelines>,
    collision: Option<Collision>,
    /// Counts the steps, so that collision can take turns.
    steps: u32,
}

/// A pipeline and the buffers only it needs.
struct Pass {
    pipeline: wgpu::ComputePipeline,
    layout: wgpu::BindGroupLayout,
    own: wgpu::BindGroup,
}

fn bind(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    buffers: &[&wgpu::Buffer],
) -> wgpu::BindGroup {
    let entries: Vec<_> = (0..)
        .zip(buffers)
        .map(|(binding, b)| wgpu::BindGroupEntry {
            binding,
            resource: b.as_entire_binding(),
        })
        .collect();
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("sociogram layout3"),
        layout,
        entries: &entries,
    })
}

/// Buffers start out as zeros.
fn zeros(device: &wgpu::Device, label: &str, bytes: u64, usage: BufferUsages) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some(label),
        size: bytes.max(STRIDE),
        usage: usage | BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}

/// Room for the sums of the grid cells and of this many clusters.
fn sums(device: &wgpu::Device, clusters: usize) -> wgpu::Buffer {
    let entries = u64::from(ALL_CELLS) + clusters as u64;
    zeros(device, "cells3", entries * 16, BufferUsages::STORAGE)
}

fn padded(p: &[f32; 3]) -> [f32; 4] {
    [p[0], p[1], p[2], 0.0]
}

impl GpuLayout3 {
    /// A layout of `graph` that starts from these positions (one per node). The
    /// nodes stay within `space_half` of the middle on every axis.
    pub fn new(
        device: &wgpu::Device,
        graph: &Graph,
        positions: &[[f32; 3]],
        config: LayoutConfig,
        space_half: f32,
    ) -> Result<Self, GpuError> {
        let n = graph.node_count();
        let invalid = |message: String| Err(GpuError::InvalidInput(message));
        if n > MAX_GPU_NODES {
            return invalid(format!(
                "{n} nodes exceeds the GPU layout limit of {MAX_GPU_NODES}"
            ));
        }
        if positions.len() != n {
            return invalid(format!(
                "a layout of {n} nodes needs as many positions, not {}",
                positions.len()
            ));
        }
        if positions.iter().flatten().any(|v| !v.is_finite()) {
            return invalid("positions must be finite numbers".into());
        }
        if !(space_half.is_finite() && space_half > 0.0) {
            return invalid("space_half must be a positive finite number".into());
        }
        config.validate().map_err(|e| GpuError::InvalidInput(e.0))?;

        let per_cell = n >= PER_CELL_FROM;
        let both = BufferUsages::COPY_SRC | BufferUsages::COPY_DST;
        let start: Vec<[f32; 4]> = positions.iter().map(padded).collect();
        let start: &[u8] = bytemuck::cast_slice(&start);
        let positions_of = |label: &str| storage_init(device, label, start, both);
        let zeros = |label: &str, bytes, usage| zeros(device, label, bytes, usage);
        let buffers = [positions_of("positions3 A"), positions_of("positions3 B")];
        let velocities = zeros(
            "velocities3",
            n as u64 * STRIDE,
            BufferUsages::STORAGE | both,
        );
        let nodes = zeros("nodes3", n as u64 * 4, BufferUsages::STORAGE);
        let cells = sums(device, 0);
        let field = if per_cell { u64::from(CELLS) * 48 } else { 0 };
        let field = zeros("field3", field, BufferUsages::STORAGE);
        let params = std::mem::size_of::<Params>() as u64;
        let params = zeros("params3", params, BufferUsages::UNIFORM);
        let csr: Vec<u32> = [graph.offsets(), graph.neighbors()].concat();
        let csr = bytemuck::cast_slice(&csr);
        let csr = storage_init(device, "csr3", csr, BufferUsages::empty());
        let largest = positions.iter().flatten().fold(0f32, |a, v| a.max(v.abs()));
        let largest = [largest.min(space_half).ceil() as u32, 0, 0, 0];
        let next_extent = storage_init(device, "extent3", bytemuck::cast_slice(&largest), both);
        let extent = zeros("extent3 in use", STRIDE, BufferUsages::UNIFORM);

        let bgl = |entries: &[wgpu::BufferBindingType]| {
            let entries: Vec<_> = (0..)
                .zip(entries)
                .map(|(k, &ty)| bgl_entry(k, ty))
                .collect();
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("sociogram layout3"),
                entries: &entries,
            })
        };
        let (read, write) = (Storage { read_only: true }, Storage { read_only: false });
        let main_layout = bgl(&[Uniform, read, write, write, read, read, Uniform]);
        let main = [0, 1].map(|k| {
            let (from, to) = (&buffers[k], &buffers[1 - k]);
            let all = [&params, from, to, &velocities, &csr, &nodes, &extent];
            bind(device, &main_layout, &all)
        });

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("sociogram layout3 shader"),
            source: wgpu::ShaderSource::Wgsl(include_str!("layout3.wgsl").into()),
        });
        let pass = |entry: &str, own: &[(wgpu::BufferBindingType, &wgpu::Buffer)]| {
            let (types, buffers): (Vec<_>, Vec<_>) = own.iter().copied().unzip();
            let own_layout = bgl(&types);
            let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some(entry),
                bind_group_layouts: &[Some(&main_layout), Some(&own_layout)],
                immediate_size: 0,
            });
            let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: Some(&layout),
                module: &shader,
                entry_point: Some(entry),
                compilation_options: Default::default(),
                cache: None,
            });
            Pass {
                pipeline,
                own: bind(device, &own_layout, &buffers),
                layout: own_layout,
            }
        };
        Ok(GpuLayout3 {
            accumulate: pass("accumulate", &[(write, &cells)]),
            far: pass("far", &[(read, &cells), (write, &field)]),
            step: pass(
                "step",
                &[(read, &cells), (read, &field), (write, &next_extent)],
            ),
            config,
            space_half,
            node_count: n as u32,
            per_cell,
            alpha: 1.0,
            params,
            positions: buffers,
            current: 0,
            velocities,
            csr,
            nodes,
            words: vec![0; n],
            cluster_strength: 0.0,
            cells,
            field,
            extent,
            next_extent,
            main_layout,
            main,
            held: None,
            heat_floor: 0.0,
            collide: None,
            collision: None,
            steps: 0,
        })
    }

    /// Buffer holding the latest positions (`array<vec4<f32>>`). It changes
    /// after every step.
    pub fn positions_buffer(&self) -> &wgpu::Buffer {
        &self.positions[self.current]
    }

    fn dispatch(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, held_only: bool) {
        if self.node_count == 0 {
            return;
        }
        let c = self.config;
        let (held, [x, y, z]) = self.held.unwrap_or((u32::MAX, [0.0; 3]));
        let margin = if self.per_cell {
            MARGIN_PER_CELL
        } else {
            MARGIN
        };
        let flag = u32::from;
        let params = Params {
            counts: [self.node_count, held, flag(held_only), flag(self.per_cell)],
            a: [c.gravity, c.repulsion, c.link_spring, c.link_distance],
            b: [c.friction, self.alpha, self.space_half, c.center],
            held: [x, y, z, margin],
            clusters: [self.cluster_strength, 0.0, 0.0, 0.0],
        };
        queue.write_buffer(&self.params, 0, bytemuck::bytes_of(&params));

        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(&self.next_extent, 0, &self.extent, 0, STRIDE);
        encoder.clear_buffer(&self.next_extent, 0, None);
        if !held_only {
            encoder.clear_buffer(&self.cells, 0, None);
            self.encode_collision(queue, &mut encoder);
        }
        let mut run = |pass: &Pass, items: u32| {
            let mut p = encoder.begin_compute_pass(&Default::default());
            p.set_pipeline(&pass.pipeline);
            p.set_bind_group(0, &self.main[self.current], &[]);
            p.set_bind_group(1, &pass.own, &[]);
            p.dispatch_workgroups(items.div_ceil(WORKGROUP_SIZE), 1, 1);
        };
        if !held_only {
            run(&self.accumulate, self.node_count);
            if self.per_cell {
                run(&self.far, CELLS);
            }
        }
        run(&self.step, self.node_count);
        queue.submit([encoder.finish()]);
        self.current = 1 - self.current;
    }

    /// Run one layout iteration and submit it.
    pub fn step(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) {
        self.dispatch(device, queue, false);
        self.steps = self.steps.wrapping_add(1);
        self.alpha *= 1.0 - self.config.alpha_decay;
        if self.held.is_some() {
            self.alpha = self.alpha.max(self.heat_floor);
        }
    }

    /// Move only the held node; see `GpuLayout::step_held_only`.
    pub fn step_held_only(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) {
        if self.held.is_some() {
            self.dispatch(device, queue, true);
        }
    }
}
