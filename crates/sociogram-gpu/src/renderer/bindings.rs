//! Buffers and bind groups of the renderer.

use crate::instances::NodeInstance;
use sociogram_core::links::LinkLook;
use wgpu::util::DeviceExt;

pub(super) fn vertex_bgl_entry(ty: wgpu::BufferBindingType) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding: 0,
        visibility: wgpu::ShaderStages::VERTEX,
        ty: wgpu::BindingType::Buffer {
            ty,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
        count: None,
    }
}

pub(super) fn vertex_entry(
    binding: u32,
    ty: wgpu::BufferBindingType,
) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility: wgpu::ShaderStages::VERTEX,
        ty: wgpu::BindingType::Buffer {
            ty,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
        count: None,
    }
}

pub(super) fn flag_buffer(device: &wgpu::Device, flags: &[u32]) -> wgpu::Buffer {
    // Zero-sized buffers cannot be bound, so pad empty data to one word.
    let one = [0u32];
    let data: &[u32] = if flags.is_empty() { &one } else { flags };
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("sociogram selection flags"),
        contents: bytemuck::cast_slice(data),
        usage: wgpu::BufferUsages::STORAGE,
    })
}

/// Node instances as a buffer both drawn from and read by the link shader.
pub(super) fn node_buffer(device: &wgpu::Device, bytes: &[u8]) -> wgpu::Buffer {
    // Zero-sized buffers cannot be bound, so pad empty data to one node.
    let one = [0u8; std::mem::size_of::<NodeInstance>()];
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("sociogram node instances"),
        contents: if bytes.is_empty() { &one } else { bytes },
        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE,
    })
}

/// The uniform `Look` of the link shader.
pub(super) fn look_words(look: &LinkLook, segments: u32) -> [f32; 12] {
    let flag = |on: bool| if on { 1.0 } else { 0.0 };
    [
        look.opacity,
        look.width_scale,
        look.dash_length,
        look.dash_gap,
        look.curve_distance,
        look.curve_weight,
        segments as f32,
        look.arrow_scale,
        flag(look.curved),
        flag(look.scale_with_zoom),
        flag(look.gradient),
        0.0,
    ]
}

pub(super) fn selection_bind(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    node_flags: &wgpu::Buffer,
    link_flags: &wgpu::Buffer,
    dim: &wgpu::Buffer,
    look: &wgpu::Buffer,
    node_data: &wgpu::Buffer,
) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("sociogram selection bind"),
        layout,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: node_flags.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: link_flags.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: dim.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 3,
                resource: look.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 4,
                resource: node_data.as_entire_binding(),
            },
        ],
    })
}
