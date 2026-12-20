//! Greying out: nodes and links outside the selection, and links outside a
//! highlight. Nodes and links are switched separately.

use super::{flag_buffer, Renderer};

impl Renderer {
    pub(super) fn write_dim(&self, queue: &wgpu::Queue) {
        let on = |active: bool| if active { 1.0f32 } else { 0.0 };
        let v = [
            on(self.dim_active),
            self.dim_alpha[0],
            self.dim_alpha[1],
            on(self.link_dim_active),
        ];
        queue.write_buffer(&self.dim_buffer, 0, bytemuck::cast_slice(&v));
    }

    /// Dim what is flagged 0. `node_flags` has one 0/1 word per node,
    /// `link_flags` one per link *instance* (not per edge). `None` draws all of
    /// that kind normally.
    pub fn set_dimming(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        node_flags: Option<&[u32]>,
        link_flags: Option<&[u32]>,
    ) {
        if let Some(flags) = node_flags {
            self.node_flags = flag_buffer(device, flags);
        }
        if let Some(flags) = link_flags {
            self.link_flags = flag_buffer(device, flags);
        }
        if node_flags.is_some() || link_flags.is_some() {
            self.rebuild_selection_bind(device);
        }
        self.dim_active = node_flags.is_some();
        self.link_dim_active = link_flags.is_some();
        self.write_dim(queue);
    }

    /// New data: the old flag buffers are meaningless. Turns dimming off; the
    /// next `set_camera` writes that to the GPU.
    pub fn reset_selection_state(&mut self) {
        self.dim_active = false;
        self.link_dim_active = false;
    }

    /// Alpha multipliers (0..=1) for dimmed nodes and links.
    pub fn set_dim_alpha(&mut self, queue: &wgpu::Queue, nodes: f32, links: f32) {
        let clamp = |v: f32| if v.is_nan() { 1.0 } else { v.clamp(0.0, 1.0) };
        self.dim_alpha = [clamp(nodes), clamp(links)];
        self.write_dim(queue);
    }
}
