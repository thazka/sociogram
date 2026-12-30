//! The layout of a scene: which nodes move where.

use super::readback::Readback;
use sociogram_core::clusters::check_clusters;
use sociogram_core::{ConfigError, Graph, GridLayout, LayoutConfig};
use sociogram_gpu::{GpuError, GpuLayout, GpuLayout3};

pub(super) enum Layout {
    Gpu(Box<OnGpu>),
    Cpu(Box<GridLayout>),
    /// Of a graph in space, always on the GPU.
    Space(Box<InSpace>),
}

pub(super) struct OnGpu {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pub(super) layout: GpuLayout,
}

pub(super) struct InSpace {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pub(super) layout: GpuLayout3,
}

impl Layout {
    pub(super) fn in_space(device: &wgpu::Device, queue: &wgpu::Queue, layout: GpuLayout3) -> Self {
        Layout::Space(Box::new(InSpace {
            device: device.clone(),
            queue: queue.clone(),
            layout,
        }))
    }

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
            Layout::Space(s) => s.layout.node_count(),
        }
    }

    /// Half the side of the square the layout works in.
    pub(super) fn space_half(&self) -> f32 {
        match self {
            Layout::Gpu(g) => g.layout.space_half(),
            Layout::Cpu(l) => l.space_half(),
            Layout::Space(s) => s.layout.space_half(),
        }
    }

    pub(super) fn alpha(&self) -> f32 {
        match self {
            Layout::Gpu(g) => g.layout.alpha(),
            Layout::Cpu(l) => l.alpha(),
            Layout::Space(s) => s.layout.alpha(),
        }
    }

    pub(super) fn is_settled(&self) -> bool {
        match self {
            Layout::Gpu(g) => g.layout.is_settled(),
            Layout::Cpu(l) => l.is_settled(),
            Layout::Space(s) => s.layout.is_settled(),
        }
    }

    pub(super) fn settings(&self) -> LayoutConfig {
        match self {
            Layout::Gpu(g) => g.layout.settings(),
            Layout::Cpu(l) => l.settings(),
            Layout::Space(s) => s.layout.settings(),
        }
    }

    pub(super) fn set_settings(&mut self, settings: LayoutConfig) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.set_settings(settings),
            Layout::Cpu(l) => l.set_settings(settings).map_err(invalid),
            Layout::Space(s) => s.layout.set_settings(settings),
        }
    }

    pub(super) fn set_energy(&mut self, energy: f32) {
        match self {
            Layout::Gpu(g) => g.layout.set_energy(energy),
            Layout::Cpu(l) => l.set_energy(energy),
            Layout::Space(s) => s.layout.set_energy(energy),
        }
    }

    pub(super) fn step(&mut self, graph: &Graph) {
        match self {
            Layout::Gpu(g) => g.layout.step(&g.device, &g.queue),
            Layout::Cpu(l) => l.step(graph),
            Layout::Space(s) => s.layout.step(&s.device, &s.queue),
        }
    }

    pub(super) fn step_held_only(&mut self) {
        match self {
            Layout::Gpu(g) => g.layout.step_held_only(&g.device, &g.queue),
            Layout::Cpu(l) => l.step_held_only(),
            Layout::Space(s) => s.layout.step_held_only(&s.device, &s.queue),
        }
    }

    /// In the plane the third number does not count.
    pub(super) fn hold(&mut self, node: u32, world: [f32; 3], heat: f32) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.hold(node, [world[0], world[1]], heat),
            Layout::Cpu(l) => l.hold(node, [world[0], world[1]], heat).map_err(invalid),
            Layout::Space(s) => s.layout.hold(node, world, heat),
        }
    }

    pub(super) fn release(&mut self) {
        match self {
            Layout::Gpu(g) => g.layout.release(),
            Layout::Cpu(l) => l.release(),
            Layout::Space(s) => s.layout.release(),
        }
    }

    pub(super) fn has_hold(&self) -> bool {
        match self {
            Layout::Gpu(g) => g.layout.has_hold(),
            Layout::Cpu(l) => l.has_hold(),
            Layout::Space(s) => s.layout.has_hold(),
        }
    }

    pub(super) fn set_pinned(&mut self, nodes: &[u32]) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.set_pinned(&g.queue, nodes),
            Layout::Cpu(l) => l.set_pinned(nodes).map_err(invalid),
            Layout::Space(s) => s.layout.set_pinned(&s.queue, nodes),
        }
    }

    /// See [`GpuLayout::set_clusters`]. In the plane the third number of a place
    /// does not count.
    pub(super) fn set_clusters(
        &mut self,
        ids: &[u32],
        count: usize,
        fixed: &[[f32; 3]],
        strength: f32,
    ) -> Result<(), GpuError> {
        check_clusters(self.node_count(), ids, count, fixed, strength).map_err(invalid)?;
        let flat = || -> Vec<[f32; 2]> { fixed.iter().map(|p| [p[0], p[1]]).collect() };
        match self {
            Layout::Gpu(g) => g
                .layout
                .set_clusters(&g.device, ids, count, &flat(), strength),
            Layout::Cpu(l) => l
                .set_clusters(ids, count, &flat(), strength)
                .map_err(invalid),
            Layout::Space(s) => s
                .layout
                .set_clusters(&s.device, ids, count, fixed, strength),
        }
    }

    pub(super) fn has_collision(&self) -> bool {
        match self {
            Layout::Gpu(g) => g.layout.has_collision(),
            Layout::Cpu(l) => l.has_collision(),
            Layout::Space(s) => s.layout.has_collision(),
        }
    }

    pub(super) fn set_collision(&mut self, radii: &[f32], strength: f32) -> Result<(), GpuError> {
        match self {
            Layout::Gpu(g) => g.layout.set_collision(&g.device, radii, strength),
            Layout::Cpu(l) => l.set_collision(radii, strength).map_err(invalid),
            Layout::Space(s) => s.layout.set_collision(&s.device, radii, strength),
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
            (Layout::Space(s), Layout::Space(old)) => {
                s.layout.carry_over(&s.device, &s.queue, &old.layout, runs);
            }
            _ => unreachable!("a change of the graph keeps the kind of layout"),
        }
    }

    /// Start copying the current positions to where the scene can read them.
    pub(super) fn read_positions(&self) -> Readback {
        match self {
            Layout::Gpu(g) => {
                let (l, n) = (&g.layout, g.layout.node_count());
                Readback::from_gpu(&g.device, &g.queue, l.positions_buffer(), n, false)
            }
            Layout::Space(s) => {
                let (l, n) = (&s.layout, s.layout.node_count());
                Readback::from_gpu(&s.device, &s.queue, l.positions_buffer(), n, true)
            }
            Layout::Cpu(l) => Readback::Here(l.positions().to_vec()),
        }
    }
}

fn invalid(e: ConfigError) -> GpuError {
    GpuError::InvalidInput(e.0)
}
