//! Clusters in the GPU layout: every node of a cluster is pulled to the
//! cluster's centre, which is the centre of mass of its nodes (summed on the
//! GPU in every step) or a place the host fixed. Nodes without a cluster are
//! left alone, and a layout without clusters pays nothing for any of this.

use super::{storage_init, GpuError, GpuLayout, MAX_GPU_NODES};
use sociogram_core::clusters::{check_clusters, MAX_CLUSTER_STRENGTH, NO_CLUSTER};
use sociogram_core::grid_layout::total_cells;

/// Bytes per entry (a grid cell or a cluster) of the sums buffer: count, sum x, sum y, unused.
const SUM_BYTES: usize = 16;

/// The buffers the clusters add to the layout.
pub(super) struct ClusterBuffers {
    pub ids: wgpu::Buffer,
    pub targets: wgpu::Buffer,
}

impl ClusterBuffers {
    /// No clusters: every node has none.
    pub(super) fn none(device: &wgpu::Device, nodes: usize) -> Self {
        Self::new(device, &vec![NO_CLUSTER; nodes], &[])
    }

    fn new(device: &wgpu::Device, ids: &[u32], fixed: &[[f32; 3]]) -> Self {
        let targets: Vec<[f32; 4]> = fixed.iter().map(|f| [f[0], f[1], f[2], 0.0]).collect();
        ClusterBuffers {
            ids: storage_init(
                device,
                "cluster ids",
                bytemuck::cast_slice(ids),
                wgpu::BufferUsages::empty(),
            ),
            targets: storage_init(
                device,
                "cluster targets",
                bytemuck::cast_slice(&targets),
                wgpu::BufferUsages::empty(),
            ),
        }
    }
}

impl GpuLayout {
    /// Give the nodes their clusters: `ids` has one entry per node, a cluster
    /// number below `count` or [`NO_CLUSTER`]. `fixed` holds a place per cluster
    /// (`NaN` for none: its centre of mass is used), or nothing. The pull is
    /// `strength` times the distance, scaled by the energy, like gravity.
    /// Empty `ids` take all nodes out of clusters. On error nothing changes.
    pub fn set_clusters(
        &mut self,
        device: &wgpu::Device,
        ids: &[u32],
        count: usize,
        fixed: &[[f32; 2]],
        strength: f32,
    ) -> Result<(), GpuError> {
        if ids.is_empty() {
            self.clusters = ClusterBuffers::none(device, self.node_count as usize);
            self.cluster_count = 0;
            self.cluster_strength = 0.0;
            self.resize_cells(device);
            self.rebuild_binds(device);
            return Ok(());
        }
        check_clusters(self.node_count as usize, ids, count, fixed, strength)
            .map_err(|e| GpuError::InvalidInput(e.0))?;
        debug_assert!(self.node_count as usize <= MAX_GPU_NODES);
        let places: Vec<[f32; 3]> = (0..count)
            .map(|i| match fixed.get(i) {
                Some(p) if !p[0].is_nan() => [p[0], p[1], 1.0],
                _ => [0.0, 0.0, 0.0],
            })
            .collect();
        self.clusters = ClusterBuffers::new(device, ids, &places);
        self.cluster_count = count as u32;
        self.cluster_strength = strength;
        self.resize_cells(device);
        self.rebuild_binds(device);
        Ok(())
    }

    /// The sums buffer holds the grid cells and then one entry per cluster.
    fn resize_cells(&mut self, device: &wgpu::Device) {
        let entries = total_cells(self.config.grid_dim) + self.cluster_count as usize;
        self.cells = storage_init(
            device,
            "cells",
            &vec![0u8; entries * SUM_BYTES],
            wgpu::BufferUsages::COPY_DST,
        );
    }

    /// Change the pull alone (no buffers are rebuilt).
    pub fn set_cluster_strength(&mut self, strength: f32) -> Result<(), GpuError> {
        if !strength.is_finite() || !(0.0..=MAX_CLUSTER_STRENGTH).contains(&strength) {
            return Err(GpuError::InvalidInput(format!(
                "cluster strength must be from 0 to {MAX_CLUSTER_STRENGTH}"
            )));
        }
        self.cluster_strength = strength;
        Ok(())
    }

    pub fn cluster_count(&self) -> usize {
        self.cluster_count as usize
    }
}
