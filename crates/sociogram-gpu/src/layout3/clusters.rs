//! Clusters in space: what `GpuLayout::set_clusters` does in the plane.

use super::{bind, sums, GpuLayout3};
use crate::context::GpuError;
use crate::layout::storage_init;
use sociogram_core::clusters::{check_clusters, NO_CLUSTER};
use wgpu::BufferUsages;

impl GpuLayout3 {
    /// Give the nodes their clusters; see `GpuLayout::set_clusters`. Pinned
    /// nodes stay pinned. On error nothing changes.
    pub fn set_clusters(
        &mut self,
        device: &wgpu::Device,
        ids: &[u32],
        count: usize,
        fixed: &[[f32; 3]],
        strength: f32,
    ) -> Result<(), GpuError> {
        let n = self.node_count as usize;
        check_clusters(n, ids, count, fixed, strength).map_err(|e| GpuError::InvalidInput(e.0))?;
        let (count, strength) = if ids.is_empty() {
            (0, 0.0)
        } else {
            (count, strength)
        };
        self.words.truncate(n);
        for (i, word) in self.words.iter_mut().enumerate() {
            // `NO_CLUSTER` becomes 0.
            let cluster = ids.get(i).copied().unwrap_or(NO_CLUSTER).wrapping_add(1);
            *word = (*word & 1) | (cluster << 1);
        }
        self.words.extend(
            (0..count).flat_map(|c| match fixed.get(c).filter(|p| !p[0].is_nan()) {
                Some(p) => [p[0].to_bits(), p[1].to_bits(), p[2].to_bits(), 1],
                None => [0; 4],
            }),
        );
        self.cluster_strength = strength;
        let words = bytemuck::cast_slice(&self.words);
        self.nodes = storage_init(device, "nodes3", words, BufferUsages::COPY_DST);
        self.cells = sums(device, count);
        self.bind_again(device);
        Ok(())
    }

    pub fn cluster_count(&self) -> usize {
        (self.words.len() - self.node_count as usize) / 4
    }

    /// After a buffer was replaced.
    fn bind_again(&mut self, device: &wgpu::Device) {
        self.main = [0, 1].map(|k| {
            let all = [
                &self.params,
                &self.positions[k],
                &self.positions[1 - k],
                &self.velocities,
                &self.csr,
                &self.nodes,
                &self.extent,
            ];
            bind(device, &self.main_layout, &all)
        });
        let (cells, field) = (&self.cells, &self.field);
        self.accumulate.own = bind(device, &self.accumulate.layout, &[cells]);
        self.far.own = bind(device, &self.far.layout, &[cells, field]);
        let step = [cells, field, &self.next_extent];
        self.step.own = bind(device, &self.step.layout, &step);
        self.bind_collision_again(device);
    }
}
