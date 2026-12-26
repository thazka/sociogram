//! Drawing without a GPU. The host draws on a 2D canvas; this works out what:
//! where every node and link is on screen and in which colour, by the same
//! rules as the shaders. It is plain numbers, so the host only repeats them.

use sociogram_core::links::{LinkLook, NO_DIM_BIT};
use sociogram_core::Camera;
use sociogram_gpu::{LinkInstance, NodeInstance, DIM_LINK_ALPHA, DIM_NODE_ALPHA};

/// The shaders soften the edge of a circle inwards over 1.5 pixels, a canvas
/// around the line. A circle gives as much light on both if its squared radius
/// is the mean over the soft edge: the square of its middle, this much further
/// in, and its variance, `1.5 * 1.5 / 20` for a smoothstep.
const SOFT_EDGE_PX: f32 = 0.75;
const SOFT_EDGE_VARIANCE: f32 = 0.1125;
/// Links that are fading out share this many shades.
const FADE_STEPS: usize = 8;
/// The same for nodes that are drawn fainter because they are very small.
const SMALL_NODE_STEPS: f32 = 64.0;

/// A picture for a 2D canvas: links first, then nodes on top, both in order,
/// except that links which are fading out come before the others.
/// A run is a number of items in a row that look the same.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Picture {
    /// Red, green, blue and alpha, 0 to 1.
    pub background: [f32; 4],
    /// `x0, y0, x1, y1` per link, in drawing-buffer pixels with y down.
    pub links: Vec<f32>,
    /// `count, width, r, g, b, a` per run of links.
    pub link_runs: Vec<f32>,
    /// `x, y, radius` per node.
    pub nodes: Vec<f32>,
    /// `count, r, g, b, a` per run of nodes.
    pub node_runs: Vec<f32>,
}

/// Remembers what the scene sent, like the renderer on the GPU does.
pub(super) struct CanvasPainter {
    camera: Camera,
    nodes: Vec<NodeInstance>,
    links: Vec<LinkInstance>,
    /// Hovered and focused links, drawn once more on top of the others.
    emphasis: Vec<LinkInstance>,
    look: LinkLook,
    link_fade: [f32; 2],
    pixel_scale: f32,
    /// One word per node and per link, 0 = dimmed; `None` while nothing is.
    node_flags: Option<Vec<u32>>,
    link_flags: Option<Vec<u32>>,
    dim_alpha: [f32; 2],
}

impl Default for CanvasPainter {
    fn default() -> Self {
        CanvasPainter {
            camera: Camera::new([1.0, 1.0]),
            nodes: Vec::new(),
            links: Vec::new(),
            emphasis: Vec::new(),
            look: LinkLook::default(),
            link_fade: [0.0; 2],
            pixel_scale: 1.0,
            node_flags: None,
            link_flags: None,
            dim_alpha: [DIM_NODE_ALPHA, DIM_LINK_ALPHA],
        }
    }
}

impl CanvasPainter {
    pub(super) fn set_camera(&mut self, camera: &Camera) {
        self.camera = *camera;
    }

    pub(super) fn set_nodes(&mut self, nodes: &[NodeInstance]) {
        self.nodes = nodes.to_vec();
    }

    pub(super) fn set_links(&mut self, links: &[LinkInstance]) {
        self.links = links.to_vec();
    }

    pub(super) fn set_link_emphasis(&mut self, links: &[LinkInstance]) {
        self.emphasis = links.to_vec();
    }

    pub(super) fn set_link_look(&mut self, look: LinkLook) {
        self.look = look;
    }

    /// Like `Renderer::set_link_fade`: an invalid range turns the fade off.
    pub(super) fn set_link_fade(&mut self, start_px: f32, end_px: f32) {
        let valid =
            start_px.is_finite() && end_px.is_finite() && start_px >= 0.0 && end_px > start_px;
        self.link_fade = if valid { [start_px, end_px] } else { [0.0; 2] };
    }

    pub(super) fn set_pixel_scale(&mut self, scale: f32) {
        self.pixel_scale = scale;
    }

    pub(super) fn set_dimming(&mut self, nodes: Option<&[u32]>, links: Option<&[u32]>) {
        self.node_flags = nodes.map(<[u32]>::to_vec);
        self.link_flags = links.map(<[u32]>::to_vec);
    }

    pub(super) fn set_dim_alpha(&mut self, nodes: f32, links: f32) {
        self.dim_alpha = [nodes, links];
    }

    pub(super) fn reset_selection_state(&mut self) {
        self.node_flags = None;
        self.link_flags = None;
    }

    pub(super) fn picture(&self, positions: &[[f32; 2]], background: wgpu::Color) -> Picture {
        let mut picture = Picture {
            background: [background.r, background.g, background.b, background.a].map(|v| v as f32),
            ..Default::default()
        };
        let screen: Vec<[f32; 2]> = positions
            .iter()
            .map(|&p| self.camera.world_to_screen(p))
            .collect();
        let dimmed = |i: usize| self.link_flags.as_ref().is_some_and(|f| f[i] == 0);
        // Links of one shade together, the faintest first. In their own order
        // almost every link would look different from the one before, and
        // leaving out links would make drawing slower instead of faster.
        let mut shades: [Vec<u32>; FADE_STEPS + 1] = Default::default();
        for (i, link) in self.links.iter().enumerate() {
            shades[self.shade(&screen, link)].push(i as u32);
        }
        for (shade, links) in shades.iter().enumerate().skip(1) {
            for &i in links {
                let i = i as usize;
                self.add_link(&mut picture, &screen, &self.links[i], shade, dimmed(i));
            }
        }
        for link in &self.emphasis {
            debug_assert!(link.style & NO_DIM_BIT != 0);
            let shade = self.shade(&screen, link);
            self.add_link(&mut picture, &screen, link, shade, false);
        }
        for (i, node) in self.nodes.iter().enumerate() {
            let dimmed = self.node_flags.as_ref().is_some_and(|f| f[i] == 0);
            self.add_node(&mut picture, screen[i], node, dimmed);
        }
        picture
    }

    /// `FADE_STEPS` for a link shorter than the fade range on screen, 0 for one
    /// that is not drawn.
    fn shade(&self, screen: &[[f32; 2]], link: &LinkInstance) -> usize {
        let [start, end] = self.link_fade;
        if end <= 0.0 {
            return FADE_STEPS;
        }
        let (a, b) = (screen[link.src as usize], screen[link.dst as usize]);
        let length_px = (b[0] - a[0]).hypot(b[1] - a[1]);
        let t = ((length_px - start) / (end - start)).clamp(0.0, 1.0);
        let shown = 1.0 - t * t * (3.0 - 2.0 * t);
        (shown * FADE_STEPS as f32).round() as usize
    }

    fn add_link(
        &self,
        picture: &mut Picture,
        screen: &[[f32; 2]],
        link: &LinkInstance,
        shade: usize,
        dim: bool,
    ) {
        let (a, b) = (screen[link.src as usize], screen[link.dst as usize]);
        let ps = self.pixel_scale;
        let mut width = link.width * self.look.width_scale;
        if self.look.scale_with_zoom {
            width *= (self.camera.zoom / ps).sqrt();
        }
        let width = width.max(1.0) * ps;
        if self.outside(a, b, width) {
            return;
        }
        let shown = shade as f32 / FADE_STEPS as f32;
        let dim = if dim { self.dim_alpha[1] } else { 1.0 };
        let [r, g, b_, alpha] = link.color;
        let alpha = alpha * self.look.opacity * shown * dim;
        if alpha <= 0.0 {
            return;
        }
        picture.links.extend([a[0], a[1], b[0], b[1]]);
        add_to_run(&mut picture.link_runs, [width, r, g, b_, alpha]);
    }

    fn add_node(&self, picture: &mut Picture, at: [f32; 2], node: &NodeInstance, dim: bool) {
        let ps = self.pixel_scale;
        let radius = (node.size * (self.camera.zoom / ps).sqrt()).max(1.0) * ps;
        if self.outside(at, at, 2.0 * radius) {
            return;
        }
        let dim = if dim { self.dim_alpha[0] } else { 1.0 };
        let [r, g, b, alpha] = node.color;
        let mut alpha = alpha * dim;
        if alpha <= 0.0 {
            return;
        }
        // Browsers draw circles of less than a pixel's radius several times
        // slower: such a node is drawn that large, and fainter instead.
        let light = (radius - SOFT_EDGE_PX).powi(2) + SOFT_EDGE_VARIANCE;
        if light < 1.0 {
            alpha *= (light * SMALL_NODE_STEPS).round() / SMALL_NODE_STEPS;
        }
        picture.nodes.extend([at[0], at[1], light.max(1.0).sqrt()]);
        add_to_run(&mut picture.node_runs, [r, g, b, alpha]);
    }

    /// Whether a line of this width from `a` to `b` misses the picture.
    fn outside(&self, a: [f32; 2], b: [f32; 2], width: f32) -> bool {
        (0..2).any(|k| {
            let (lo, hi) = (a[k].min(b[k]), a[k].max(b[k]));
            hi < -width || lo > self.camera.viewport[k] + width
        })
    }
}

/// One more item with this look: in the last run if that has the same.
fn add_to_run<const N: usize>(runs: &mut Vec<f32>, look: [f32; N]) {
    if let Some(last) = runs.len().checked_sub(N + 1) {
        if runs[last + 1..] == look {
            runs[last] += 1.0;
            return;
        }
    }
    runs.push(1.0);
    runs.extend(look);
}
