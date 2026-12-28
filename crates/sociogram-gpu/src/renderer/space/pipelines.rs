//! The pipelines that draw a graph in space. Each is made when it is needed
//! first: compiling shaders holds the first picture up, so what a graph does
//! not use must not cost it any time.

use crate::renderer::{LinkInstance, NodeInstance};
use std::cell::OnceCell;
use wgpu::PrimitiveTopology::{TriangleList, TriangleStrip};

pub(super) const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;

/// Whether a pipeline replaces what is there and hides what is behind it, or
/// blends in.
#[derive(Clone, Copy, PartialEq)]
enum Paint {
    Solid,
    Blend,
}

/// What there is to draw, in the order of the pipelines.
#[derive(Clone, Copy)]
pub(super) enum Part {
    /// Spheres and discs: the opaque inside, then what is soft or see-through.
    Insides,
    Edges,
    Links,
    /// The same with shapes and pictures.
    LookInsides,
    LookEdges,
    /// Curves, dashes, gradients and widths that grow; then the arrows.
    LookLinks,
    LookArrows,
}

#[derive(Default)]
pub(super) struct Pipelines {
    plain: OnceCell<wgpu::ShaderModule>,
    looks: OnceCell<wgpu::ShaderModule>,
    made: [OnceCell<wgpu::RenderPipeline>; 7],
}

impl Pipelines {
    pub(super) fn get(
        &self,
        device: &wgpu::Device,
        layout: &wgpu::PipelineLayout,
        format: wgpu::TextureFormat,
        part: Part,
    ) -> &wgpu::RenderPipeline {
        self.made[part as usize].get_or_init(|| {
            let module = |label, source: &'static str| {
                device.create_shader_module(wgpu::ShaderModuleDescriptor {
                    label: Some(label),
                    source: wgpu::ShaderSource::Wgsl(source.into()),
                })
            };
            let plain = || {
                self.plain
                    .get_or_init(|| module("sociogram shader3", include_str!("../../shader3.wgsl")))
            };
            let looks = || {
                self.looks.get_or_init(|| {
                    module(
                        "sociogram looks3",
                        concat!(
                            include_str!("../../shader3.wgsl"),
                            include_str!("../../shapes.wgsl"),
                            include_str!("../../looks3.wgsl")
                        ),
                    )
                })
            };
            use Paint::{Blend, Solid};
            let (shader, [vs, fs], topology, paint) = match part {
                Part::Insides => (
                    plain(),
                    ["vs_node_inside", "fs_node_inside"],
                    TriangleList,
                    Solid,
                ),
                Part::Edges => (
                    plain(),
                    ["vs_node_edge", "fs_node_edge"],
                    TriangleList,
                    Blend,
                ),
                Part::Links => (plain(), ["vs_link", "fs_link"], TriangleStrip, Blend),
                Part::LookInsides => (
                    looks(),
                    ["vs_look_inside", "fs_look_inside"],
                    TriangleList,
                    Solid,
                ),
                Part::LookEdges => (
                    looks(),
                    ["vs_look_edge", "fs_look_edge"],
                    TriangleList,
                    Blend,
                ),
                Part::LookLinks => (
                    looks(),
                    ["vs_look_link", "fs_look_link"],
                    TriangleStrip,
                    Blend,
                ),
                Part::LookArrows => (looks(), ["vs_look_arrow", "fs_link"], TriangleList, Blend),
            };
            let node = wgpu::vertex_attr_array![0 => Float32, 1 => Float32x4];
            let link = wgpu::vertex_attr_array![
                0 => Uint32, 1 => Uint32, 2 => Float32x4, 3 => Float32, 4 => Uint32
            ];
            let (stride, attributes) = match part {
                Part::Insides | Part::Edges | Part::LookInsides | Part::LookEdges => {
                    (std::mem::size_of::<NodeInstance>(), &node[..])
                }
                Part::Links | Part::LookLinks | Part::LookArrows => {
                    (std::mem::size_of::<LinkInstance>(), &link[..])
                }
            };
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(vs),
                layout: Some(layout),
                vertex: wgpu::VertexState {
                    module: shader,
                    entry_point: Some(vs),
                    compilation_options: Default::default(),
                    buffers: &[Some(wgpu::VertexBufferLayout {
                        array_stride: stride as u64,
                        step_mode: wgpu::VertexStepMode::Instance,
                        attributes,
                    })],
                },
                primitive: wgpu::PrimitiveState {
                    topology,
                    ..Default::default()
                },
                // The depth is 1 right in front of the eye and 0 infinitely far
                // away: that way it is precise everywhere.
                depth_stencil: Some(wgpu::DepthStencilState {
                    format: DEPTH_FORMAT,
                    depth_write_enabled: Some(paint == Solid),
                    depth_compare: Some(wgpu::CompareFunction::Greater),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: Default::default(),
                fragment: Some(wgpu::FragmentState {
                    module: shader,
                    entry_point: Some(fs),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format,
                        blend: (paint == Blend).then_some(wgpu::BlendState::ALPHA_BLENDING),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        })
    }
}
