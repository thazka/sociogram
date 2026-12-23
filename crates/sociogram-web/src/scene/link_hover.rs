//! The hovered and the focused link: drawn once more on top of the others,
//! wider and (for the hovered one) in its own colour. The hovering itself, with
//! its delay, is in the host; this only draws what it is told.

use super::interaction::invalid;
use super::{Scene, SceneError};
use sociogram_core::style::Color;

/// Widths added to a hovered and to a focused link, in pixels.
const DEFAULT_ADD: f32 = 5.0;
const MAX_ADD: f32 = 100.0;

pub(super) struct EmphasisState {
    hovered: Option<usize>,
    focused: Option<usize>,
    hover_color: Option<Color>,
    hover_add: f32,
    focus_add: f32,
}

impl Default for EmphasisState {
    fn default() -> Self {
        EmphasisState {
            hovered: None,
            focused: None,
            hover_color: None,
            hover_add: DEFAULT_ADD,
            focus_add: DEFAULT_ADD,
        }
    }
}

impl Scene {
    /// Colour of a hovered link (all four numbers `NaN` for its own colour) and
    /// the pixels added to the width of a hovered and of a focused link.
    pub fn set_link_emphasis(
        &mut self,
        device: &wgpu::Device,
        hover_color: Color,
        hover_add: f32,
        focus_add: f32,
    ) -> Result<(), SceneError> {
        let none = hover_color.iter().all(|c| c.is_nan());
        if !none && !hover_color.iter().all(|c| c.is_finite()) {
            return Err(invalid(
                "the hover colour must be four finite numbers, or none",
            ));
        }
        for add in [hover_add, focus_add] {
            if !(0.0..=MAX_ADD).contains(&add) {
                return Err(invalid(format!(
                    "extra width must be from 0 to {MAX_ADD} pixels"
                )));
            }
        }
        let state = &mut self.emphasis;
        state.hover_color = (!none).then_some(hover_color);
        state.hover_add = hover_add;
        state.focus_add = focus_add;
        self.rebuild_emphasis(device);
        Ok(())
    }

    fn checked_link(&self, index: Option<usize>) -> Result<(), SceneError> {
        match index {
            Some(i) if i >= self.edge_count() => Err(invalid(format!(
                "link {i} is out of range ({} links)",
                self.edge_count()
            ))),
            _ => Ok(()),
        }
    }

    pub fn set_hovered_link(
        &mut self,
        device: &wgpu::Device,
        index: Option<usize>,
    ) -> Result<(), SceneError> {
        self.checked_link(index)?;
        if self.emphasis.hovered != index {
            self.emphasis.hovered = index;
            self.rebuild_emphasis(device);
        }
        Ok(())
    }

    pub fn set_focused_link(
        &mut self,
        device: &wgpu::Device,
        index: Option<usize>,
    ) -> Result<(), SceneError> {
        self.checked_link(index)?;
        if self.emphasis.focused != index {
            self.emphasis.focused = index;
            self.rebuild_emphasis(device);
        }
        Ok(())
    }

    pub fn hovered_link(&self) -> Option<usize> {
        self.emphasis.hovered
    }

    pub fn focused_link(&self) -> Option<usize> {
        self.emphasis.focused
    }

    /// The nodes linked to `node`, each once, in node order; not the node itself.
    pub fn neighbors(&self, node: usize) -> Option<Vec<u32>> {
        let graph = self.graph.as_ref().filter(|g| node < g.node_count())?;
        let mut found = graph.neighbors_of(node).to_vec();
        found.sort_unstable();
        found.dedup();
        Some(found)
    }

    /// The nodes a link joins.
    pub fn link_ends(&self, index: usize) -> Option<[u32; 2]> {
        self.graph.as_ref()?.edges().get(index).copied()
    }

    /// The graph changed: the focus follows its link, the hover is looked for
    /// again. The caller rebuilds what is drawn.
    pub(super) fn remap_link_emphasis(&mut self, edge_map: &[u32]) {
        let state = &mut self.emphasis;
        state.hovered = None;
        state.focused = state
            .focused
            .and_then(|i| edge_map.get(i))
            .filter(|&&i| i != sociogram_core::update::REMOVED)
            .map(|&i| i as usize);
    }

    /// New data: nothing is hovered or focused any more.
    pub(super) fn reset_link_emphasis(&mut self, device: &wgpu::Device) {
        self.emphasis.hovered = None;
        self.emphasis.focused = None;
        self.rebuild_emphasis(device);
    }

    /// Send the two links to draw on top to the GPU (the focused one first, so
    /// the hovered one lies above it).
    pub(super) fn rebuild_emphasis(&mut self, device: &wgpu::Device) {
        let state = &self.emphasis;
        let mut links = Vec::with_capacity(2);
        if let Some(graph) = &self.graph {
            let mut add = |index: Option<usize>, extra: f32, color: Option<Color>| {
                let link = index.and_then(|i| self.style.emphasised(graph, i, extra, color));
                links.extend(link);
            };
            add(state.focused, state.focus_add, None);
            add(state.hovered, state.hover_add, state.hover_color);
        }
        self.renderer.set_link_emphasis(device, &links);
    }
}
