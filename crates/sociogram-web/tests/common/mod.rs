#![allow(dead_code)]

use sociogram_core::{GraphData, GridLayoutConfig, LayoutConfig};
use sociogram_gpu::GpuContext;
use sociogram_web::{Scene, SceneOptions};

pub const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
pub const W: f32 = 200.0;
pub const H: f32 = 100.0;

pub fn context() -> Option<GpuContext> {
    pollster::block_on(sociogram_gpu::testing::test_context())
}

pub fn target(ctx: &GpuContext) -> wgpu::TextureView {
    ctx.device
        .create_texture(&wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d {
                width: W as u32,
                height: H as u32,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        })
        .create_view(&Default::default())
}

/// Layout with every force off, so positions stay exactly as given.
pub fn frozen() -> SceneOptions {
    SceneOptions {
        layout: GridLayoutConfig {
            base: LayoutConfig {
                gravity: 0.0,
                repulsion: 0.0,
                link_spring: 0.0,
                alpha_decay: 0.0,
                ..Default::default()
            },
            ..Default::default()
        },
        ..Default::default()
    }
}

pub fn two_nodes() -> GraphData {
    GraphData {
        node_count: 2,
        edges: vec![[0, 1]],
        positions: Some(vec![[-30.0, 0.0], [30.0, 0.0]]),
        sizes: Some(vec![4.0, 4.0]),
        ..Default::default()
    }
}

pub fn finish_capture(ctx: &GpuContext, scene: &mut Scene) -> sociogram_web::Capture {
    ctx.device
        .poll(wgpu::PollType::wait_indefinitely())
        .unwrap();
    scene.poll_capture().expect("capture should be ready")
}

/// Draw a frame as on screen, wait for the GPU and return its pixels (RGBA).
pub fn draw(ctx: &GpuContext, scene: &mut Scene, width: u32, height: u32) -> Vec<u8> {
    let size = wgpu::Extent3d {
        width,
        height,
        depth_or_array_layers: 1,
    };
    let texture = ctx.device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = texture.create_view(&Default::default());
    scene.frame(&ctx.device, &ctx.queue, &view);
    let row = (width * 4).div_ceil(256) * 256;
    let buffer = ctx.device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size: u64::from(row * height),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = ctx.device.create_command_encoder(&Default::default());
    encoder.copy_texture_to_buffer(
        texture.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &buffer,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(row),
                rows_per_image: None,
            },
        },
        size,
    );
    ctx.queue.submit([encoder.finish()]);
    buffer.slice(..).map_async(wgpu::MapMode::Read, |_| {});
    ctx.device
        .poll(wgpu::PollType::wait_indefinitely())
        .unwrap();
    let mapped = buffer.slice(..).get_mapped_range().unwrap();
    let rows = mapped.chunks(row as usize);
    rows.flat_map(|r| r[..width as usize * 4].to_vec())
        .collect()
}
