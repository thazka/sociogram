//! What a [`Scene`](super::Scene) runs on. The scene itself does not know: it
//! talks to a [`Backend`], which makes the layout and the painter.

use super::layout::Layout;
use super::painter::Painter;
use sociogram_core::{Graph, GridLayout, GridLayoutConfig, LayoutConfig};
use sociogram_gpu::{GpuError, GpuLayout, GpuLayout3, MAX_GPU_NODES};

/// The device everything is computed and drawn on.
#[derive(Clone)]
pub(super) enum Backend {
    Gpu {
        device: wgpu::Device,
        queue: wgpu::Queue,
        /// The texture format of the frames.
        format: wgpu::TextureFormat,
    },
    /// No GPU: the layout runs here and the host draws on a 2D canvas.
    Cpu,
}

impl Backend {
    pub(super) fn new_painter(&self) -> Painter {
        match self {
            Backend::Gpu {
                device,
                queue,
                format,
            } => Painter::on_gpu(device, queue, *format),
            Backend::Cpu => Painter::Canvas(Box::default()),
        }
    }

    pub(super) fn new_layout(
        &self,
        graph: &Graph,
        config: GridLayoutConfig,
    ) -> Result<Layout, GpuError> {
        match self {
            Backend::Gpu { device, queue, .. } => Ok(Layout::on_gpu(
                device,
                queue,
                GpuLayout::new(device, graph, config)?,
            )),
            // The sums of its grid cells overflow with more, like on the GPU.
            Backend::Cpu if graph.node_count() > MAX_GPU_NODES => {
                Err(GpuError::InvalidInput(format!(
                    "{} nodes exceeds the layout limit of {MAX_GPU_NODES}",
                    graph.node_count()
                )))
            }
            Backend::Cpu => GridLayout::new(graph, config)
                .map(|l| Layout::Cpu(Box::new(l)))
                .map_err(|e| GpuError::InvalidInput(e.0)),
        }
    }

    /// A layout in space, which only the GPU makes.
    pub(super) fn new_layout3(
        &self,
        graph: &Graph,
        positions: &[[f32; 3]],
        config: LayoutConfig,
        space_half: f32,
    ) -> Result<Layout, GpuError> {
        let Backend::Gpu { device, queue, .. } = self else {
            return Err(GpuError::InvalidInput(
                "three dimensions need WebGPU".into(),
            ));
        };
        let layout = GpuLayout3::new(device, graph, positions, config, space_half)?;
        Ok(Layout::in_space(device, queue, layout))
    }

    /// Call `done` when everything asked for so far has been worked off.
    pub(super) fn when_done(&self, done: impl FnOnce() + Send + 'static) {
        match self {
            Backend::Gpu { queue, .. } => queue.on_submitted_work_done(done),
            Backend::Cpu => done(),
        }
    }

    /// Submit nothing.
    pub(super) fn nudge(&self) {
        if let Backend::Gpu { queue, .. } = self {
            queue.submit([]);
        }
    }
}
