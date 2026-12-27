//! Drawing without a GPU. The host draws on a 2D canvas; this works out what:
//! where every node and link is on screen and in which colour, by the same
//! rules as the shaders. It is plain numbers, so the host only repeats them.

mod links;
mod nodes;
mod picture;
mod shapes;
mod stamps;

pub use nodes::NewImages;
pub use picture::{Items, Picture};

use nodes::NodeLooks;
use picture::Look;
use sociogram_core::links::{LinkLook, ARROW_BIT, NO_DIM_BIT, PATTERN_SOLID};
use sociogram_core::Camera;
use sociogram_gpu::{
    ImageLook, LinkInstance, NodeExtra, NodeInstance, DIM_LINK_ALPHA, DIM_NODE_ALPHA,
};
use stamps::Stamps;

/// Links that are fading out share this many shades.
const FADE_STEPS: usize = 8;

/// What a picture that moves leaves out of the look of links to stay quick,
/// the heaviest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub(super) enum Simpler {
    #[default]
    No,
    /// Arrows and dashes.
    Plain,
    /// Also most pieces of curves, the course of gradients, and the order in
    /// which links lie on each other: those of one colour are drawn together.
    Coarse,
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
    node_looks: NodeLooks,
    stamps: Stamps,
    simpler: Simpler,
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
            node_looks: NodeLooks::default(),
            stamps: Stamps::default(),
            simpler: Simpler::No,
        }
    }
}

impl CanvasPainter {
    pub(super) fn set_camera(&mut self, camera: &Camera) {
        self.camera = *camera;
    }

    pub(super) fn set_nodes(&mut self, nodes: &[NodeInstance]) {
        self.nodes = nodes.to_vec();
        self.stamps.clear();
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

    pub(super) fn set_node_extras(&mut self, extras: &[NodeExtra]) {
        self.node_looks.set_extras(extras);
    }

    pub(super) fn new_image_atlas(&mut self, images: usize) {
        self.node_looks.new_sheet(images);
    }

    pub(super) fn write_image(&mut self, slot: usize, rgba: &[u8]) {
        self.node_looks.add_image(slot, rgba);
    }

    pub(super) fn set_image_look(&mut self, look: ImageLook) {
        self.node_looks.set_image_look(look);
    }

    pub(super) fn take_new_images(&mut self) -> Option<NewImages> {
        self.node_looks.take_new_images()
    }

    pub(super) fn set_simpler(&mut self, simpler: Simpler) {
        self.simpler = simpler;
    }

    /// The simpler ways that make a difference to these links, in order.
    pub(super) fn simpler_ways(&self) -> Vec<Simpler> {
        let styled =
            |l: &LinkInstance| l.style & ARROW_BIT != 0 || l.style & 3 != PATTERN_SOLID.into();
        let mut ways = Vec::new();
        if self.links.iter().any(styled) {
            ways.push(Simpler::Plain);
        }
        let mixed = |l: &[LinkInstance]| l[0].color != l[1].color || l[0].width != l[1].width;
        if self.look.curved || self.look.gradient || self.links.windows(2).any(mixed) {
            ways.push(Simpler::Coarse);
        }
        ways
    }

    pub(super) fn picture(&mut self, positions: &[[f32; 2]], background: wgpu::Color) -> Picture {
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
        let mut arrows = Vec::new();
        for (shade, links) in shades.iter_mut().enumerate().skip(1) {
            if self.simpler >= Simpler::Coarse {
                links.sort_by_cached_key(|&i| self.coarse_look(i as usize, dimmed(i as usize)));
            }
            for &i in links.iter() {
                let i = i as usize;
                let link = &self.links[i];
                self.add_link(&mut picture, &mut arrows, &screen, link, shade, dimmed(i));
            }
            add_arrows(&mut picture, &mut arrows);
        }
        for link in &self.emphasis {
            debug_assert!(link.style & NO_DIM_BIT != 0);
            let shade = self.shade(&screen, link);
            self.add_link(&mut picture, &mut arrows, &screen, link, shade, false);
            add_arrows(&mut picture, &mut arrows);
        }
        let mut stamps = std::mem::take(&mut self.stamps);
        stamps.begin(&mut picture);
        for (i, &at) in screen.iter().enumerate().take(self.nodes.len()) {
            let dimmed = self.node_flags.as_ref().is_some_and(|f| f[i] == 0);
            self.add_node(&mut stamps, &mut picture, i, at, dimmed);
        }
        self.stamps = stamps;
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

    /// Whether everything within `margin` of these points misses the picture.
    fn outside(&self, points: &[[f32; 2]], margin: f32) -> bool {
        (0..2).any(|k| {
            let of = points.iter().map(|p| p[k]);
            let (lo, hi) = of.fold((f32::MAX, f32::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)));
            hi < -margin || lo > self.camera.viewport[k] + margin
        })
    }
}

fn add_arrows(picture: &mut Picture, arrows: &mut Vec<(Look, [[f32; 2]; 3])>) {
    for (look, points) in arrows.drain(..) {
        picture.items.add_points(look, &points);
    }
}
