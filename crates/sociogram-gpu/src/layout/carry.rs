//! Keeping the motion of nodes when the graph changes: the new layout takes
//! over positions and velocities from the old one, on the GPU, so nothing is
//! read back and no frame of movement is lost.

use super::GpuLayout;

impl GpuLayout {
    /// Copy the state of the nodes of `old` into this new layout. `runs` are
    /// `(old_start, new_start, length)` blocks of nodes that stay.
    pub fn carry_over(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        old: &GpuLayout,
        runs: &[(usize, usize, usize)],
    ) {
        const STRIDE: u64 = std::mem::size_of::<[f32; 2]>() as u64;
        let mut encoder = device.create_command_encoder(&Default::default());
        for &(from, to, len) in runs {
            let (from, to, bytes) = (
                from as u64 * STRIDE,
                to as u64 * STRIDE,
                len as u64 * STRIDE,
            );
            for target in &self.positions {
                encoder.copy_buffer_to_buffer(old.positions_buffer(), from, target, to, bytes);
            }
            encoder.copy_buffer_to_buffer(&old.velocities, from, &self.velocities, to, bytes);
        }
        queue.submit([encoder.finish()]);
    }
}
