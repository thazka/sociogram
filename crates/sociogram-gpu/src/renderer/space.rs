//! Drawing a graph in space: spheres with depth, and links between them. It
//! draws the same instances as the flat renderer, with a shader and pipelines
//! of its own that are only made when they are needed.

mod pipelines;

use super::node_style::Needs;
use super::Renderer;
use pipelines::{Part, Pipelines, DEPTH_FORMAT};
use sociogram_core::Camera3;
use wgpu::BufferBindingType::{Storage, Uniform};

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
    pipelines: Pipelines,
    format: wgpu::TextureFormat,
    layout: wgpu::PipelineLayout,
    camera: wgpu::Buffer,
    camera_bind: wgpu::BindGroup,
    positions_layout: wgpu::BindGroupLayout,
    positions: Option<wgpu::BindGroup>,
    /// The depth of the last picture; made again for one of another size.
    depth: Option<wgpu::Texture>,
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

        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sociogram space"),
            bind_group_layouts: &[Some(&camera_layout), Some(&positions_layout), Some(looks)],
            immediate_size: 0,
        });
        Space {
            pipelines: Pipelines::default(),
            format,
            layout,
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
        let circles = self.node_style.needs == Needs::Circles;
        let plain = self.plain_links();
        let joints = 2 * (self.link_segments() + 1);
        let space = self.space(device);
        let depth = space.depth_for(device, view.texture().size());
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
        let (insides, edges) = if circles {
            (Part::Insides, Part::Edges)
        } else {
            (Part::LookInsides, Part::LookEdges)
        };
        let (links, corners) = if plain {
            (Part::Links, 4)
        } else {
            (Part::LookLinks, joints)
        };
        let mut draw = |part, instances: &Option<(wgpu::Buffer, u32)>, vertices| {
            if let Some((buffer, count)) = instances {
                let pipeline = space
                    .pipelines
                    .get(device, &space.layout, space.format, part);
                pass.set_pipeline(pipeline);
                pass.set_vertex_buffer(0, buffer.slice(..));
                pass.draw(0..vertices, 0..*count);
            }
        };
        draw(insides, &self.nodes, 6);
        for (instances, arrows) in [
            (&self.links, self.has_arrows),
            (&self.emphasis, self.emphasis_arrows),
        ] {
            draw(links, instances, corners);
            if arrows {
                draw(Part::LookArrows, instances, 3);
            }
        }
        draw(edges, &self.nodes, 6);
    }
}
