//! What nodes other than plain circles need on the GPU: one record per node
//! (shape, image), the image atlas and the settings of images.

use sociogram_core::shapes::{atlas_cells, IMAGE_CELL, MAX_IMAGES};
use wgpu::util::DeviceExt;

/// Per node: shape code, image slot (-1 none), image radius at zoom 1 (0 =
/// the node size), unused.
pub type NodeExtra = [f32; 4];

/// How images are drawn.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageLook {
    /// Ring in the node colour around an image, as a fraction of the radius.
    pub ring: f32,
    /// Show the type icon in the corner of large images.
    pub badge: bool,
    /// Hide the node's shape behind a loaded image.
    pub hide_shape: bool,
}

impl Default for ImageLook {
    fn default() -> Self {
        ImageLook {
            ring: 0.16,
            badge: true,
            hide_shape: true,
        }
    }
}

/// The simplest node shader that can draw the current records.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Needs {
    Circles,
    Shapes,
    Pictures,
}

pub struct NodeStyle {
    pub(super) extras: wgpu::Buffer,
    pub(super) atlas: wgpu::Texture,
    pub(super) atlas_view: wgpu::TextureView,
    pub(super) sampler: wgpu::Sampler,
    pub(super) uniform: wgpu::Buffer,
    cells: u32,
    look: ImageLook,
    pub(super) needs: Needs,
}

fn extras_buffer(device: &wgpu::Device, extras: &[NodeExtra]) -> wgpu::Buffer {
    // Zero-sized buffers cannot be bound, so pad empty data to one record.
    let one = [[0.0f32, -1.0, 0.0, 0.0]];
    let data = if extras.is_empty() { &one[..] } else { extras };
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("sociogram node extras"),
        contents: bytemuck::cast_slice(data),
        usage: wgpu::BufferUsages::STORAGE,
    })
}

fn atlas_texture(device: &wgpu::Device, cells: u32) -> (wgpu::Texture, wgpu::TextureView) {
    let side = cells * IMAGE_CELL;
    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("sociogram image atlas"),
        size: wgpu::Extent3d {
            width: side,
            height: side,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let view = texture.create_view(&Default::default());
    (texture, view)
}

impl NodeStyle {
    pub(super) fn new(device: &wgpu::Device) -> Self {
        let (atlas, atlas_view) = atlas_texture(device, 1);
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("sociogram image sampler"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let look = ImageLook::default();
        let uniform = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("sociogram image look"),
            contents: bytemuck::cast_slice(&words(&look, 1)),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });
        NodeStyle {
            extras: extras_buffer(device, &[]),
            atlas,
            atlas_view,
            sampler,
            uniform,
            cells: 1,
            look,
            needs: Needs::Circles,
        }
    }

    pub(super) fn set_extras(&mut self, device: &wgpu::Device, extras: &[NodeExtra]) {
        self.needs = if extras.iter().any(|e| e[1] >= 0.0) {
            Needs::Pictures
        } else if extras.iter().any(|e| e[0] != 0.0) {
            Needs::Shapes
        } else {
            Needs::Circles
        };
        self.extras = extras_buffer(device, extras);
    }

    /// A new, transparent atlas with room for `images` pictures.
    pub(super) fn new_atlas(&mut self, device: &wgpu::Device, images: usize) {
        self.cells = atlas_cells(images);
        (self.atlas, self.atlas_view) = atlas_texture(device, self.cells);
    }

    /// Put an `IMAGE_CELL` square RGBA picture into a slot; slots outside the
    /// atlas and pictures of the wrong size are ignored.
    pub(super) fn write_image(&self, queue: &wgpu::Queue, slot: usize, rgba: &[u8]) {
        let capacity = (self.cells as usize * self.cells as usize).min(MAX_IMAGES);
        if slot >= capacity || rgba.len() != (IMAGE_CELL * IMAGE_CELL * 4) as usize {
            return;
        }
        let (column, row) = (slot as u32 % self.cells, slot as u32 / self.cells);
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.atlas,
                mip_level: 0,
                origin: wgpu::Origin3d {
                    x: column * IMAGE_CELL,
                    y: row * IMAGE_CELL,
                    z: 0,
                },
                aspect: wgpu::TextureAspect::All,
            },
            rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(IMAGE_CELL * 4),
                rows_per_image: Some(IMAGE_CELL),
            },
            wgpu::Extent3d {
                width: IMAGE_CELL,
                height: IMAGE_CELL,
                depth_or_array_layers: 1,
            },
        );
    }

    pub(super) fn set_look(&mut self, look: ImageLook) {
        self.look = look;
    }

    pub(super) fn write_uniform(&self, queue: &wgpu::Queue) {
        queue.write_buffer(
            &self.uniform,
            0,
            bytemuck::cast_slice(&words(&self.look, self.cells)),
        );
    }
}

fn words(look: &ImageLook, cells: u32) -> [f32; 4] {
    [
        look.ring,
        if look.badge { 1.0 } else { 0.0 },
        if look.hide_shape { 1.0 } else { 0.0 },
        cells as f32,
    ]
}
