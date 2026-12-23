//! Colours and sizes chosen at run time (`setNodeColors` and friends). The
//! numeric work is in `sociogram_core::style`; this keeps the current style
//! of the graph, validates what the host sent and rewrites the instance
//! buffers. Positions, layout and selection are not touched.

use super::interaction::invalid;
use super::{Scene, SceneError};
use sociogram_core::links::{ARROW_BIT, NO_DIM_BIT};
use sociogram_core::style::{
    self, Color, LinkColorMode, LinkWidthMode, NodeColorMode, SizeMode, StyleError,
    DEFAULT_SIZE_RANGE, DEFAULT_WIDTH_RANGE, FALLBACK_NODE_COLOR, FALLBACK_NODE_SIZE,
    UNKNOWN_COLOR,
};
use sociogram_core::update::carry;
use sociogram_core::Graph;
use sociogram_gpu::{link_instances, node_instances, LinkInstance};

/// What every node and link looks like now. Each part can be replaced and
/// restored on its own.
#[derive(Default)]
pub(super) struct StyleState {
    node_sizes: Vec<f32>,
    node_colors: Vec<Color>,
    link_colors: Vec<Color>,
    link_widths: Vec<f32>,
    link_patterns: Vec<u8>,
    link_arrows: Vec<u8>,
    /// The largest of `link_widths`, kept so a search does not need to look.
    max_link_width: f32,
}

impl StyleState {
    /// The look the data and the scene options ask for.
    pub(super) fn from_graph(graph: &Graph, link_color: Color, link_width: f32) -> Self {
        StyleState {
            node_sizes: graph.sizes().to_vec(),
            node_colors: graph.colors().to_vec(),
            link_colors: vec![link_color; graph.edge_count()],
            link_widths: vec![link_width; graph.edge_count()],
            link_patterns: vec![0; graph.edge_count()],
            link_arrows: vec![0; graph.edge_count()],
            max_link_width: if graph.edge_count() > 0 {
                link_width
            } else {
                0.0
            },
        }
    }

    /// The graph changed: every kept item keeps its look. Added nodes look as
    /// their data says, added links as links do by default.
    pub(super) fn remap(
        &mut self,
        node_map: &[u32],
        edge_map: &[u32],
        graph: &Graph,
        link_color: Color,
        link_width: f32,
    ) {
        let (n, m) = (graph.node_count(), graph.edge_count());
        self.node_sizes = carry(&self.node_sizes, node_map, n, |i| graph.sizes()[i]);
        self.node_colors = carry(&self.node_colors, node_map, n, |i| graph.colors()[i]);
        self.link_colors = carry(&self.link_colors, edge_map, m, |_| link_color);
        self.link_widths = carry(&self.link_widths, edge_map, m, |_| link_width);
        self.link_patterns = carry(&self.link_patterns, edge_map, m, |_| 0);
        self.link_arrows = carry(&self.link_arrows, edge_map, m, |_| 0);
        self.widths_changed();
    }

    pub(super) fn size_of(&self, node: usize) -> f32 {
        self.node_sizes.get(node).copied().unwrap_or(0.0)
    }

    pub(super) fn node_sizes(&self) -> &[f32] {
        &self.node_sizes
    }

    pub(super) fn link_widths(&self) -> &[f32] {
        &self.link_widths
    }

    pub(super) fn max_link_width(&self) -> f32 {
        self.max_link_width
    }

    fn widths_changed(&mut self) {
        self.max_link_width = self.link_widths.iter().copied().fold(0.0, f32::max);
    }

    /// One link as it is drawn now, to draw again on top: wider by
    /// `extra_width`, in `color` when given, and never dimmed. `None` for a
    /// self-loop, which is not drawn.
    pub(super) fn emphasised(
        &self,
        graph: &Graph,
        edge: usize,
        extra_width: f32,
        color: Option<Color>,
    ) -> Option<LinkInstance> {
        let [src, dst] = *graph.edges().get(edge)?;
        (src != dst).then(|| LinkInstance {
            src,
            dst,
            color: color.unwrap_or(self.link_colors[edge]),
            width: self.link_widths[edge] + extra_width,
            style: u32::from(self.link_patterns[edge])
                | if self.link_arrows[edge] != 0 {
                    ARROW_BIT
                } else {
                    0
                }
                | NO_DIM_BIT,
        })
    }

    pub(super) fn largest_node(&self) -> f32 {
        self.node_sizes.iter().copied().fold(0.0, f32::max)
    }

    /// `patterns` has one entry per link, or none for all solid.
    pub(super) fn set_patterns(&mut self, patterns: &[u8]) {
        set_or_clear(&mut self.link_patterns, patterns);
    }

    /// `arrows` has one entry per link, or none for no arrows.
    pub(super) fn set_arrows(&mut self, arrows: &[u8]) {
        set_or_clear(&mut self.link_arrows, arrows);
    }

    /// The style word of every link, as the shader reads it.
    fn link_styles(&self) -> Vec<u32> {
        self.link_patterns
            .iter()
            .zip(&self.link_arrows)
            .map(|(&p, &a)| u32::from(p) | if a != 0 { ARROW_BIT } else { 0 })
            .collect()
    }
}

fn set_or_clear(target: &mut [u8], values: &[u8]) {
    if values.is_empty() {
        target.fill(0);
    } else {
        target.copy_from_slice(values);
    }
}

impl From<StyleError> for SceneError {
    fn from(e: StyleError) -> Self {
        invalid(e.to_string())
    }
}

/// Four numbers per colour; an empty list is allowed (no colours).
pub(super) fn colors_from(flat: &[f32], what: &str) -> Result<Vec<Color>, SceneError> {
    if !flat.len().is_multiple_of(4) {
        return Err(invalid(format!(
            "{what} must be RGBA, four numbers per colour"
        )));
    }
    Ok(flat.as_chunks::<4>().0.to_vec())
}

/// A single optional colour: empty means "not given".
fn one_color(flat: &[f32], what: &str, fallback: Color) -> Result<Color, SceneError> {
    match flat.len() {
        0 => Ok(fallback),
        4 => Ok([flat[0], flat[1], flat[2], flat[3]]),
        _ => Err(invalid(format!("{what} must be one RGBA colour"))),
    }
}

pub(super) fn range_or(min: f32, max: f32, fallback: [f32; 2]) -> [f32; 2] {
    if min.is_nan() && max.is_nan() {
        fallback
    } else {
        [min, max]
    }
}

impl Scene {
    pub fn edge_count(&self) -> usize {
        self.graph.as_ref().map_or(0, |g| g.edge_count())
    }

    pub(super) fn upload_nodes(&mut self, device: &wgpu::Device) {
        let nodes = node_instances(&self.style.node_sizes, &self.style.node_colors);
        self.renderer.set_nodes(device, &nodes);
        self.update_pick_extent();
    }

    pub(super) fn upload_links(&mut self, device: &wgpu::Device) {
        if let Some(graph) = &self.graph {
            let links = link_instances(
                graph,
                &self.style.link_colors,
                &self.style.link_widths,
                &self.style.link_styles(),
            );
            self.renderer.set_links(device, &links);
        }
        self.rebuild_emphasis(device);
    }

    /// Sizes of the nodes by a strategy; see `sociogram_core::style::node_sizes`.
    /// `default` is `None` for the engine's own default.
    pub fn style_node_sizes(
        &mut self,
        device: &wgpu::Device,
        mode: u8,
        values: &[f32],
        range: [f32; 2],
        default: Option<f32>,
    ) -> Result<(), SceneError> {
        self.style_node_sizes_within(device, mode, values, range, default, None)
    }

    /// [`Scene::style_node_sizes`] with chosen outlier bounds (quantiles, 0..=1).
    pub fn style_node_sizes_within(
        &mut self,
        device: &wgpu::Device,
        mode: u8,
        values: &[f32],
        range: [f32; 2],
        default: Option<f32>,
        quantiles: Option<[f32; 2]>,
    ) -> Result<(), SceneError> {
        let mode = SizeMode::from_code(mode).ok_or_else(|| invalid("unknown size strategy"))?;
        let Some(graph) = &self.graph else {
            return Ok(());
        };
        let range = range_or(range[0], range[1], DEFAULT_SIZE_RANGE);
        let sizes = style::node_sizes_within(
            graph,
            mode,
            values,
            range,
            default.unwrap_or(FALLBACK_NODE_SIZE),
            quantiles,
        )?;
        self.style.node_sizes = sizes;
        self.upload_nodes(device);
        self.sync_collision(device)?;
        Ok(())
    }

    /// Colours of the nodes by a strategy; see `sociogram_core::style::node_colors`.
    /// `unknown` and `default` hold one RGBA colour or nothing.
    #[allow(clippy::too_many_arguments)]
    pub fn style_node_colors(
        &mut self,
        device: &wgpu::Device,
        mode: u8,
        values: &[f32],
        direct: &[f32],
        palette: &[f32],
        unknown: &[f32],
        default: &[f32],
    ) -> Result<(), SceneError> {
        self.style_node_colors_within(
            device, mode, values, direct, palette, unknown, default, None,
        )
    }

    /// [`Scene::style_node_colors`] with chosen outlier bounds (quantiles, 0..=1).
    #[allow(clippy::too_many_arguments)]
    pub fn style_node_colors_within(
        &mut self,
        device: &wgpu::Device,
        mode: u8,
        values: &[f32],
        direct: &[f32],
        palette: &[f32],
        unknown: &[f32],
        default: &[f32],
        quantiles: Option<[f32; 2]>,
    ) -> Result<(), SceneError> {
        let mode =
            NodeColorMode::from_code(mode).ok_or_else(|| invalid("unknown colour strategy"))?;
        let Some(graph) = &self.graph else {
            return Ok(());
        };
        let colors = style::node_colors_within(
            graph,
            mode,
            values,
            &colors_from(direct, "direct colours")?,
            &colors_from(palette, "palette")?,
            one_color(unknown, "unknown colour", UNKNOWN_COLOR)?,
            one_color(default, "default colour", FALLBACK_NODE_COLOR)?,
            quantiles,
        )?;
        self.style.node_colors = colors;
        self.upload_nodes(device);
        Ok(())
    }

    /// Colours of the links (one per edge) by a strategy.
    #[allow(clippy::too_many_arguments)]
    pub fn style_link_colors(
        &mut self,
        device: &wgpu::Device,
        mode: u8,
        values: &[f32],
        direct: &[f32],
        palette: &[f32],
        unknown: &[f32],
        default: &[f32],
    ) -> Result<(), SceneError> {
        let mode =
            LinkColorMode::from_code(mode).ok_or_else(|| invalid("unknown colour strategy"))?;
        let Some(graph) = &self.graph else {
            return Ok(());
        };
        let colors = style::link_colors(
            graph,
            mode,
            values,
            &colors_from(direct, "direct colours")?,
            &colors_from(palette, "palette")?,
            one_color(unknown, "unknown colour", UNKNOWN_COLOR)?,
            one_color(default, "default colour", self.options.link_color)?,
        )?;
        self.style.link_colors = colors;
        self.upload_links(device);
        Ok(())
    }

    /// Widths of the links (one per edge) by a strategy.
    pub fn style_link_widths(
        &mut self,
        device: &wgpu::Device,
        mode: u8,
        values: &[f32],
        range: [f32; 2],
        default: Option<f32>,
    ) -> Result<(), SceneError> {
        let mode =
            LinkWidthMode::from_code(mode).ok_or_else(|| invalid("unknown width strategy"))?;
        let Some(graph) = &self.graph else {
            return Ok(());
        };
        let range = range_or(range[0], range[1], DEFAULT_WIDTH_RANGE);
        let widths = style::link_widths(
            graph,
            mode,
            values,
            range,
            default.unwrap_or(self.options.link_width),
        )?;
        self.style.link_widths = widths;
        self.style.widths_changed();
        self.upload_links(device);
        Ok(())
    }

    /// Back to the sizes the data gave.
    pub fn reset_node_sizes(&mut self, device: &wgpu::Device) {
        if let Some(graph) = &self.graph {
            self.style.node_sizes = graph.sizes().to_vec();
            self.upload_nodes(device);
        }
        // Cannot fail: the sizes are the ones the graph was checked with.
        let _ = self.sync_collision(device);
    }

    /// Back to the colours the data gave.
    pub fn reset_node_colors(&mut self, device: &wgpu::Device) {
        if let Some(graph) = &self.graph {
            self.style.node_colors = graph.colors().to_vec();
            self.upload_nodes(device);
        }
    }

    /// Back to the link colour of the scene options.
    pub fn reset_link_colors(&mut self, device: &wgpu::Device) {
        let color = self.options.link_color;
        self.style.link_colors.fill(color);
        self.upload_links(device);
    }

    /// Back to the link width of the scene options.
    pub fn reset_link_widths(&mut self, device: &wgpu::Device) {
        let width = self.options.link_width;
        self.style.link_widths.fill(width);
        self.style.widths_changed();
        self.upload_links(device);
    }
}
