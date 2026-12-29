//! What the host changes between steps, and how motion is handed over.

use super::{GpuLayout3, STRIDE};
use crate::context::GpuError;
use sociogram_core::LayoutConfig;

fn invalid(message: String) -> GpuError {
    GpuError::InvalidInput(message)
}

impl GpuLayout3 {
    pub fn node_count(&self) -> usize {
        self.node_count as usize
    }

    /// Half the side of the cube the layout works in.
    pub fn space_half(&self) -> f32 {
        self.space_half
    }

    /// The energy, 0..=1.
    pub fn alpha(&self) -> f32 {
        self.alpha
    }

    pub fn is_settled(&self) -> bool {
        self.held.is_none() && self.alpha < self.config.alpha_min
    }

    /// Set the energy, clamped to 0..=1.
    pub fn set_energy(&mut self, energy: f32) {
        self.alpha = if energy.is_nan() {
            0.0
        } else {
            energy.clamp(0.0, 1.0)
        };
    }

    pub fn settings(&self) -> LayoutConfig {
        self.config
    }

    /// Replace the force settings; used from the next step. On error nothing changes.
    pub fn set_settings(&mut self, settings: LayoutConfig) -> Result<(), GpuError> {
        settings.validate().map_err(|e| invalid(e.0))?;
        self.config = settings;
        Ok(())
    }

    fn check_node(&self, what: &str, index: u32) -> Result<(), GpuError> {
        if index < self.node_count {
            return Ok(());
        }
        let n = self.node_count;
        Err(invalid(format!(
            "{what} node {index} is out of range ({n} nodes)"
        )))
    }

    /// Pin exactly these nodes; see `GpuLayout::set_pinned`.
    pub fn set_pinned(&mut self, queue: &wgpu::Queue, indices: &[u32]) -> Result<(), GpuError> {
        for &i in indices {
            self.check_node("pinned", i)?;
        }
        let words = &mut self.words[..self.node_count as usize];
        for word in &mut *words {
            *word &= !1;
        }
        for &i in indices {
            words[i as usize] |= 1;
        }
        if !words.is_empty() {
            queue.write_buffer(&self.nodes, 0, bytemuck::cast_slice(words));
        }
        Ok(())
    }

    /// Hold one node at `world` (a drag); see `GpuLayout::hold`.
    pub fn hold(&mut self, index: u32, world: [f32; 3], heat: f32) -> Result<(), GpuError> {
        self.check_node("held", index)?;
        if world.iter().any(|v| !v.is_finite()) {
            return Err(invalid("held position is not finite".into()));
        }
        if !(0.0..=1.0).contains(&heat) {
            return Err(invalid(format!("drag heat {heat} is not in 0..=1")));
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

    /// Copy the state of the nodes of `old` into this new layout. `runs` are
    /// `(old_start, new_start, length)` blocks of nodes that stay.
    pub fn carry_over(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        old: &GpuLayout3,
        runs: &[(usize, usize, usize)],
    ) {
        let mut encoder = device.create_command_encoder(&Default::default());
        for &(from, to, len) in runs {
            let [from, to, bytes] = [from, to, len].map(|v| v as u64 * STRIDE);
            for target in &self.positions {
                encoder.copy_buffer_to_buffer(old.positions_buffer(), from, target, to, bytes);
            }
            encoder.copy_buffer_to_buffer(&old.velocities, from, &self.velocities, to, bytes);
        }
        queue.submit([encoder.finish()]);
    }

    /// Block until the GPU is idle and copy the latest positions back. Native
    /// only; intended for tests and tooling.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn read_positions(&self, device: &wgpu::Device, queue: &wgpu::Queue) -> Vec<[f32; 3]> {
        if self.node_count == 0 {
            return Vec::new();
        }
        let size = u64::from(self.node_count) * STRIDE;
        let staging = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("positions3 readback"),
            size,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(self.positions_buffer(), 0, &staging, 0, size);
        queue.submit([encoder.finish()]);
        let slice = staging.slice(..);
        slice.map_async(wgpu::MapMode::Read, |r| r.expect("mapped"));
        device
            .poll(wgpu::PollType::wait_indefinitely())
            .expect("device poll failed");
        let mapped = slice.get_mapped_range().expect("mapped range");
        bytemuck::pod_collect_to_vec::<u8, [f32; 4]>(&mapped)
            .iter()
            .map(|p| [p[0], p[1], p[2]])
            .collect()
    }
}
