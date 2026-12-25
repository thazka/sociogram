use sociogram_core::{
    Camera, Graph, GraphData, GraphError, GridLayoutConfig, PickIndex, SelectionError,
};
use sociogram_gpu::{instances_from_graph, GpuError, GpuLayout, Renderer};
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

mod camera_move;
mod capture;
mod clusters;
mod collision;
mod interaction;
mod keyboard;
mod labels;
mod legend;
mod link_hover;
mod link_look;
mod node_look;
mod pacing;
mod simulation;
mod style;
mod update;

use camera_move::CameraMove;
pub use collision::CollisionSettings;
pub use interaction::{
    LinkClickSelection, SelectHit, SelectionSummary, MAX_INDEX_LIST, MAX_POLYGON_VERTICES,
};
pub use labels::MAX_LABELS;
pub use simulation::SimulationState;
pub use update::{Change, Updated};

use crate::lod::{adapt_lod, auto_space_half, LinkFade, LINK_FADE_AUTO_MIN_LINKS};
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

#[derive(Debug)]
pub enum SceneError {
    Graph(GraphError),
    Gpu(GpuError),
    Selection(SelectionError),
}

impl fmt::Display for SceneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SceneError::Graph(e) => write!(f, "invalid graph: {e}"),
            SceneError::Gpu(e) => write!(f, "{e}"),
            SceneError::Selection(e) => write!(f, "{e}"),
        }
    }
}

impl From<SelectionError> for SceneError {
    fn from(e: SelectionError) -> Self {
        SceneError::Selection(e)
    }
}

impl std::error::Error for SceneError {}

impl From<GraphError> for SceneError {
    fn from(e: GraphError) -> Self {
        SceneError::Graph(e)
    }
}

impl From<GpuError> for SceneError {
    fn from(e: GpuError) -> Self {
        SceneError::Gpu(e)
    }
}

type MapStatus = Arc<Mutex<Option<Result<(), String>>>>;

/// A position readback in flight.
struct Readback {
    buffer: wgpu::Buffer,
    status: MapStatus,
}

/// Everything needed to show one graph: data, GPU layout, renderer, camera and
/// a CPU snapshot of the positions for picking. Independent of any window or
/// canvas, so it can be tested with an offscreen texture.
pub struct Scene {
    options: SceneOptions,
    link_fade: LinkFade,
    link_count: usize,
    /// Smoothed frame time reported by the host, and the fade scale derived from it.
    frame_ema: Option<f32>,
    lod_scale: f32,
    format: wgpu::TextureFormat,
    capture: Option<CaptureJob>,
    camera: Camera,
    renderer: Renderer,
    layout: Option<GpuLayout>,
    max_size: f32,
    snapshot: Vec<[f32; 2]>,
    pick: PickIndex,
    readback: Option<Readback>,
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
    pub fn new(
        device: &wgpu::Device,
        format: wgpu::TextureFormat,
        viewport: [f32; 2],
        options: SceneOptions,
    ) -> Self {
        Scene {
            link_fade: options.link_fade,
            link_count: 0,
            frame_ema: None,
            lod_scale: 1.0,
            options,
            format,
            capture: None,
            camera: Camera::new(viewport),
            renderer: Renderer::new(device, format),
            layout: None,
            max_size: 0.0,
            snapshot: Vec::new(),
            pick: PickIndex::build(&[], 1.0),
            readback: None,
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
    pub fn set_data(&mut self, device: &wgpu::Device, data: GraphData) -> Result<(), SceneError> {
        let has_positions = data.positions.is_some();
        let sizes_given = data.sizes.is_some();
        let graph = Graph::new(data)?;
        if graph.node_count() == 0 {
            self.layout = None;
            self.link_count = 0;
            self.graph = None;
            self.reset_interaction(0, 0);
            self.reset_simulation(false, has_positions);
            self.label_weights = Vec::new();
            self.style = Default::default();
            self.reset_node_look(device);
            self.reset_link_emphasis(device);
            self.renderer.set_nodes(device, &[]);
            self.renderer.set_links(device, &[]);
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
        let layout = GpuLayout::new(device, &graph, layout_config)?;
        let (nodes, links) =
            instances_from_graph(&graph, self.options.link_color, self.options.link_width);
        self.link_count = links.len();
        self.frame_ema = None;
        self.lod_scale = 1.0;
        self.renderer.set_nodes(device, &nodes);
        self.renderer.set_links(device, &links);
        self.renderer
            .set_positions(device, layout.positions_buffer());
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
        self.reset_node_look(device);
        self.reset_link_emphasis(device);
        self.sync_collision(device)?;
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
        if let Some((lo, hi)) = bounds(&self.snapshot) {
            self.camera.fit_bounds(lo, hi, FIT_PADDING_PX);
        }
    }

    pub fn resize(&mut self, width: f32, height: f32) {
        self.camera.viewport = [width.max(1.0), height.max(1.0)];
        if self.auto_fit {
            self.fit_to_snapshot();
        }
    }

    pub fn pan_by_pixels(&mut self, dx: f32, dy: f32) {
        self.auto_fit = false;
        self.cancel_camera_move();
        self.camera.pan_by_pixels(dx, dy);
    }

    pub fn zoom_at(&mut self, factor: f32, x: f32, y: f32) {
        self.auto_fit = false;
        self.cancel_camera_move();
        self.camera.zoom_at(factor, [x, y]);
    }

    /// Tell the scene how long the last frame took (milliseconds between
    /// presented frames). In [`LinkFade::Auto`] mode large graphs get a stricter
    /// link fade while frames are slow and a more generous one when there is
    /// headroom, so the page stays interactive on weaker GPUs.
    pub fn report_frame_time(&mut self, ms: f32) {
        (self.frame_ema, self.lod_scale) = adapt_lod(self.frame_ema, self.lod_scale, ms);
    }

    /// Current adaptive fade scale (1.0 = unscaled, never below [`LOD_MIN_SCALE`]).
    pub fn link_lod_scale(&self) -> f32 {
        self.lod_scale
    }

    /// Choose how links fade out by on-screen length; see [`LinkFade`].
    pub fn set_link_fade(&mut self, mode: LinkFade) {
        self.link_fade = mode;
    }

    /// Push the effective fade range to the renderer (depends on the viewport
    /// and, in `Auto` mode, on the number of links). `side` is the longer side
    /// of the picture and `scale` its size relative to the screen (1 on screen).
    fn apply_link_fade(&mut self, side: f32, scale: f32) {
        let (start, end) = match self.link_fade {
            LinkFade::Off => (0.0, 0.0),
            LinkFade::Px { start, end } => (start * scale, end * scale),
            LinkFade::Auto if self.link_count >= LINK_FADE_AUTO_MIN_LINKS => {
                (side * 0.125 * self.lod_scale, side * 0.375 * self.lod_scale)
            }
            LinkFade::Auto => (0.0, 0.0),
        };
        self.renderer.set_link_fade(start, end);
    }

    /// Ask to be told when the GPU has finished everything submitted so far
    /// (pipelines compiled, buffers uploaded, the first layout steps and frame).
    /// Check with [`Scene::poll_idle`]; on native targets the caller must also
    /// poll the device. Asking again before the answer arrives starts over.
    pub fn request_idle(&mut self, queue: &wgpu::Queue) {
        self.idle_done.store(false, Ordering::Release);
        let done = Arc::clone(&self.idle_done);
        queue.on_submitted_work_done(move || done.store(true, Ordering::Release));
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
    pub fn frame(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, view: &wgpu::TextureView) {
        self.flush_node_look(device);
        self.apply_link_fade(self.camera.viewport[0].max(self.camera.viewport[1]), 1.0);
        self.renderer.set_camera(queue, &self.camera);
        self.advance_layout(device, queue);
        let mut encoder = device.create_command_encoder(&Default::default());
        self.renderer
            .render(&mut encoder, view, self.options.background);
        queue.submit([encoder.finish()]);
        self.frames.sent(queue);
    }

    /// Start copying the current positions to the CPU (for picking and fitting).
    /// Returns whether a copy was started: false while a previous readback is
    /// still in flight, or when there is no layout. The result is
    /// picked up by [`Scene::poll_snapshot`]; on native targets the caller must
    /// also poll the device for the copy to complete.
    pub fn request_snapshot(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) -> bool {
        let Some(layout) = &self.layout else {
            return false;
        };
        // One readback at a time. It queues behind the layout steps already
        // submitted, so a snapshot arrives within a frame or two even while the
        // layout is running; the camera must keep following a growing graph.
        if self.readback.is_some() {
            return false;
        }
        let size = layout.node_count() as u64 * std::mem::size_of::<[f32; 2]>() as u64;
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram snapshot"),
            size,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(layout.positions_buffer(), 0, &buffer, 0, size);
        queue.submit([encoder.finish()]);

        let status: MapStatus = Arc::new(Mutex::new(None));
        let callback_status = Arc::clone(&status);
        buffer.slice(..).map_async(wgpu::MapMode::Read, move |r| {
            if let Ok(mut s) = callback_status.lock() {
                *s = Some(r.map_err(|e| e.to_string()));
            }
        });
        self.readback = Some(Readback { buffer, status });
        true
    }

    /// Apply a finished readback. Returns true when the snapshot was updated.
    pub fn poll_snapshot(&mut self) -> bool {
        let Some(readback) = &self.readback else {
            return false;
        };
        let outcome = readback.status.lock().ok().and_then(|mut s| s.take());
        let Some(outcome) = outcome else { return false };
        let updated = if outcome.is_ok() {
            let mapped = readback
                .buffer
                .slice(..)
                .get_mapped_range()
                .expect("mapped range");
            let positions = bytemuck_positions(&mapped);
            drop(mapped);
            readback.buffer.unmap();
            self.pick = PickIndex::build(&positions, 16.0);
            self.snapshot = positions;
            self.snapshot_version += 1;
            if self.auto_fit {
                self.fit_to_snapshot();
            }
            true
        } else {
            false
        };
        self.readback = None;
        updated
    }

    /// Node under the screen position (physical pixels), if any, using the
    /// latest snapshot.
    pub fn pick(&self, x: f32, y: f32) -> Option<usize> {
        let world = self.camera.screen_to_world([x, y]);
        let radius = (PICK_RADIUS_PX / self.camera.zoom).max(self.max_size);
        self.pick.nearest_within(world, radius)
    }

    /// Latest CPU copy of the node positions.
    pub fn snapshot(&self) -> &[[f32; 2]] {
        &self.snapshot
    }
}

fn bytemuck_positions(bytes: &[u8]) -> Vec<[f32; 2]> {
    bytes
        .as_chunks::<8>()
        .0
        .iter()
        .map(|c| {
            [
                f32::from_le_bytes([c[0], c[1], c[2], c[3]]),
                f32::from_le_bytes([c[4], c[5], c[6], c[7]]),
            ]
        })
        .collect()
}
