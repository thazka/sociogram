//! Buffers and bind groups of the renderer.

use super::node_style::NodeStyle;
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

/// Everything the style group binds.
pub(super) struct StyleSources<'a> {
    pub node_flags: &'a wgpu::Buffer,
    pub link_flags: &'a wgpu::Buffer,
    pub dim: &'a wgpu::Buffer,
    pub look: &'a wgpu::Buffer,
    pub node_data: &'a wgpu::Buffer,
    pub style: &'a NodeStyle,
}

pub(super) fn selection_bind(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    sources: &StyleSources<'_>,
) -> wgpu::BindGroup {
    let StyleSources {
        node_flags,
        link_flags,
        dim,
        look,
        node_data,
        style,
    } = sources;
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
            wgpu::BindGroupEntry {
                binding: 5,
                resource: style.extras.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 6,
                resource: wgpu::BindingResource::TextureView(&style.atlas_view),
            },
            wgpu::BindGroupEntry {
                binding: 7,
                resource: wgpu::BindingResource::Sampler(&style.sampler),
            },
            wgpu::BindGroupEntry {
                binding: 8,
                resource: style.uniform.as_entire_binding(),
            },
        ],
    })
}

fn fragment_entry(binding: u32, ty: wgpu::BindingType) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility: wgpu::ShaderStages::FRAGMENT,
        ty,
        count: None,
    }
}

/// Layout of the style group: selection, link look, node data and node styles.
pub(super) fn style_layout(device: &wgpu::Device) -> wgpu::BindGroupLayout {
    let storage = wgpu::BufferBindingType::Storage { read_only: true };
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("sociogram selection layout"),
        entries: &[
            vertex_entry(0, storage),
            vertex_entry(1, storage),
            vertex_entry(2, wgpu::BufferBindingType::Uniform),
            vertex_entry(3, wgpu::BufferBindingType::Uniform),
            vertex_entry(4, storage),
            vertex_entry(5, storage),
            fragment_entry(
                6,
                wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: true },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
            ),
            fragment_entry(
                7,
                wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
            ),
            fragment_entry(
                8,
                wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
            ),
        ],
    })
}
