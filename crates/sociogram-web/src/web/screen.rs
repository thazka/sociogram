//! The canvas as a target for frames from the GPU.

use super::js_error;
use sociogram_gpu::GpuContext;
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

/// Where frames go.
pub(super) enum Screen {
    Gpu(Box<GpuScreen>),
    /// The host draws them on a 2D canvas, see `web/canvas.rs`.
    Host,
}

pub(super) struct GpuScreen {
    pub(super) ctx: GpuContext,
    pub(super) surface: wgpu::Surface<'static>,
    pub(super) config: wgpu::SurfaceConfiguration,
}

impl GpuScreen {
    /// Take over `canvas`. Fails without WebGPU.
    pub(super) async fn open(
        canvas: HtmlCanvasElement,
        width: u32,
        height: u32,
    ) -> Result<Self, JsError> {
        let (ctx, surface) = GpuContext::new_for_surface(wgpu::SurfaceTarget::Canvas(canvas))
            .await
            .map_err(js_error)?;

        let caps = surface.get_capabilities(&ctx.adapter);
        // Prefer a non-sRGB format: colors are written as given, not re-encoded.
        let format = caps
            .formats
            .iter()
            .copied()
            .find(|f| !f.is_srgb())
            .or_else(|| caps.formats.first().copied())
            .ok_or_else(|| JsError::new("the canvas surface supports no texture format"))?;
        let mut config = surface
            .get_default_config(&ctx.adapter, width, height)
            .ok_or_else(|| JsError::new("the adapter cannot present to this canvas"))?;
        config.format = format;
        config.present_mode = wgpu::PresentMode::Fifo;
        surface.configure(&ctx.device, &config);
        Ok(GpuScreen {
            ctx,
            surface,
            config,
        })
    }

    pub(super) fn configure(&self) {
        self.surface.configure(&self.ctx.device, &self.config);
    }
}
