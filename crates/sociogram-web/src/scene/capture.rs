//! Offscreen capture: render the current view into a texture and read it back.

use super::canvas::{Picture, Simpler};
use super::interaction::invalid;
use super::painter::OffscreenPicture;
use super::{Scene, SceneError};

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
    picture: OffscreenPicture,
    width: u32,
    height: u32,
}

impl Scene {
    /// Render the current view (same camera and size as the screen) into an
    /// offscreen texture and start copying it to the CPU. The picture does not
    /// depend on when the canvas was last presented, which is what makes a
    /// screenshot reliable. Fails while another capture is in flight. Collect
    /// the result with [`Scene::poll_capture`].
    pub fn request_capture(&mut self) -> Result<(), SceneError> {
        self.request_capture_scaled(1.0)
    }

    /// Like [`Scene::request_capture`], but the picture is `scale` times larger
    /// in both directions and shows the same thing: zoom, node radii, link
    /// widths and link fade all grow with it, so it is sharper, not wider.
    /// The scale must be finite and positive, and the result at most
    /// [`MAX_CAPTURE_SIDE`] on each side.
    pub fn request_capture_scaled(&mut self, scale: f32) -> Result<(), SceneError> {
        if self.capture.is_some() {
            return Err(invalid("a capture is already in progress"));
        }
        let (width, height) = self.look_scaled(scale)?;
        let picture = self
            .painter
            .draw_offscreen(width, height, self.options.background);
        // The next frame on screen is drawn at normal size again.
        self.painter.set_pixel_scale(1.0);
        let Some(picture) = picture else {
            return Err(invalid("this scene is drawn by the host: use `picture`"));
        };
        self.capture = Some(CaptureJob {
            picture,
            width,
            height,
        });
        Ok(())
    }

    /// What a 2D canvas should show, `scale` times larger than on screen (see
    /// [`Scene::request_capture_scaled`]). Only for a scene without a GPU.
    pub fn picture(&mut self, scale: f32) -> Result<Picture, SceneError> {
        self.look_scaled(scale)?;
        self.painter.set_simpler(Simpler::No);
        let picture = self.picture_on_screen();
        self.painter.set_pixel_scale(1.0);
        picture.ok_or_else(|| invalid("this scene is drawn by the GPU"))
    }

    /// Point the painter at the current view, `scale` times larger, in full
    /// detail. Returns the size of the picture; reset the pixel scale after it.
    fn look_scaled(&mut self, scale: f32) -> Result<(u32, u32), SceneError> {
        if !scale.is_finite() || scale <= 0.0 {
            return Err(invalid("capture scale must be a positive number"));
        }
        // Checked in f64 before converting, so a huge scale cannot wrap around.
        let wide = (f64::from(self.camera.viewport[0]) * f64::from(scale)).round();
        let high = (f64::from(self.camera.viewport[1]) * f64::from(scale)).round();
        let limit = f64::from(MAX_CAPTURE_SIDE);
        if !(1.0..=limit).contains(&wide) || !(1.0..=limit).contains(&high) {
            return Err(invalid(format!(
                "capture size {wide}x{high} is outside 1..={MAX_CAPTURE_SIDE}"
            )));
        }
        let (width, height) = (wide as u32, high as u32);
        self.flush_node_look();
        self.project();
        self.apply_link_fade(width.max(height) as f32, scale, 1.0);
        self.painter.set_pixel_scale(scale);
        if self.space.is_some() {
            self.aim_painter(scale);
            return Ok((width, height));
        }
        let mut camera = self.camera;
        camera.viewport = [width as f32, height as f32];
        camera.zoom *= scale;
        self.painter.set_camera(&camera);
        Ok((width, height))
    }

    /// The finished capture, if it has arrived. An unsuccessful readback is
    /// dropped and reported as `None`; request again.
    pub fn poll_capture(&mut self) -> Option<Capture> {
        let job = self.capture.as_ref()?;
        let outcome = job.picture.status.lock().ok().and_then(|mut s| s.take())?;
        let job = self.capture.take()?;
        outcome.ok()?;
        let mapped = job.picture.buffer.slice(..).get_mapped_range().ok()?;
        let row = job.width as usize * 4;
        let mut rgba = Vec::with_capacity(row * job.height as usize);
        for y in 0..job.height as usize {
            let start = y * job.picture.padded_row as usize;
            rgba.extend_from_slice(&mapped[start..start + row]);
        }
        drop(mapped);
        job.picture.buffer.unmap();
        if job.picture.swap_red_blue {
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
