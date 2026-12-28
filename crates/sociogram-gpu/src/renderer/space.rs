//! Drawing a graph in space: spheres with depth, and links between them. It
//! draws the same instances as the flat renderer, with a shader and pipelines
//! of its own that are only made when they are needed.

use super::{LinkInstance, NodeInstance, Renderer};
use sociogram_core::Camera3;
use wgpu::BufferBindingType::{Storage, Uniform};

const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
/// The uniform `Camera` of the shader: eight times four numbers.
const CAMERA_BYTES: u64 = 8 * 16;

/// How a graph in space is seen, besides the camera.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct View3 {
    /// Distances from the eye at which things start to fade into the background
    /// and at which they do so the most.
    pub haze: [f32; 2],
    /// How much they fade at most, 0 (off) to 1.
    pub haze_strength: f32,
    pub background: [f32; 3],
    /// Shade nodes as spheres, or draw them as flat discs.
    pub spheres: bool,
    /// Multiplier for the alpha of all links, 0 to 1.
    pub link_opacity: f32,
}

pub(super) struct Space {
    insides: wgpu::RenderPipeline,
    links: wgpu::RenderPipeline,
    edges: wgpu::RenderPipeline,
    camera: wgpu::Buffer,
    camera_bind: wgpu::BindGroup,
    positions_layout: wgpu::BindGroupLayout,
    positions: Option<wgpu::BindGroup>,
    /// The depth of the last picture; made again for one of another size.
    depth: Option<wgpu::Texture>,
}

/// Whether a pipeline replaces what is there and hides what is behind it, or
/// blends in.
#[derive(Clone, Copy, PartialEq)]
enum Paint {
    Solid,
    Blend,
}

impl Space {
    fn new(
        device: &wgpu::Device,
        format: wgpu::TextureFormat,
        looks: &wgpu::BindGroupLayout,
    ) -> Self {
        let group = |visibility, ty| {
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("sociogram space"),
                entries: &[wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility,
                    ty: wgpu::BindingType::Buffer {
                        ty,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                }],
            })
        };
        let camera_layout = group(wgpu::ShaderStages::VERTEX_FRAGMENT, Uniform);
        let positions_layout = group(wgpu::ShaderStages::VERTEX, Storage { read_only: true });
        let camera = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram camera3"),
            size: CAMERA_BYTES,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let camera_bind = bind(device, &camera_layout, &camera);

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("sociogram shader3"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../shader3.wgsl").into()),
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sociogram space"),
            bind_group_layouts: &[Some(&camera_layout), Some(&positions_layout), Some(looks)],
            immediate_size: 0,
        });
        use wgpu::PrimitiveTopology::{TriangleList, TriangleStrip};
        let node_attrs = wgpu::vertex_attr_array![0 => Float32, 1 => Float32x4];
        let link_attrs = wgpu::vertex_attr_array![
            0 => Uint32, 1 => Uint32, 2 => Float32x4, 3 => Float32, 4 => Uint32
        ];
        let node_stride = std::mem::size_of::<NodeInstance>();
        let link_stride = std::mem::size_of::<LinkInstance>();
        let make = |[vs, fs]: [&str; 2],
                    topology,
                    stride: usize,
                    attributes: &[wgpu::VertexAttribute],
                    paint: Paint| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(vs),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: &shader,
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
                    depth_write_enabled: Some(paint == Paint::Solid),
                    depth_compare: Some(wgpu::CompareFunction::Greater),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: Default::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some(fs),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format,
                        blend: (paint == Paint::Blend).then_some(wgpu::BlendState::ALPHA_BLENDING),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        Space {
            insides: make(
                ["vs_node_inside", "fs_node_inside"],
                TriangleList,
                node_stride,
                &node_attrs,
                Paint::Solid,
            ),
            links: make(
                ["vs_link", "fs_link"],
                TriangleStrip,
                link_stride,
                &link_attrs,
                Paint::Blend,
            ),
            edges: make(
                ["vs_node_edge", "fs_node_edge"],
                TriangleList,
                node_stride,
                &node_attrs,
                Paint::Blend,
            ),
            camera,
            camera_bind,
            positions_layout,
            positions: None,
            depth: None,
        }
    }

    fn depth_for(&mut self, device: &wgpu::Device, size: wgpu::Extent3d) -> wgpu::TextureView {
        let depth = self.depth.take().filter(|d| d.size() == size);
        let depth = depth.unwrap_or_else(|| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some("sociogram depth"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: DEPTH_FORMAT,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            })
        });
        let view = depth.create_view(&Default::default());
        self.depth = Some(depth);
        view
    }
}

fn bind(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    buffer: &wgpu::Buffer,
) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("sociogram space"),
        layout,
        entries: &[wgpu::BindGroupEntry {
            binding: 0,
            resource: buffer.as_entire_binding(),
        }],
    })
}

impl Renderer {
    fn space(&mut self, device: &wgpu::Device) -> &mut Space {
        let (format, looks) = (self.format, &self.selection_layout);
        self.space
            .get_or_insert_with(|| Box::new(Space::new(device, format, looks)))
    }

    /// Bind the positions in space (`array<vec4<f32>>`, `STORAGE` usage). Call
    /// again whenever the buffer changes.
    pub fn set_positions3(&mut self, device: &wgpu::Device, positions: &wgpu::Buffer) {
        let space = self.space(device);
        space.positions = Some(bind(device, &space.positions_layout, positions));
    }

    /// Give back the memory that only drawing in space takes.
    pub fn leave_space(&mut self) {
        self.space = None;
    }

    /// Camera, looks and dimming for the next picture in space.
    pub fn set_camera3(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        camera: &Camera3,
        view: &View3,
    ) {
        let axes = camera.axes();
        let four = |v: [f32; 3], w: f32| [v[0], v[1], v[2], w];
        let [width, height] = camera.viewport;
        let scale = self.pixel_scale;
        let uniform = [
            four(axes.right, camera.focal()),
            four(axes.up, camera.distance()),
            four(axes.back, camera.near()),
            four(camera.target, camera.relief),
            [width, height, scale, (camera.zoom / scale).sqrt()],
            [self.link_fade[0], self.link_fade[1], view.link_opacity, 0.0],
            [
                view.haze[0],
                view.haze[1],
                view.haze_strength,
                f32::from(u8::from(view.spheres)),
            ],
            four(view.background, 1.0),
        ];
        let space = self.space(device);
        queue.write_buffer(&space.camera, 0, bytemuck::cast_slice(&uniform));
        self.write_looks(queue);
    }

    /// Record a render pass of the graph in space. It only clears when there
    /// are no positions.
    pub fn render3(
        &mut self,
        device: &wgpu::Device,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        clear: wgpu::Color,
    ) {
        let depth = self.space(device).depth_for(device, view.texture().size());
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("sociogram space"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(clear),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(0.0),
                    store: wgpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        let Some(space) = &self.space else { return };
        let Some(positions) = &space.positions else {
            return;
        };
        pass.set_bind_group(0, &space.camera_bind, &[]);
        pass.set_bind_group(1, positions, &[]);
        pass.set_bind_group(2, &self.selection_bind, &[]);
        for (pipeline, instances, vertices) in [
            (&space.insides, &self.nodes, 6),
            (&space.links, &self.links, 4),
            (&space.links, &self.emphasis, 4),
            (&space.edges, &self.nodes, 6),
        ] {
            if let Some((buffer, count)) = instances {
                pass.set_pipeline(pipeline);
                pass.set_vertex_buffer(0, buffer.slice(..));
                pass.draw(0..vertices, 0..*count);
            }
        }
    }
}
