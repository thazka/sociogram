//! What a scene is drawn with. The scene tells it what every node and link
//! looks like; the painter keeps that until the next frame.

use super::canvas::{CanvasPainter, NewImages, Picture, Simpler};
use super::layout::Layout;
use super::readback::{map_for_reading, MapStatus};
use sociogram_core::links::LinkLook;
use sociogram_core::{Camera, Camera3};
use sociogram_gpu::{ImageLook, LinkInstance, NodeExtra, NodeInstance, Renderer, View3};

pub(super) enum Painter {
    Gpu(Box<OnGpu>),
    Canvas(Box<CanvasPainter>),
}

pub(super) struct OnGpu {
    device: wgpu::Device,
    queue: wgpu::Queue,
    format: wgpu::TextureFormat,
    renderer: Renderer,
    /// The graph is in space.
    space: bool,
}

impl OnGpu {
    fn render(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        background: wgpu::Color,
    ) {
        if self.space {
            self.renderer
                .render3(&self.device, encoder, view, background);
        } else {
            self.renderer.render(encoder, view, background);
        }
    }
}

/// A picture being copied back from the GPU, with rows of `padded_row` bytes.
pub(super) struct OffscreenPicture {
    pub(super) buffer: wgpu::Buffer,
    pub(super) status: MapStatus,
    pub(super) padded_row: u32,
    pub(super) swap_red_blue: bool,
}

impl Painter {
    pub(super) fn on_gpu(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        format: wgpu::TextureFormat,
    ) -> Self {
        Painter::Gpu(Box::new(OnGpu {
            device: device.clone(),
            queue: queue.clone(),
            format,
            renderer: Renderer::new(device, format),
            space: false,
        }))
    }

    pub(super) fn set_camera(&mut self, camera: &Camera) {
        match self {
            Painter::Gpu(g) => g.renderer.set_camera(&g.queue, camera),
            Painter::Canvas(c) => c.set_camera(camera),
        }
    }

    /// The camera of a graph in space, where only the GPU can draw it.
    pub(super) fn set_camera3(&mut self, camera: &Camera3, view: &View3) {
        if let Painter::Gpu(g) = self {
            g.renderer.set_camera3(&g.device, &g.queue, camera, view);
        }
    }

    /// Draw in the plane again.
    pub(super) fn leave_space(&mut self) {
        if let Painter::Gpu(g) = self {
            g.renderer.leave_space();
            g.space = false;
        }
    }

    /// Draw the nodes where the layout has them now. Call after every step.
    pub(super) fn set_positions(&mut self, layout: &Layout) {
        // A canvas is given them with every picture.
        let Painter::Gpu(g) = self else { return };
        g.space = matches!(layout, Layout::Space(_));
        match layout {
            Layout::Gpu(l) => {
                let positions = l.layout.positions_buffer();
                g.renderer.set_positions(&g.device, positions);
            }
            Layout::Space(s) => {
                let positions = s.layout.positions_buffer();
                g.renderer.set_positions3(&g.device, positions);
            }
            Layout::Cpu(_) => {}
        }
    }

    pub(super) fn set_nodes(&mut self, nodes: &[NodeInstance]) {
        match self {
            Painter::Gpu(g) => g.renderer.set_nodes(&g.device, nodes),
            Painter::Canvas(c) => c.set_nodes(nodes),
        }
    }

    pub(super) fn set_links(&mut self, links: &[LinkInstance]) {
        match self {
            Painter::Gpu(g) => g.renderer.set_links(&g.device, links),
            Painter::Canvas(c) => c.set_links(links),
        }
    }

    pub(super) fn set_link_emphasis(&mut self, links: &[LinkInstance]) {
        match self {
            Painter::Gpu(g) => g.renderer.set_link_emphasis(&g.device, links),
            Painter::Canvas(c) => c.set_link_emphasis(links),
        }
    }

    pub(super) fn set_link_look(&mut self, look: LinkLook) {
        match self {
            Painter::Gpu(g) => g.renderer.set_link_look(look),
            Painter::Canvas(c) => c.set_link_look(look),
        }
    }

    pub(super) fn set_link_fade(&mut self, start_px: f32, end_px: f32) {
        match self {
            Painter::Gpu(g) => g.renderer.set_link_fade(start_px, end_px),
            Painter::Canvas(c) => c.set_link_fade(start_px, end_px),
        }
    }

    pub(super) fn set_pixel_scale(&mut self, scale: f32) {
        match self {
            Painter::Gpu(g) => g.renderer.set_pixel_scale(scale),
            Painter::Canvas(c) => c.set_pixel_scale(scale),
        }
    }

    pub(super) fn set_dimming(&mut self, nodes: Option<&[u32]>, links: Option<&[u32]>) {
        match self {
            Painter::Gpu(g) => g.renderer.set_dimming(&g.device, &g.queue, nodes, links),
            Painter::Canvas(c) => c.set_dimming(nodes, links),
        }
    }

    pub(super) fn set_dim_alpha(&mut self, nodes: f32, links: f32) {
        match self {
            Painter::Gpu(g) => g.renderer.set_dim_alpha(&g.queue, nodes, links),
            Painter::Canvas(c) => c.set_dim_alpha(nodes, links),
        }
    }

    pub(super) fn reset_selection_state(&mut self) {
        match self {
            Painter::Gpu(g) => g.renderer.reset_selection_state(),
            Painter::Canvas(c) => c.reset_selection_state(),
        }
    }

    pub(super) fn set_node_extras(&mut self, extras: &[NodeExtra]) {
        match self {
            Painter::Gpu(g) => g.renderer.set_node_extras(&g.device, extras),
            Painter::Canvas(c) => c.set_node_extras(extras),
        }
    }

    pub(super) fn new_image_atlas(&mut self, images: usize) {
        match self {
            Painter::Gpu(g) => g.renderer.new_image_atlas(&g.device, images),
            Painter::Canvas(c) => c.new_image_atlas(images),
        }
    }

    pub(super) fn write_image(&mut self, slot: usize, rgba: &[u8]) {
        match self {
            Painter::Gpu(g) => g.renderer.write_image(&g.queue, slot, rgba),
            Painter::Canvas(c) => c.write_image(slot, rgba),
        }
    }

    pub(super) fn set_image_look(&mut self, look: ImageLook) {
        match self {
            Painter::Gpu(g) => g.renderer.set_image_look(look),
            Painter::Canvas(c) => c.set_image_look(look),
        }
    }

    /// Images for the host's sheet; `None` without new ones or when the GPU draws.
    pub(super) fn take_new_images(&mut self) -> Option<NewImages> {
        match self {
            Painter::Gpu(_) => None,
            Painter::Canvas(c) => c.take_new_images(),
        }
    }

    /// What to leave out of the look of links. The GPU always draws all of it.
    pub(super) fn set_simpler(&mut self, simpler: Simpler) {
        if let Painter::Canvas(c) = self {
            c.set_simpler(simpler);
        }
    }

    /// See [`CanvasPainter::simpler_ways`].
    pub(super) fn simpler_ways(&self) -> Vec<Simpler> {
        match self {
            Painter::Gpu(_) => Vec::new(),
            Painter::Canvas(c) => c.simpler_ways(),
        }
    }

    /// What to draw on a 2D canvas; `None` when the GPU draws.
    pub(super) fn picture(
        &mut self,
        positions: &[[f32; 2]],
        background: wgpu::Color,
    ) -> Option<Picture> {
        match self {
            Painter::Gpu(_) => None,
            Painter::Canvas(c) => Some(c.picture(positions, background)),
        }
    }

    /// Draw one frame into `view`. Does nothing when the host draws.
    pub(super) fn draw(&mut self, view: &wgpu::TextureView, background: wgpu::Color) {
        let Painter::Gpu(g) = self else { return };
        let mut encoder = g.device.create_command_encoder(&Default::default());
        g.render(&mut encoder, view, background);
        g.queue.submit([encoder.finish()]);
    }

    /// Draw a picture of its own, of this size, and start copying it back.
    /// `None` when the host draws.
    pub(super) fn draw_offscreen(
        &mut self,
        width: u32,
        height: u32,
        background: wgpu::Color,
    ) -> Option<OffscreenPicture> {
        let Painter::Gpu(g) = self else { return None };
        let size = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let texture = g.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("sociogram capture"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: g.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = texture.create_view(&Default::default());
        // Rows in a texture-to-buffer copy must be 256-byte aligned.
        let padded_row = (width * 4).div_ceil(256) * 256;
        let buffer = g.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram capture readback"),
            size: padded_row as u64 * height as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = g.device.create_command_encoder(&Default::default());
        g.render(&mut encoder, &view, background);
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded_row),
                    rows_per_image: Some(height),
                },
            },
            size,
        );
        g.queue.submit([encoder.finish()]);
        let status = map_for_reading(&buffer);
        Some(OffscreenPicture {
            buffer,
            status,
            padded_row,
            swap_red_blue: matches!(
                g.format,
                wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Bgra8UnormSrgb
            ),
        })
    }
}
