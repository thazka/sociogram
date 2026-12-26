//! The layout of a scene: which nodes move where.

use super::readback::Readback;
use sociogram_core::{ConfigError, Graph, GridLayout, LayoutConfig};
use sociogram_gpu::{check_clusters, GpuError, GpuLayout};

pub(super) enum Layout {
    Gpu(Box<OnGpu>),
    /// Clusters and collision are not simulated here yet.
    Cpu(Box<GridLayout>),
}

pub(super) struct OnGpu {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pub(super) layout: GpuLayout,
}

impl Layout {
    pub(super) fn on_gpu(device: &wgpu::Device, queue: &wgpu::Queue, layout: GpuLayout) -> Self {
        Layout::Gpu(Box::new(OnGpu {
            device: device.clone(),
            queue: queue.clone(),
            layout,
        }))
    }

    pub(super) fn node_count(&self) -> usize {
        match self {
            Layout::Gpu(g) => g.layout.node_count(),
            Layout::Cpu(l) => l.node_count(),
        }
    }

    /// Half the side of the square the layout works in.
    pub(super) fn space_half(&self) -> f32 {
        match self {
            Layout::Gpu(g) => g.layout.space_half(),
            Layout::Cpu(l) => l.space_half(),
        }
    }

    pub(super) fn alpha(&self) -> f32 {
        match self {
            Layout::Gpu(g) => g.layout.alpha(),
            Layout::Cpu(l) => l.alpha(),
        }
    }

    pub(super) fn is_settled(&self) -> bool {
        match self {
            Layout::Gpu(g) => g.layout.is_settled(),
            Layout::Cpu(l) => l.is_settled(),
        }
    }

    pub(super) fn settings(&self) -> LayoutConfig {
        match self {
            Layout::Gpu(g) => g.layout.settings(),
            Layout::Cpu(l) => l.settings(),
        }
    }

    pub(super) fn set_settings(&mut self, settings: LayoutConfig) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.set_settings(settings),
            Layout::Cpu(l) => l.set_settings(settings).map_err(invalid),
        }
    }

    pub(super) fn set_energy(&mut self, energy: f32) {
        match self {
            Layout::Gpu(g) => g.layout.set_energy(energy),
            Layout::Cpu(l) => l.set_energy(energy),
        }
    }

    pub(super) fn step(&mut self, graph: &Graph) {
        match self {
            Layout::Gpu(g) => g.layout.step(&g.device, &g.queue),
            Layout::Cpu(l) => l.step(graph),
        }
    }

    pub(super) fn step_held_only(&mut self) {
        match self {
            Layout::Gpu(g) => g.layout.step_held_only(&g.device, &g.queue),
            Layout::Cpu(l) => l.step_held_only(),
        }
    }

    pub(super) fn hold(&mut self, node: u32, world: [f32; 2], heat: f32) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.hold(node, world, heat),
            Layout::Cpu(l) => l.hold(node, world, heat).map_err(invalid),
        }
    }

    pub(super) fn release(&mut self) {
        match self {
            Layout::Gpu(g) => g.layout.release(),
            Layout::Cpu(l) => l.release(),
        }
    }

    pub(super) fn has_hold(&self) -> bool {
        match self {
            Layout::Gpu(g) => g.layout.has_hold(),
            Layout::Cpu(l) => l.has_hold(),
        }
    }

    pub(super) fn set_pinned(&mut self, nodes: &[u32]) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.set_pinned(&g.queue, nodes),
            Layout::Cpu(l) => l.set_pinned(nodes).map_err(invalid),
        }
    }

    /// See [`GpuLayout::set_clusters`].
    pub(super) fn set_clusters(
        &mut self,
        ids: &[u32],
        count: usize,
        fixed: &[[f32; 2]],
        strength: f32,
    ) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g
                .layout
                .set_clusters(&g.device, ids, count, fixed, strength),
            Layout::Cpu(l) => check_clusters(l.node_count(), ids, count, fixed, strength),
        }
    }

    pub(super) fn has_collision(&self) -> bool {
        match self {
            Layout::Gpu(g) => g.layout.has_collision(),
            Layout::Cpu(_) => false,
        }
    }

    pub(super) fn set_collision(&mut self, radii: &[f32], strength: f32) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.set_collision(&g.device, radii, strength),
            Layout::Cpu(_) => Ok(()),
        }
    }

    /// Take over the positions and movement of the nodes that stay; see
    /// [`GpuLayout::carry_over`].
    pub(super) fn carry_over(&mut self, old: &Layout, runs: &[(usize, usize, usize)]) {
        match (self, old) {
            (Layout::Gpu(g), Layout::Gpu(old)) => {
                g.layout.carry_over(&g.device, &g.queue, &old.layout, runs);
            }
            (Layout::Cpu(l), Layout::Cpu(old)) => l.carry_over(old, runs),
            _ => unreachable!("a scene never changes its backend"),
        }
    }

    /// Start copying the current positions to where the scene can read them.
    pub(super) fn read_positions(&self) -> Readback {
        match self {
            Layout::Gpu(g) => Readback::from_gpu(&g.device, &g.queue, &g.layout),
            Layout::Cpu(l) => Readback::Here(l.positions().to_vec()),
        }
    }
}

fn invalid(e: ConfigError) -> GpuError {
    GpuError::InvalidInput(e.0)
}
