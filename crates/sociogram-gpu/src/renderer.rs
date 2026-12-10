use crate::instances::{LinkInstance, NodeInstance};
use sociogram_core::links::{LinkLook, ARROW_BIT};
use sociogram_core::Camera;
use wgpu::util::DeviceExt;

mod bindings;
mod node_style;
use bindings::{
    flag_buffer, look_words, node_buffer, selection_bind, style_layout, vertex_bgl_entry,
    StyleSources,
};
pub use node_style::{ImageLook, NodeExtra};
use node_style::{Needs, NodeStyle};

/// Alpha multiplier for nodes outside the selection while a selection is active.
pub const DIM_NODE_ALPHA: f32 = 0.25;
/// Alpha multiplier for links outside the selection while a selection is active.
pub const DIM_LINK_ALPHA: f32 = 0.1;

/// Draws nodes and links. Positions come from a storage buffer
/// (`array<vec2<f32>>`) that the caller binds with [`Renderer::set_positions`]:
/// typically the buffer of a `GpuLayout`, so the layout output never leaves
/// the GPU.
pub struct Renderer {
    node_pipeline: wgpu::RenderPipeline,
    /// For graphs with shapes other than circles.
    shape_node_pipeline: wgpu::RenderPipeline,
    /// For graphs with loaded pictures.
    picture_node_pipeline: wgpu::RenderPipeline,
    node_style: NodeStyle,
    link_pipeline: wgpu::RenderPipeline,
    /// For links without any style, see `plain_links`.
    plain_link_pipeline: wgpu::RenderPipeline,
    camera_buffer: wgpu::Buffer,
    camera_bind: wgpu::BindGroup,
    positions_layout: wgpu::BindGroupLayout,
    positions_bind: Option<wgpu::BindGroup>,
    nodes: Option<(wgpu::Buffer, u32)>,
    links: Option<(wgpu::Buffer, u32)>,
    /// Whether any link wants an arrow (arrows cost three more vertices per link).
    has_arrows: bool,
    /// Whether any link has a stroke pattern or an arrow.
    has_styles: bool,
    /// Hovered and focused links, drawn once more on top of the others.
    emphasis: Option<(wgpu::Buffer, u32)>,
    emphasis_arrows: bool,
    look: LinkLook,
    look_buffer: wgpu::Buffer,
    /// The node instances, also read by the link shader for gradients.
    node_data: wgpu::Buffer,
    /// Screen-length range (pixels) over which links fade out; `[0, 0]` = off.
    link_fade: [f32; 2],
    /// Size of one logical pixel in drawing-buffer pixels: 1 on screen, more
    /// for a scaled capture, so node radii and link widths grow with the picture.
    pixel_scale: f32,
    selection_layout: wgpu::BindGroupLayout,
    selection_bind: wgpu::BindGroup,
    node_flags: wgpu::Buffer,
    link_flags: wgpu::Buffer,
    dim_buffer: wgpu::Buffer,
    /// Alpha multipliers for unselected nodes and links.
    dim_alpha: [f32; 2],
    /// True while a selection is active (dimming applies).
    dim_active: bool,
}

impl Renderer {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("sociogram shader"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shader.wgsl").into()),
        });

        let camera_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("sociogram camera layout"),
            entries: &[vertex_bgl_entry(wgpu::BufferBindingType::Uniform)],
        });
        let positions_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("sociogram positions layout"),
            entries: &[vertex_bgl_entry(wgpu::BufferBindingType::Storage {
                read_only: true,
            })],
        });
        let selection_layout = style_layout(device);
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sociogram pipeline layout"),
            bind_group_layouts: &[
                Some(&camera_layout),
                Some(&positions_layout),
                Some(&selection_layout),
            ],
            immediate_size: 0,
        });

        let node_attrs = wgpu::vertex_attr_array![0 => Float32, 1 => Float32x4];
        let link_attrs = wgpu::vertex_attr_array![
            0 => Uint32, 1 => Uint32, 2 => Float32x4, 3 => Float32, 4 => Uint32
        ];
        let make = |vs: &str, fs: &str, stride: usize, attrs: &[wgpu::VertexAttribute]| {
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
                        attributes: attrs,
                    })],
                },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some(fs),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format,
                        blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let node_pipeline = make(
            "vs_node",
            "fs_node",
            std::mem::size_of::<NodeInstance>(),
            &node_attrs,
        );
        let shape_node_pipeline = make(
            "vs_node_styled",
            "fs_node_shape",
            std::mem::size_of::<NodeInstance>(),
            &node_attrs,
        );
        let picture_node_pipeline = make(
            "vs_node_styled",
            "fs_node_styled",
            std::mem::size_of::<NodeInstance>(),
            &node_attrs,
        );
        let link_pipeline = make(
            "vs_link",
            "fs_link",
            std::mem::size_of::<LinkInstance>(),
            &link_attrs,
        );

        let plain_link_pipeline = make(
            "vs_link_plain",
            "fs_link_plain",
            std::mem::size_of::<LinkInstance>(),
            &link_attrs,
        );

        let camera_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram camera"),
            size: 32,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let camera_bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("sociogram camera bind"),
            layout: &camera_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: camera_buffer.as_entire_binding(),
            }],
        });

        let node_flags = flag_buffer(device, &[]);
        let link_flags = flag_buffer(device, &[]);
        let dim_buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("sociogram dim"),
            contents: bytemuck::cast_slice(&[0.0f32, DIM_NODE_ALPHA, DIM_LINK_ALPHA, 0.0]),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });
        let look = LinkLook::default();
        let look_buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("sociogram link look"),
            contents: bytemuck::cast_slice(&look_words(&look, 1)),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });
        let node_data = node_buffer(device, &[]);
        let node_style = NodeStyle::new(device);
        let selection_bind = selection_bind(
            device,
            &selection_layout,
            &StyleSources {
                node_flags: &node_flags,
                link_flags: &link_flags,
                dim: &dim_buffer,
                look: &look_buffer,
                node_data: &node_data,
                style: &node_style,
            },
        );

        Renderer {
            node_pipeline,
            shape_node_pipeline,
            picture_node_pipeline,
            node_style,
            link_pipeline,
            plain_link_pipeline,
            camera_buffer,
            camera_bind,
            positions_layout,
            positions_bind: None,
            nodes: None,
            links: None,
            has_arrows: false,
            has_styles: false,
            emphasis: None,
            emphasis_arrows: false,
            look,
            look_buffer,
            node_data,
            link_fade: [0.0, 0.0],
            pixel_scale: 1.0,
            selection_layout,
            selection_bind,
            node_flags,
            link_flags,
            dim_buffer,
            dim_alpha: [DIM_NODE_ALPHA, DIM_LINK_ALPHA],
            dim_active: false,
        }
    }

    /// Camera, link fade and dimming state for the next frame. Frames and
    /// captures both call this, so both carry the current dimming.
    pub fn set_camera(&self, queue: &wgpu::Queue, camera: &Camera) {
        let mut uniform = camera.uniform();
        uniform[3] = self.pixel_scale;
        uniform[6] = self.link_fade[0];
        uniform[7] = self.link_fade[1];
        queue.write_buffer(&self.camera_buffer, 0, bytemuck::cast_slice(&uniform));
        let look = look_words(&self.look, self.link_segments());
        queue.write_buffer(&self.look_buffer, 0, bytemuck::cast_slice(&look));
        self.node_style.write_uniform(queue);
        self.write_dim(queue);
    }

    /// The look shared by all links (the caller validates it). Takes effect with
    /// the next `set_camera`.
    pub fn set_link_look(&mut self, look: LinkLook) {
        self.look = look;
    }

    /// Nothing about the links needs the styled shader.
    fn plain_links(&self) -> bool {
        let look = &self.look;
        !self.has_styles
            && !look.curved
            && !look.gradient
            && !look.scale_with_zoom
            && look.opacity == 1.0
            && look.width_scale == 1.0
    }

    fn link_segments(&self) -> u32 {
        self.look
            .segments(self.links.as_ref().map_or(0, |(_, n)| *n as usize))
    }

    fn write_dim(&self, queue: &wgpu::Queue) {
        let v = [
            if self.dim_active { 1.0f32 } else { 0.0 },
            self.dim_alpha[0],
            self.dim_alpha[1],
            0.0,
        ];
        queue.write_buffer(&self.dim_buffer, 0, bytemuck::cast_slice(&v));
    }

    fn rebuild_selection_bind(&mut self, device: &wgpu::Device) {
        self.selection_bind = selection_bind(
            device,
            &self.selection_layout,
            &StyleSources {
                node_flags: &self.node_flags,
                link_flags: &self.link_flags,
                dim: &self.dim_buffer,
                look: &self.look_buffer,
                node_data: &self.node_data,
                style: &self.node_style,
            },
        );
    }

    /// Shape and image of every node; the plain circle shader is used while no
    /// node needs anything else.
    pub fn set_node_extras(&mut self, device: &wgpu::Device, extras: &[NodeExtra]) {
        self.node_style.set_extras(device, extras);
        self.rebuild_selection_bind(device);
    }

    /// A new empty image atlas with room for `images` pictures.
    pub fn new_image_atlas(&mut self, device: &wgpu::Device, images: usize) {
        self.node_style.new_atlas(device, images);
        self.rebuild_selection_bind(device);
    }

    /// Put a square RGBA picture (`IMAGE_CELL` pixels a side) into an atlas slot.
    pub fn write_image(&self, queue: &wgpu::Queue, slot: usize, rgba: &[u8]) {
        self.node_style.write_image(queue, slot, rgba);
    }

    pub fn set_image_look(&mut self, look: ImageLook) {
        self.node_style.set_look(look);
    }

    /// Dim everything outside the selection. `node_flags` has one 0/1 word per
    /// node, `link_flags` one per link *instance* (not per edge).
    pub fn set_selection(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        node_flags: &[u32],
        link_flags: &[u32],
    ) {
        self.node_flags = flag_buffer(device, node_flags);
        self.link_flags = flag_buffer(device, link_flags);
        self.rebuild_selection_bind(device);
        self.dim_active = true;
        self.write_dim(queue);
    }

    /// No selection: draw everything normally.
    pub fn clear_selection(&mut self, queue: &wgpu::Queue) {
        self.dim_active = false;
        self.write_dim(queue);
    }

    /// New data: the old flag buffers are meaningless. Turns dimming off; the
    /// next `set_camera` writes that to the GPU.
    pub fn reset_selection_state(&mut self) {
        self.dim_active = false;
    }

    /// Alpha multipliers (0..=1) for unselected nodes and links. `1.0, 1.0`
    /// draws them normally even while a selection is active.
    pub fn set_dim_alpha(&mut self, queue: &wgpu::Queue, nodes: f32, links: f32) {
        let clamp = |v: f32| if v.is_nan() { 1.0 } else { v.clamp(0.0, 1.0) };
        self.dim_alpha = [clamp(nodes), clamp(links)];
        self.write_dim(queue);
    }

    /// Fade links out between `start_px` and `end_px` of on-screen length, and
    /// skip drawing those beyond `end_px`. Pass `end_px <= 0` to draw all links.
    /// Invalid ranges (NaN, negative start, `end < start`) turn the fade off.
    /// Draw node radii and link widths `scale` times larger (1.0 = normal).
    /// Used for scaled captures together with a camera that is `scale` times
    /// larger. Values that are not finite and positive reset to 1.0.
    pub fn set_pixel_scale(&mut self, scale: f32) {
        self.pixel_scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
    }

    pub fn set_link_fade(&mut self, start_px: f32, end_px: f32) {
        let valid =
            start_px.is_finite() && end_px.is_finite() && start_px >= 0.0 && end_px > start_px;
        self.link_fade = if valid {
            [start_px, end_px]
        } else {
            [0.0, 0.0]
        };
    }

    /// Bind the positions buffer (`array<vec2<f32>>`, `STORAGE` usage). Nothing
    /// is drawn until this has been called. Call again whenever the buffer
    /// changes, for example after each `GpuLayout::step`.
    pub fn set_positions(&mut self, device: &wgpu::Device, positions: &wgpu::Buffer) {
        self.positions_bind = Some(device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("sociogram positions bind"),
            layout: &self.positions_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: positions.as_entire_binding(),
            }],
        }));
    }

    /// Upload CPU positions into a new buffer usable with `set_positions`.
    pub fn upload_positions(device: &wgpu::Device, positions: &[[f32; 2]]) -> wgpu::Buffer {
        // Zero-sized buffers cannot be bound, so pad empty data to one word.
        let padded = [0u8; 4];
        let contents: &[u8] = if positions.is_empty() {
            &padded
        } else {
            bytemuck::cast_slice(positions)
        };
        device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("sociogram positions"),
            contents,
            usage: wgpu::BufferUsages::STORAGE,
        })
    }

    pub fn set_nodes(&mut self, device: &wgpu::Device, nodes: &[NodeInstance]) {
        self.node_data = node_buffer(device, bytemuck::cast_slice(nodes));
        self.nodes = (!nodes.is_empty()).then(|| (self.node_data.clone(), nodes.len() as u32));
        self.rebuild_selection_bind(device);
    }

    /// Links drawn again on top of all others: the hovered and the focused one.
    pub fn set_link_emphasis(&mut self, device: &wgpu::Device, links: &[LinkInstance]) {
        self.emphasis_arrows = links.iter().any(|l| l.style & ARROW_BIT != 0);
        self.emphasis = Self::upload(device, bytemuck::cast_slice(links), links.len());
    }

    pub fn set_links(&mut self, device: &wgpu::Device, links: &[LinkInstance]) {
        self.has_arrows = links.iter().any(|l| l.style & ARROW_BIT != 0);
        self.has_styles = links.iter().any(|l| l.style != 0);
        self.links = Self::upload(device, bytemuck::cast_slice(links), links.len());
    }

    fn upload(device: &wgpu::Device, bytes: &[u8], count: usize) -> Option<(wgpu::Buffer, u32)> {
        if count == 0 {
            return None;
        }
        let buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("sociogram instances"),
            contents: bytes,
            usage: wgpu::BufferUsages::VERTEX,
        });
        Some((buffer, count as u32))
    }

    /// Record a render pass: links first, then nodes on top. The pass only
    /// clears when no positions are bound.
    pub fn render(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        clear: wgpu::Color,
    ) {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("sociogram pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(clear),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        let Some(positions) = &self.positions_bind else {
            return;
        };
        pass.set_bind_group(0, &self.camera_bind, &[]);
        pass.set_bind_group(1, positions, &[]);
        pass.set_bind_group(2, &self.selection_bind, &[]);
        if let Some((buffer, count)) = &self.links {
            let vertices = 6 * self.link_segments() + if self.has_arrows { 3 } else { 0 };
            pass.set_pipeline(if self.plain_links() {
                &self.plain_link_pipeline
            } else {
                &self.link_pipeline
            });
            pass.set_vertex_buffer(0, buffer.slice(..));
            pass.draw(0..vertices, 0..*count);
        }
        if let Some((buffer, count)) = &self.emphasis {
            let vertices = 6 * self.link_segments() + if self.emphasis_arrows { 3 } else { 0 };
            pass.set_pipeline(&self.link_pipeline);
            pass.set_vertex_buffer(0, buffer.slice(..));
            pass.draw(0..vertices, 0..*count);
        }
        if let Some((buffer, count)) = &self.nodes {
            pass.set_pipeline(match self.node_style.needs {
                Needs::Circles => &self.node_pipeline,
                Needs::Shapes => &self.shape_node_pipeline,
                Needs::Pictures => &self.picture_node_pipeline,
            });
            pass.set_vertex_buffer(0, buffer.slice(..));
            pass.draw(0..6, 0..*count);
        }
    }
}
