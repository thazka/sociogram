//! Offscreen capture: render the current view into a texture and read it back.

use super::{MapStatus, Scene, SceneError};
use sociogram_gpu::GpuError;
use std::sync::{Arc, Mutex};

/// Largest side, in pixels, accepted by [`Scene::request_capture`].
pub const MAX_CAPTURE_SIDE: u32 = 8192;

/// A rendered frame read back to the CPU: tightly packed RGBA8, top row first.
#[derive(Debug, Clone, PartialEq)]
pub struct Capture {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// An offscreen capture in flight.
pub(super) struct CaptureJob {
    buffer: wgpu::Buffer,
    status: MapStatus,
    width: u32,
    height: u32,
    padded_row: u32,
    swap_red_blue: bool,
}

impl Scene {
    /// Render the current view (same camera and size as the screen) into an
    /// offscreen texture and start copying it to the CPU. The picture does not
    /// depend on when the canvas was last presented, which is what makes a
    /// screenshot reliable. Fails while another capture is in flight. Collect
    /// the result with [`Scene::poll_capture`].
    pub fn request_capture(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
    ) -> Result<(), SceneError> {
        self.request_capture_scaled(device, queue, 1.0)
    }

    /// Like [`Scene::request_capture`], but the picture is `scale` times larger
    /// in both directions and shows the same thing: zoom, node radii, link
    /// widths and link fade all grow with it, so it is sharper, not wider.
    /// The scale must be finite and positive, and the result at most
    /// [`MAX_CAPTURE_SIDE`] on each side.
    pub fn request_capture_scaled(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scale: f32,
    ) -> Result<(), SceneError> {
        if !scale.is_finite() || scale <= 0.0 {
            return Err(SceneError::Gpu(GpuError::InvalidInput(
                "capture scale must be a positive number".into(),
            )));
        }
        if self.capture.is_some() {
            return Err(SceneError::Gpu(GpuError::InvalidInput(
                "a capture is already in progress".into(),
            )));
        }
        // Checked in f64 before converting, so a huge scale cannot wrap around.
        let wide = (f64::from(self.camera.viewport[0]) * f64::from(scale)).round();
        let high = (f64::from(self.camera.viewport[1]) * f64::from(scale)).round();
        let limit = f64::from(MAX_CAPTURE_SIDE);
        if !(1.0..=limit).contains(&wide) || !(1.0..=limit).contains(&high) {
            return Err(SceneError::Gpu(GpuError::InvalidInput(format!(
                "capture size {wide}x{high} is outside 1..={MAX_CAPTURE_SIDE}"
            ))));
        }
        let (width, height) = (wide as u32, high as u32);
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("sociogram capture"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: self.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = texture.create_view(&Default::default());
        // Rows in a texture-to-buffer copy must be 256-byte aligned.
        let padded_row = (width * 4).div_ceil(256) * 256;
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram capture readback"),
            size: padded_row as u64 * height as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });

        self.flush_node_look(device);
        let mut camera = self.camera;
        camera.viewport = [width as f32, height as f32];
        camera.zoom *= scale;
        self.apply_link_fade(camera.viewport[0].max(camera.viewport[1]), scale, 1.0);
        self.renderer.set_pixel_scale(scale);
        self.renderer.set_camera(queue, &camera);
        let mut encoder = device.create_command_encoder(&Default::default());
        self.renderer
            .render(&mut encoder, &view, self.options.background);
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
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        queue.submit([encoder.finish()]);
        // The next frame on screen is drawn at normal size again.
        self.renderer.set_pixel_scale(1.0);

        let status: MapStatus = Arc::new(Mutex::new(None));
        let callback_status = Arc::clone(&status);
        buffer.slice(..).map_async(wgpu::MapMode::Read, move |r| {
            if let Ok(mut s) = callback_status.lock() {
                *s = Some(r.map_err(|e| e.to_string()));
            }
        });
        self.capture = Some(CaptureJob {
            buffer,
            status,
            width,
            height,
            padded_row,
            swap_red_blue: matches!(
                self.format,
                wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Bgra8UnormSrgb
            ),
        });
        Ok(())
    }

    /// The finished capture, if it has arrived. An unsuccessful readback is
    /// dropped and reported as `None`; request again.
    pub fn poll_capture(&mut self) -> Option<Capture> {
        let job = self.capture.as_ref()?;
        let outcome = job.status.lock().ok().and_then(|mut s| s.take())?;
        let job = self.capture.take()?;
        outcome.ok()?;
        let mapped = job.buffer.slice(..).get_mapped_range().ok()?;
        let row = job.width as usize * 4;
        let mut rgba = Vec::with_capacity(row * job.height as usize);
        for y in 0..job.height as usize {
            let start = y * job.padded_row as usize;
            rgba.extend_from_slice(&mapped[start..start + row]);
        }
        drop(mapped);
        job.buffer.unmap();
        if job.swap_red_blue {
            for px in rgba.as_chunks_mut::<4>().0.iter_mut() {
                px.swap(0, 2);
            }
        }
        Some(Capture {
            width: job.width,
            height: job.height,
            rgba,
        })
    }
}
