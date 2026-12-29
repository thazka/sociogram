//! A graph in space. The scene keeps working in the plane of the screen: while
//! it is in space, `snapshot` holds where the nodes are on screen (in pixels
//! from the middle, y up) and the flat camera looks at exactly that. So labels,
//! selecting and finding links work the same way, and only what really needs
//! the third coordinate is here.

use super::interaction::invalid;
use super::layout::Layout;
use super::{Scene, SceneError};
use crate::lod::auto_space_half;
use sociogram_core::camera3::{DEFAULT_FOV, MAX_FOV, MIN_FOV};
use sociogram_core::rng::Rng;
use sociogram_core::{Camera, Camera3, Graph};
use sociogram_gpu::View3;

mod camera;
mod crowd;
mod labels;
mod switch;

use camera::{Move, Spin};
pub use labels::SeenLabel;

/// How a graph in space looks. Stays when the graph or the dimensions change.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpaceLook {
    /// Shade nodes as spheres instead of drawing flat discs.
    pub spheres: bool,
    /// How far things at the back fade into the background, 0 to 1.
    pub depth_fade: f32,
    /// Vertical field of view, in radians.
    pub fov: f32,
}

impl Default for SpaceLook {
    fn default() -> Self {
        SpaceLook {
            spheres: true,
            depth_fade: 0.7,
            fov: DEFAULT_FOV,
        }
    }
}

/// What a scene in space has besides the flat one.
pub(super) struct Space {
    pub(super) camera: Camera3,
    pub(super) positions: Vec<[f32; 3]>,
    /// The nodes on screen are not where the camera sees them now.
    stale: bool,
    /// How far away each node is, not a number behind the camera.
    fars: Vec<f32>,
    /// Where the haze starts and is thickest, as distances from the eye.
    haze: [f32; 2],
    link_opacity: f32,
    moving: Option<Move>,
    spin: Option<Spin>,
    /// Since when the camera has less than its full depth without an animation.
    rising_ms: Option<f64>,
    /// Where the dragged node is held.
    held: [f32; 3],
}

impl Space {
    fn new(camera: Camera3, positions: Vec<[f32; 3]>) -> Self {
        Space {
            camera,
            positions,
            stale: true,
            fars: Vec::new(),
            haze: [0.0, 1.0],
            link_opacity: 1.0,
            moving: None,
            spin: None,
            rising_ms: None,
            held: [0.0; 3],
        }
    }

    pub(super) fn is_moving(&self) -> bool {
        self.moving.is_some() || self.spin.is_some() || self.camera.relief < 1.0
    }

    /// On its way to the plane.
    fn is_leaving(&self) -> bool {
        self.moving.as_ref().is_some_and(|m| m.then_flat)
    }
}

/// Random numbers from -1 to 1, the same ones every time.
fn noise() -> impl FnMut() -> f32 {
    let mut rng = Rng::new(43);
    move || rng.next_f32() * 2.0 - 1.0
}

/// The third coordinate of nodes that only have two. Not exactly 0, or no force
/// would ever move them out of the plane: `share` of the size of the graph.
fn thin(flat: &[[f32; 2]], share: f32) -> Vec<f32> {
    let size = super::bounds(flat).map_or(0.0, |(lo, hi)| (hi[0] - lo[0]).max(hi[1] - lo[1]));
    let mut noise = noise();
    flat.iter().map(|_| noise() * size * share * 0.5).collect()
}

fn joined(flat: &[[f32; 2]], depths: &[f32]) -> Vec<[f32; 3]> {
    flat.iter()
        .zip(depths)
        .map(|(p, &z)| [p[0], p[1], z])
        .collect()
}

impl Scene {
    /// The look of graphs in space, used whenever the scene is.
    pub fn space_look(&self) -> SpaceLook {
        self.space_look
    }

    pub fn set_space_look(&mut self, look: SpaceLook) -> Result<(), SceneError> {
        if !(0.0..=1.0).contains(&look.depth_fade) {
            return Err(invalid("the depth fade must be from 0 to 1"));
        }
        if !(MIN_FOV * 0.999..=MAX_FOV * 1.001).contains(&look.fov) {
            return Err(invalid("the field of view must be from 10 to 120 degrees"));
        }
        self.space_look = look;
        if let Some(space) = &mut self.space {
            space.camera.fov = look.fov;
            space.stale = true;
        }
        Ok(())
    }

    /// New data for a scene in space: a layout that starts where the data says,
    /// or in a cube of random places.
    pub(super) fn layout_in_space(
        &mut self,
        graph: &Graph,
        has_positions: bool,
    ) -> Result<Layout, SceneError> {
        let flat = graph.positions();
        let positions = match graph.depths() {
            Some(depths) => joined(flat, depths),
            None => joined(flat, &thin(flat, if has_positions { 0.001 } else { 1.0 })),
        };
        let layout = self.new_layout3(graph, &positions, 0.0)?;
        self.start_in_space(positions);
        Ok(layout)
    }

    /// See new nodes the way a graph in space is seen first. Does nothing in the plane.
    pub(super) fn start_in_space(&mut self, positions: Vec<[f32; 3]>) {
        if let Some(space) = &mut self.space {
            let viewport = space.camera.viewport;
            *space = Space::new(self.space_look.start(viewport), positions);
        }
    }

    fn new_layout3(
        &self,
        graph: &Graph,
        positions: &[[f32; 3]],
        at_least: f32,
    ) -> Result<Layout, SceneError> {
        let config = self.options.layout;
        let mut half = config.space_half;
        if self.options.auto_space {
            half = auto_space_half(graph.node_count(), &config.base, half).max(at_least);
        }
        Ok(self
            .backend
            .new_layout3(graph, positions, config.base, half)?)
    }

    /// The layout of a changed graph; `positions` has the added nodes too.
    pub(super) fn changed_layout3(
        &self,
        graph: &Graph,
        positions: &[[f32; 3]],
        old: &Layout,
    ) -> Result<Layout, SceneError> {
        self.new_layout3(graph, positions, old.space_half())
    }

    /// The nodes are somewhere else now.
    pub(super) fn set_positions3(&mut self, positions: Vec<[f32; 3]>) {
        if let Some(space) = &mut self.space {
            space.positions = positions;
            space.stale = true;
        }
        if self.auto_fit {
            self.fit_to_space();
        }
    }

    /// Bring where the nodes are on screen up to date. Does nothing in the plane.
    pub(super) fn project(&mut self) {
        let longest = self.still_fade_range()[1];
        let Some(space) = self.space.as_mut().filter(|s| s.stale) else {
            return;
        };
        space.stale = false;
        self.camera = Camera::new(space.camera.viewport);
        let project = space.camera.projector();
        // Mean and spread of the distances, as sums.
        let (mut n, mut sum, mut squares) = (0.0f64, 0.0f64, 0.0f64);
        self.snapshot.clear();
        space.fars.clear();
        self.snapshot.extend(space.positions.iter().map(|&p| {
            // Nodes behind the camera are nowhere; whatever searches skips those.
            let seen = project(p);
            space.fars.push(seen.map_or(f32::NAN, |q| q.far));
            seen.map_or([f32::NAN; 2], |q| {
                let far = f64::from(q.far);
                n += 1.0;
                sum += far;
                squares += far * far;
                q.at
            })
        }));
        self.snapshot_version += 1;
        if n > 0.0 {
            let mean = sum / n;
            let spread = (squares / n - mean * mean).max(0.0).sqrt();
            let [start, end] = [mean - spread, mean + 2.0 * spread];
            // A flat graph seen from the front has no depth to show.
            space.haze = [start as f32, end.max(start + mean * 0.05) as f32];
        }
        let edges = self.graph.as_ref().map_or(&[][..], |g| g.edges());
        space.link_opacity =
            crowd::link_opacity(&self.snapshot, edges, space.camera.viewport, longest);
    }

    /// Tell the painter where the camera is.
    pub(super) fn aim_painter(&mut self, scale: f32) {
        let Some(space) = &self.space else {
            self.painter.set_camera(&self.camera);
            return;
        };
        let mut camera = space.camera;
        camera.viewport = camera.viewport.map(|side| (side * scale).round().max(1.0));
        camera.zoom *= scale;
        let color = self.options.background;
        let view = View3 {
            haze: space.haze,
            haze_strength: self.space_look.depth_fade,
            background: [color.r as f32, color.g as f32, color.b as f32],
            spheres: self.space_look.spheres,
            link_opacity: space.link_opacity,
        };
        self.painter.set_camera3(&camera, &view);
    }

    /// How much larger than its size a node is drawn, if it is on screen.
    pub(super) fn node_scale3(&self, node: usize) -> Option<f32> {
        let camera = &self.space.as_ref()?.camera;
        let far = camera.project(*self.positions3()?.get(node)?)?.far;
        Some(camera.zoom.sqrt() * camera.distance() / far)
    }

    pub(super) fn positions3(&self) -> Option<&[[f32; 3]]> {
        self.space.as_ref().map(|s| &s.positions[..])
    }

    /// The node at a position on screen: the one in front if several are drawn
    /// there, else the closest one whose middle is at most `reach` pixels away.
    pub(super) fn pick3(&self, x: f32, y: f32, reach: f32) -> Option<usize> {
        let camera = &self.space.as_ref()?.camera;
        let at = [x - camera.viewport[0] * 0.5, camera.viewport[1] * 0.5 - y];
        let (project, grown) = (camera.projector(), camera.zoom.sqrt() * camera.distance());
        // Distance from the eye, for a node under the pointer; from the pointer otherwise.
        let mut front: Option<(f32, usize)> = None;
        let mut beside: Option<(f32, usize)> = None;
        for (i, &p) in self.positions3()?.iter().enumerate() {
            let Some(q) = project(p) else { continue };
            let radius = (self.drawn_size(i) * grown / q.far).max(1.0);
            let gap = (q.at[0] - at[0]).hypot(q.at[1] - at[1]);
            if gap <= radius {
                if front.is_none_or(|(far, _)| q.far < far) {
                    front = Some((q.far, i));
                }
            } else if gap <= reach && beside.is_none_or(|(best, _)| gap < best) {
                beside = Some((gap, i));
            }
        }
        front.or(beside).map(|(_, i)| i)
    }

    /// Hold the node under the pointer; dragging moves it parallel to the screen.
    pub(super) fn grab3(&mut self, node: usize) -> Option<[f32; 3]> {
        let space = self.space.as_mut()?;
        space.held = *space.positions.get(node)?;
        Some(space.held)
    }

    /// Where the held node goes when it is to be at a position on screen.
    pub(super) fn drag3(&mut self, screen: [f32; 2]) -> Option<[f32; 3]> {
        let space = self.space.as_mut()?;
        let far = space.camera.project(space.held)?.far;
        space.held = space.camera.screen_to_world(screen, far);
        Some(space.held)
    }

    /// The point under a screen position: as far away as the node that is being
    /// dragged, or else as the target. In the plane the third number is 0.
    pub fn screen_to_world3(&self, screen: [f32; 2]) -> [f32; 3] {
        let Some(space) = &self.space else {
            let [x, y] = self.camera.screen_to_world(screen);
            return [x, y, 0.0];
        };
        let camera = &space.camera;
        let held = self.dragging().and_then(|_| camera.project(space.held));
        camera.screen_to_world(screen, held.map_or(camera.distance(), |q| q.far))
    }

    /// Where a node is in the world, from the latest snapshot. In the plane the
    /// third number is 0.
    pub fn node_position(&self, index: usize) -> Option<[f32; 3]> {
        match self.positions3() {
            Some(positions) => positions.get(index).copied(),
            None => self.snapshot.get(index).map(|p| [p[0], p[1], 0.0]),
        }
    }

    /// Where a point is on screen; `None` behind the camera. In the plane the
    /// third number does not count.
    pub fn world_to_screen3(&self, p: [f32; 3]) -> Option<[f32; 2]> {
        match &self.space {
            Some(space) => space.camera.world_to_screen(p),
            None => Some(self.camera.world_to_screen([p[0], p[1]])),
        }
    }
}
