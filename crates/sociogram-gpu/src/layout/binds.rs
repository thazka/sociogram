//! The bind groups of the layout. They hold their buffers, so they are made
//! again whenever a buffer is replaced (the clusters).

use super::{bgl_entry, GpuLayout};
use wgpu::BufferBindingType::{Storage, Uniform};

/// The three layouts of the layout passes.
pub(super) struct Layouts {
    pub main: wgpu::BindGroupLayout,
    /// The sums (grid cells, then clusters) as atomics, for `accumulate`.
    pub accumulate: wgpu::BindGroupLayout,
    /// The same, read-only, for `step`.
    pub read: wgpu::BindGroupLayout,
}

impl Layouts {
    pub(super) fn new(device: &wgpu::Device) -> Self {
        let make = |label: &str, entries: &[wgpu::BindGroupLayoutEntry]| {
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some(label),
                entries,
            })
        };
        Layouts {
            main: make(
                "sociogram layout bgl",
                &[
                    bgl_entry(0, Uniform),
                    bgl_entry(1, Storage { read_only: true }),
                    bgl_entry(2, Storage { read_only: false }),
                    bgl_entry(3, Storage { read_only: false }),
                    bgl_entry(4, Storage { read_only: true }),
                    bgl_entry(5, Storage { read_only: true }),
                    bgl_entry(6, Storage { read_only: true }),
                    bgl_entry(7, Storage { read_only: true }),
                ],
            ),
            // The cell buffer is bound twice: atomics for accumulate (group 1) and
            // plain read-only data for step (group 2).
            accumulate: make(
                "sociogram sums (atomic)",
                &[bgl_entry(0, Storage { read_only: false })],
            ),
            read: make(
                "sociogram sums (read-only)",
                &[bgl_entry(0, Storage { read_only: true })],
            ),
        }
    }
}

/// Everything the bind groups point at.
pub(super) struct Buffers<'a> {
    pub params: &'a wgpu::Buffer,
    pub positions: &'a [wgpu::Buffer; 2],
    pub velocities: &'a wgpu::Buffer,
    pub csr: &'a wgpu::Buffer,
    pub pinned: &'a wgpu::Buffer,
    pub cells: &'a wgpu::Buffer,
    pub clusters: &'a super::clusters::ClusterBuffers,
}

fn entry(binding: u32, buffer: &wgpu::Buffer) -> wgpu::BindGroupEntry<'_> {
    wgpu::BindGroupEntry {
        binding,
        resource: buffer.as_entire_binding(),
    }
}

/// The two main bind groups (reading one position buffer and writing the other,
/// and the other way round) and the accumulate and step sums.
pub(super) fn make_binds(
    device: &wgpu::Device,
    layouts: &Layouts,
    b: &Buffers,
) -> ([wgpu::BindGroup; 2], wgpu::BindGroup, wgpu::BindGroup) {
    let main = |pos_in: &wgpu::Buffer, pos_out: &wgpu::Buffer| {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("sociogram layout bind"),
            layout: &layouts.main,
            entries: &[
                entry(0, b.params),
                entry(1, pos_in),
                entry(2, pos_out),
                entry(3, b.velocities),
                entry(4, b.csr),
                entry(5, b.pinned),
                entry(6, &b.clusters.ids),
                entry(7, &b.clusters.targets),
            ],
        })
    };
    let sums = |layout: &wgpu::BindGroupLayout| {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("sociogram sums bind"),
            layout,
            entries: &[entry(0, b.cells)],
        })
    };
    (
        [
            main(&b.positions[0], &b.positions[1]),
            main(&b.positions[1], &b.positions[0]),
        ],
        sums(&layouts.accumulate),
        sums(&layouts.read),
    )
}

impl GpuLayout {
    /// Make the bind groups again after a buffer was replaced.
    pub(super) fn rebuild_binds(&mut self, device: &wgpu::Device) {
        let (binds, acc, read) = make_binds(
            device,
            &self.layouts,
            &Buffers {
                params: &self.params,
                positions: &self.positions,
                velocities: &self.velocities,
                csr: &self.csr,
                pinned: &self.pinned,
                cells: &self.cells,
                clusters: &self.clusters,
            },
        );
        (self.binds, self.cells_acc_bind, self.cells_ro_bind) = (binds, acc, read);
    }
}
