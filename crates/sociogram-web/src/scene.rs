use sociogram_core::{Camera, Graph, GraphData, GridLayoutConfig, PickIndex};
use sociogram_gpu::instances_from_graph;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

mod backend;
mod camera_move;
mod canvas;
mod capture;
mod clusters;
mod collision;
mod error;
mod interaction;
mod keyboard;
mod labels;
mod layout;
mod legend;
mod link_hover;
mod link_look;
mod motion;
mod node_look;
mod pacing;
mod painter;
mod readback;
mod simulation;
mod space;
mod style;
mod update;

use backend::Backend;
use camera_move::CameraMove;
pub use collision::CollisionSettings;
pub use error::{GraphSize, SceneError};
pub use interaction::{
    LinkClickSelection, SelectHit, SelectionSummary, MAX_INDEX_LIST, MAX_POLYGON_VERTICES,
};
pub use labels::MAX_LABELS;
use layout::Layout;
use painter::Painter;
use readback::{Positions, ReadFailed, Readback};
pub use simulation::SimulationState;
use space::Space;
pub use space::{SeenLabel, SpaceLook};
pub use update::{Change, Updated};

use crate::lod::{auto_space_half, LinkFade};
pub use canvas::{Items, NewImages, Picture};
use capture::CaptureJob;
pub use capture::{Capture, MAX_CAPTURE_SIDE};

/// Screen-space padding (pixels) kept around the graph when fitting the view.
const FIT_PADDING_PX: f32 = 40.0;
/// Hover/click tolerance in screen pixels.
const PICK_RADIUS_PX: f32 = 6.0;

#[derive(Debug, Clone)]
pub struct SceneOptions {
    pub layout: GridLayoutConfig,
    /// Layout iterations per rendered frame (while the layout is not settled).
    pub steps_per_frame: u32,
    pub link_color: [f32; 4],
    pub link_width: f32,
    pub background: wgpu::Color,
    pub link_fade: LinkFade,
    /// Grow the layout space with the node count (see [`auto_space_half`]).
    /// Turn off to use `layout.space_half` exactly.
    pub auto_space: bool,
}

impl Default for SceneOptions {
    fn default() -> Self {
        SceneOptions {
            layout: GridLayoutConfig::default(),
            steps_per_frame: 1,
            link_color: [0.55, 0.60, 0.70, 0.35],
            link_width: 1.0,
            background: wgpu::Color {
                r: 0.043,
                g: 0.055,
                b: 0.075,
                a: 1.0,
            },
            link_fade: LinkFade::Auto,
            auto_space: true,
        }
    }
}

/// Everything needed to show one graph: data, layout, painter, camera and
/// a CPU snapshot of the positions for picking. Independent of any window or
/// canvas, so it can be tested with an offscreen texture.
pub struct Scene {
    options: SceneOptions,
    /// The largest graph accepted.
    size_limit: Option<GraphSize>,
    link_fade: LinkFade,
    link_count: usize,
    /// What moves, and how much detail that leaves time for.
    motion: motion::Motion,
    backend: Backend,
    capture: Option<CaptureJob>,
    camera: Camera,
    painter: Painter,
    layout: Option<Layout>,
    max_size: f32,
    snapshot: Vec<[f32; 2]>,
    pick: PickIndex,
    readback: Option<Readback>,
    /// The layout moved nodes since the last readback was started.
    snapshot_stale: bool,
    auto_fit: bool,
    /// One number per node that ranks it for labelling.
    label_weights: Vec<f32>,
    weights_from: labels::WeightsFrom,
    /// The current colours and sizes of nodes and links.
    style: style::StyleState,
    /// Version of the node positions in `snapshot`: it changes with them.
    snapshot_version: u64,
    pick_state: link_look::PickState,
    /// Clusters of nodes.
    clusters: clusters::ClusterState,
    /// How overlapping nodes push apart.
    collision: CollisionSettings,
    /// The hovered and the focused link.
    emphasis: link_hover::EmphasisState,
    /// Shapes and images of nodes.
    node_look: node_look::NodeLookState,
    /// The look shared by all links.
    link_look: sociogram_core::links::LinkLook,
    /// A camera animation in progress.
    camera_move: Option<CameraMove>,
    /// True while a batch of layout steps is still executing on the GPU.
    layout_busy: Arc<AtomicBool>,
    frames: pacing::FramesInFlight,
    /// Set by the GPU when everything submitted before `request_idle` has finished.
    idle_done: Arc<AtomicBool>,
    idle_waiting: bool,
    /// The validated graph, kept for selection (edges and neighbours).
    graph: Option<Graph>,
    interaction: interaction::InteractionState,
    simulation: simulation::SimulationControl,
    /// Set while the graph is in space, not in the plane.
    space: Option<Space>,
    space_look: SpaceLook,
    /// The third coordinate of the nodes, kept while the graph is in the plane.
    /// Empty when there is none.
    depths: Vec<f32>,
}

fn bounds(points: &[[f32; 2]]) -> Option<([f32; 2], [f32; 2])> {
    let first = *points.first()?;
    let (mut lo, mut hi) = (first, first);
    for p in points {
        for k in 0..2 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    Some((lo, hi))
}

impl Scene {
    /// A scene that computes and draws on the GPU, into frames of `format`.
    pub fn new(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        format: wgpu::TextureFormat,
        viewport: [f32; 2],
        options: SceneOptions,
    ) -> Self {
        let backend = Backend::Gpu {
            device: device.clone(),
            queue: queue.clone(),
            format,
        };
        Self::on(backend, viewport, options)
    }

    /// A scene for a browser without WebGPU: the layout runs on the CPU and the
    /// host draws what [`Scene::picture`] says on a 2D canvas.
    pub fn new_on_cpu(viewport: [f32; 2], options: SceneOptions) -> Self {
        Self::on(Backend::Cpu, viewport, options)
    }

    /// Refuse graphs with more nodes or links than this; `None` takes any. The
    /// graph on screen stays, whatever its size.
    pub fn set_size_limit(&mut self, limit: Option<GraphSize>) {
        self.size_limit = limit;
    }

    fn check_size(&self, nodes: usize, links: usize) -> Result<(), SceneError> {
        match self.size_limit {
            Some(limit) if nodes > limit.nodes || links > limit.links => {
                let size = GraphSize { nodes, links };
                Err(SceneError::TooLarge { size, limit })
            }
            _ => Ok(()),
        }
    }

    fn on_gpu(&self) -> bool {
        matches!(self.backend, Backend::Gpu { .. })
    }

    fn on(backend: Backend, viewport: [f32; 2], options: SceneOptions) -> Self {
        Scene {
            size_limit: None,
            link_fade: options.link_fade,
            link_count: 0,
            motion: Default::default(),
            options,
            capture: None,
            camera: Camera::new(viewport),
            painter: backend.new_painter(),
            backend,
            layout: None,
            max_size: 0.0,
            snapshot: Vec::new(),
            pick: PickIndex::build(&[], 1.0),
            readback: None,
            snapshot_stale: false,
            auto_fit: true,
            label_weights: Vec::new(),
            weights_from: Default::default(),
            style: Default::default(),
            link_look: Default::default(),
            snapshot_version: 0,
            pick_state: Default::default(),
            clusters: Default::default(),
            collision: Default::default(),
            emphasis: Default::default(),
            node_look: Default::default(),
            camera_move: None,
            layout_busy: Arc::new(AtomicBool::new(false)),
            frames: Default::default(),
            idle_done: Arc::new(AtomicBool::new(false)),
            idle_waiting: false,
            graph: None,
            interaction: Default::default(),
            simulation: Default::default(),
            space: None,
            space_look: Default::default(),
            depths: Vec::new(),
        }
    }

    pub fn camera(&self) -> &Camera {
        &self.camera
    }

    pub fn node_count(&self) -> usize {
        self.layout.as_ref().map_or(0, |l| l.node_count())
    }

    pub fn is_settled(&self) -> bool {
        self.layout.as_ref().is_none_or(|l| l.is_settled())
    }

    /// Replace the graph. On error the previous graph stays in place.
    pub fn set_data(&mut self, data: GraphData) -> Result<(), SceneError> {
        let has_positions = data.positions.is_some();
        let sizes_given = data.sizes.is_some();
        self.check_size(data.node_count, data.edges.len())?;
        let graph = Graph::new(data)?;
        self.finish_leaving();
        if graph.node_count() == 0 {
            self.layout = None;
            self.link_count = 0;
            self.graph = None;
            self.reset_interaction(0, 0);
            self.reset_simulation(false, has_positions);
            self.label_weights = Vec::new();
            self.style = Default::default();
            self.reset_node_look();
            self.reset_link_emphasis();
            self.painter.set_nodes(&[]);
            self.painter.set_links(&[]);
            self.depths = Vec::new();
            self.start_in_space(Vec::new());
            self.reset_snapshot(Vec::new(), 0.0);
            return Ok(());
        }
        let mut layout_config = self.options.layout;
        if self.options.auto_space {
            layout_config.space_half = auto_space_half(
                graph.node_count(),
                &layout_config.base,
                layout_config.space_half,
            );
        }
        let layout = if self.space.is_some() {
            self.layout_in_space(&graph, has_positions)?
        } else {
            self.backend.new_layout(&graph, layout_config)?
        };
        self.depths = graph.depths().map(<[f32]>::to_vec).unwrap_or_default();
        let (nodes, links) =
            instances_from_graph(&graph, self.options.link_color, self.options.link_width);
        self.link_count = links.len();
        self.motion.reset();
        self.painter.set_nodes(&nodes);
        self.painter.set_links(&links);
        self.painter.set_positions(&layout);
        let max_size = graph.sizes().iter().copied().fold(0.0, f32::max);
        self.reset_snapshot(graph.positions().to_vec(), max_size);
        self.clusters = Default::default(); // the new layout has none
        self.reset_interaction(graph.node_count(), graph.edge_count());
        self.reset_simulation(graph.edge_count() > 0, has_positions);
        self.label_weights = labels::default_weights(&graph, sizes_given);
        self.weights_from = if sizes_given {
            labels::WeightsFrom::Sizes
        } else {
            labels::WeightsFrom::Degree
        };
        self.style =
            style::StyleState::from_graph(&graph, self.options.link_color, self.options.link_width);
        self.interaction.edge_instance = sociogram_gpu::edge_instance_map(&graph);
        self.graph = Some(graph);
        self.layout = Some(layout);
        self.reset_node_look();
        self.reset_link_emphasis();
        self.sync_collision()?;
        Ok(())
    }

    fn reset_snapshot(&mut self, positions: Vec<[f32; 2]>, max_size: f32) {
        self.max_size = max_size;
        self.pick = PickIndex::build(&positions, 16.0);
        self.snapshot = positions;
        self.snapshot_version += 1;
        self.pick_state = Default::default();
        self.readback = None;
        self.auto_fit = true;
        self.camera_move = None;
        self.fit_to_snapshot();
    }

    fn fit_to_snapshot(&mut self) {
        if self.space.is_some() {
            return self.fit_to_space();
        }
        if let Some((lo, hi)) = bounds(&self.snapshot) {
            self.camera.fit_bounds(lo, hi, FIT_PADDING_PX);
        }
    }

    pub fn resize(&mut self, width: f32, height: f32) {
        self.camera.viewport = [width.max(1.0), height.max(1.0)];
        self.resize3(self.camera.viewport);
        if self.auto_fit {
            self.fit_to_snapshot();
        }
    }

    pub fn pan_by_pixels(&mut self, dx: f32, dy: f32) {
        if self.space.is_some() && self.pan3(dx, dy) {
            return;
        }
        self.auto_fit = false;
        self.cancel_camera_move();
        self.motion.camera_moved();
        self.camera.pan_by_pixels(dx, dy);
    }

    pub fn zoom_at(&mut self, factor: f32, x: f32, y: f32) {
        if self.space.is_some() && self.zoom3(factor, x, y) {
            return;
        }
        self.auto_fit = false;
        self.cancel_camera_move();
        self.motion.camera_moved();
        self.camera.zoom_at(factor, [x, y]);
    }

    /// Ask to be told when the GPU has finished everything submitted so far
    /// (pipelines compiled, buffers uploaded, the first layout steps and frame).
    /// Check with [`Scene::poll_idle`]; on native targets the caller must also
    /// poll the device. Asking again before the answer arrives starts over.
    pub fn request_idle(&mut self) {
        self.idle_done.store(false, Ordering::Release);
        let done = Arc::clone(&self.idle_done);
        self.backend
            .when_done(move || done.store(true, Ordering::Release));
        self.idle_waiting = true;
    }

    /// True once, when the GPU has finished the work present at the last
    /// [`Scene::request_idle`]. False while still waiting and when nothing was asked.
    pub fn poll_idle(&mut self) -> bool {
        if self.idle_waiting && self.idle_done.load(Ordering::Acquire) {
            self.idle_waiting = false;
            return true;
        }
        false
    }

    /// Run layout steps and draw one frame into `view`.
    pub fn frame(&mut self, view: &wgpu::TextureView) {
        self.advance();
        self.painter.draw(view, self.options.background);
        self.frames.sent(&self.backend);
    }

    /// Run layout steps and get the next frame ready. Without a GPU the host
    /// then draws [`Scene::picture_on_screen`].
    pub fn advance(&mut self) {
        self.flush_node_look();
        self.project();
        self.begin_frame();
        self.aim_painter(1.0);
        self.advance_layout();
    }

    /// What the 2D canvas should show now, in the detail the last
    /// [`Scene::advance`] chose. `None` when the GPU draws.
    pub fn picture_on_screen(&mut self) -> Option<Picture> {
        let positions = match &self.layout {
            Some(Layout::Cpu(l)) => l.positions(),
            _ => &[],
        };
        self.painter.picture(positions, self.options.background)
    }

    /// Images of nodes that the host has to put on its sheet before it draws the
    /// next picture. `None` when there are none, or when the GPU draws.
    pub fn take_new_images(&mut self) -> Option<NewImages> {
        self.painter.take_new_images()
    }

    /// Start copying the current positions to the CPU (for picking and fitting).
    /// Returns whether a copy was started: false while a previous readback is
    /// still in flight, or when there is no layout. The result is
    /// picked up by [`Scene::poll_snapshot`]; on native targets the caller must
    /// also poll the device for the copy to complete.
    pub fn request_snapshot(&mut self) -> bool {
        let Some(layout) = &self.layout else {
            return false;
        };
        // One readback at a time. It queues behind the layout steps already
        // submitted, so a snapshot arrives within a frame or two even while the
        // layout is running; the camera must keep following a growing graph.
        if self.readback.is_some() {
            return false;
        }
        self.readback = Some(layout.read_positions());
        self.snapshot_stale = false;
        true
    }

    /// Whether the last readback, finished or not, has the current positions, so
    /// another one would bring nothing new.
    pub fn snapshot_is_current(&self) -> bool {
        !self.snapshot_stale
    }

    /// Apply a finished readback. Returns true when the snapshot was updated.
    pub fn poll_snapshot(&mut self) -> bool {
        let Some(outcome) = self.readback.as_mut().and_then(Readback::take) else {
            return false;
        };
        let updated = outcome.is_ok();
        match outcome {
            Ok(Positions::Flat(positions)) => {
                self.pick = PickIndex::build(&positions, 16.0);
                self.snapshot = positions;
                self.snapshot_version += 1;
                if self.auto_fit {
                    self.fit_to_snapshot();
                }
            }
            Ok(Positions::Deep(positions)) => self.set_positions3(positions),
            Err(ReadFailed) => self.snapshot_stale = true,
        }
        self.readback = None;
        updated
    }

    /// Node under the screen position (physical pixels), if any, using the
    /// latest snapshot.
    pub fn pick(&self, x: f32, y: f32) -> Option<usize> {
        if self.space.is_some() {
            return self.pick3(x, y, PICK_RADIUS_PX);
        }
        let world = self.camera.screen_to_world([x, y]);
        let radius = (PICK_RADIUS_PX / self.camera.zoom).max(self.max_size);
        self.pick.nearest_within(world, radius)
    }

    /// Latest CPU copy of the node positions; in space, where they are on screen
    /// (in pixels from the middle, y up).
    pub fn snapshot(&self) -> &[[f32; 2]] {
        &self.snapshot
    }
}
