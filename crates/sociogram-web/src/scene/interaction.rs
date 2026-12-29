//! Dragging, pinning, selection and link picking for a [`Scene`].
//! Pointer positions are canvas (drawing-buffer) pixels, as for `Scene::pick`.

use super::{Scene, SceneError, PICK_RADIUS_PX};
use sociogram_core::update::{carry, ChangePlan, REMOVED};
use sociogram_core::{nodes_in_polygon, nodes_in_rect, SelectOp, Selection};
use sociogram_gpu::{DIM_LINK_ALPHA, DIM_NODE_ALPHA};

/// Longest index list accepted by `select_nodes` and `set_pinned` (4 times the
/// largest graph the GPU layout supports).
pub const MAX_INDEX_LIST: usize = 2_000_000;
/// Most vertices accepted for a lasso polygon. Selection cost grows with
/// nodes times vertices.
pub const MAX_POLYGON_VERTICES: usize = 5_000;

pub(super) fn invalid(message: impl Into<String>) -> SceneError {
    SceneError::Gpu(sociogram_gpu::GpuError::InvalidInput(message.into()))
}

fn finite2(a: [f32; 2]) -> bool {
    a[0].is_finite() && a[1].is_finite()
}

fn too_many(len: usize) -> SceneError {
    invalid(format!(
        "too many indices ({len}, at most {MAX_INDEX_LIST})"
    ))
}

/// What a click found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectHit {
    None,
    Node(usize),
    Link(usize),
    /// A link, while clicks on links select nothing.
    Ignored,
}

/// What a click on a link selects.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum LinkClickSelection {
    /// The link and the two nodes it joins.
    #[default]
    WithEnds,
    /// The link alone.
    Only,
    /// Nothing: the selection stays as it is.
    Off,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SelectionSummary {
    pub nodes: usize,
    pub links: usize,
}

pub(super) struct InteractionState {
    pub(super) selection: Selection,
    /// For each edge, its link instance (`u32::MAX` = not drawn).
    pub(super) edge_instance: Vec<u32>,
    pub(super) pinned: Vec<u32>,
    dragging: Option<usize>,
    /// World-space vector from the pointer to the node when the drag began.
    grab_offset: [f32; 2],
    pub(super) drag_heat: f32,
    pub(super) dim: bool,
    link_click: LinkClickSelection,
    /// One flag per edge while links are highlighted.
    highlight: Option<Vec<bool>>,
    /// One flag per edge while a filter is about links. Apart from the
    /// highlight, which belongs to the host.
    link_filter: Option<Vec<bool>>,
}

impl Default for InteractionState {
    fn default() -> Self {
        InteractionState {
            selection: Selection::new(0, 0),
            edge_instance: Vec::new(),
            pinned: Vec::new(),
            dragging: None,
            grab_offset: [0.0; 2],
            drag_heat: 0.3,
            dim: true,
            link_click: LinkClickSelection::default(),
            highlight: None,
            link_filter: None,
        }
    }
}

impl Scene {
    /// New data: forget the drag, the pins and the selection, keep the settings.
    pub(super) fn reset_interaction(&mut self, nodes: usize, edges: usize) {
        let heat = self.interaction.drag_heat;
        let dim = self.interaction.dim;
        let link_click = self.interaction.link_click;
        self.interaction = InteractionState {
            selection: Selection::new(nodes, edges),
            drag_heat: heat,
            dim,
            link_click,
            ..Default::default()
        };
        // The renderer's flag buffers belong to the old graph.
        self.painter.reset_selection_state();
    }

    // ---- dragging

    pub fn dragging(&self) -> Option<usize> {
        self.interaction.dragging
    }

    /// Heat (0..=1) applied while a node is dragged; 0 does not warm the layout.
    pub fn set_drag_heat(&mut self, heat: f32) -> Result<(), SceneError> {
        if !(0.0..=1.0).contains(&heat) {
            return Err(SceneError::Gpu(sociogram_gpu::GpuError::InvalidInput(
                format!("drag heat {heat} is not in 0..=1"),
            )));
        }
        self.interaction.drag_heat = heat;
        Ok(())
    }

    /// Start dragging the node under the pointer. `None` when there is none.
    pub fn begin_drag(&mut self, x: f32, y: f32) -> Option<usize> {
        if !(x.is_finite() && y.is_finite()) {
            return None;
        }
        if self.space.is_some() {
            self.take_camera3();
        }
        let hit = self.pick(x, y)?;
        if self.space.is_some() {
            return self.begin_drag3(hit, [x, y]);
        }
        let node = *self.snapshot.get(hit)?;
        let pointer = self.camera.screen_to_world([x, y]);
        self.restart_for_drag(self.interaction.drag_heat);
        let heat = self.hold_heat();
        let place = [node[0], node[1], 0.0];
        self.layout.as_mut()?.hold(hit as u32, place, heat).ok()?;
        self.interaction.grab_offset = [node[0] - pointer[0], node[1] - pointer[1]];
        self.interaction.dragging = Some(hit);
        self.auto_fit = false;
        self.cancel_camera_move();
        Some(hit)
    }

    pub fn drag_to(&mut self, x: f32, y: f32) {
        if !(x.is_finite() && y.is_finite()) {
            return;
        }
        let Some(index) = self.interaction.dragging else {
            return;
        };
        let o = self.interaction.grab_offset;
        let place = if self.space.is_some() {
            let Some(place) = self.drag3([x + o[0], y + o[1]]) else {
                return;
            };
            place
        } else {
            let p = self.camera.screen_to_world([x, y]);
            [p[0] + o[0], p[1] + o[1], 0.0]
        };
        let heat = self.hold_heat();
        if let Some(layout) = &mut self.layout {
            let _ = layout.hold(index as u32, place, heat);
        }
    }

    /// In space the offset between pointer and node is one on screen.
    fn begin_drag3(&mut self, node: usize, pointer: [f32; 2]) -> Option<usize> {
        let at = self.node_screen_position(node)?;
        let place = self.grab3(node)?;
        self.restart_for_drag(self.interaction.drag_heat);
        let heat = self.hold_heat();
        self.layout.as_mut()?.hold(node as u32, place, heat).ok()?;
        self.interaction.grab_offset = [at[0] - pointer[0], at[1] - pointer[1]];
        self.interaction.dragging = Some(node);
        Some(node)
    }

    pub fn end_drag(&mut self) {
        self.interaction.dragging = None;
        if let Some(layout) = &mut self.layout {
            layout.release();
        }
    }

    // ---- pinning

    pub fn pinned(&self) -> &[u32] {
        &self.interaction.pinned
    }

    pub fn set_pinned(&mut self, indices: &[u32]) -> Result<(), SceneError> {
        if indices.len() > MAX_INDEX_LIST {
            return Err(too_many(indices.len()));
        }
        if let Some(layout) = &mut self.layout {
            layout.set_pinned(indices)?;
        } else if !indices.is_empty() {
            return Err(SceneError::Gpu(sociogram_gpu::GpuError::InvalidInput(
                "there are no nodes to pin".into(),
            )));
        }
        let mut sorted = indices.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        self.interaction.pinned = sorted;
        Ok(())
    }

    // ---- selection

    pub fn selection(&self) -> &Selection {
        &self.interaction.selection
    }

    fn summary(&self) -> SelectionSummary {
        SelectionSummary {
            nodes: self.interaction.selection.node_count_selected(),
            links: self.interaction.selection.link_count_selected(),
        }
    }

    /// The graph changed: pins, selection and highlight follow their items. The
    /// link filter goes: whoever set it works it out again.
    pub(super) fn remap_interaction(
        &mut self,
        plan: &ChangePlan,
        edges: usize,
        edge_instance: Vec<u32>,
    ) -> Vec<u32> {
        let state = &mut self.interaction;
        let nodes = plan.node_count;
        state
            .selection
            .remap(&plan.node_map, &plan.edge_map, nodes, edges);
        if let Some(h) = &mut state.highlight {
            *h = carry(h, &plan.edge_map, edges, |_| false);
        }
        state.link_filter = None;
        state.pinned = state
            .pinned
            .iter()
            .map(|&i| plan.node_map[i as usize])
            .filter(|&i| i != REMOVED)
            .collect();
        state.edge_instance = edge_instance;
        state.pinned.clone()
    }

    /// Choose whether unselected items are dimmed (default) or drawn normally.
    pub fn set_dim_unselected(&mut self, on: bool) {
        self.interaction.dim = on;
        let nodes = if on { DIM_NODE_ALPHA } else { 1.0 };
        // Links keep their alpha: a highlight greys them whatever this says.
        self.painter.set_dim_alpha(nodes, DIM_LINK_ALPHA);
        self.push_dimming();
    }

    /// Upload what is dimmed: nodes outside the selection, and links outside
    /// the selection, the highlight or the link filter.
    pub(super) fn push_dimming(&mut self) {
        let state = &self.interaction;
        let sel = &state.selection;
        let nodes: Option<Vec<u32>> = sel
            .is_active()
            .then(|| sel.node_flags().iter().map(|&f| f as u32).collect());
        let by_selection = sel.is_active() && state.dim;
        let highlight = state.highlight.as_deref();
        // Like the selection, a filter only greys while greying is on.
        let filter = state.link_filter.as_deref().filter(|_| state.dim);
        let links = (by_selection || highlight.is_some() || filter.is_some()).then(|| {
            let mut links = vec![0u32; self.link_count];
            for (edge, &instance) in state.edge_instance.iter().enumerate() {
                let bright = (!by_selection || sel.link_flags()[edge])
                    && highlight.is_none_or(|h| h[edge])
                    && filter.is_none_or(|f| f[edge]);
                if instance != u32::MAX && bright {
                    links[instance as usize] = 1;
                }
            }
            links
        });
        self.painter.set_dimming(nodes.as_deref(), links.as_deref());
    }

    /// Grey out every link not listed (an empty list greys all of them); `None`
    /// draws them all normally again. Independent of the selection.
    pub fn set_link_highlight(&mut self, links: Option<&[u32]>) -> Result<(), SceneError> {
        self.interaction.highlight = links.map(|l| self.link_flags(l)).transpose()?;
        self.push_dimming();
        Ok(())
    }

    /// Grey out every link the filters do not leave; `None` when no filter is
    /// about links. The highlight stays as it is.
    pub fn set_link_filter(&mut self, links: Option<&[u32]>) -> Result<(), SceneError> {
        if links.is_none() && self.interaction.link_filter.is_none() {
            return Ok(());
        }
        self.interaction.link_filter = links.map(|l| self.link_flags(l)).transpose()?;
        self.push_dimming();
        Ok(())
    }

    fn link_flags(&self, links: &[u32]) -> Result<Vec<bool>, SceneError> {
        if links.len() > MAX_INDEX_LIST {
            return Err(too_many(links.len()));
        }
        let count = self.edge_count();
        let mut flags = vec![false; count];
        for &link in links {
            *flags
                .get_mut(link as usize)
                .ok_or_else(|| invalid(format!("link {link} is out of range ({count} links)")))? =
                true;
        }
        Ok(flags)
    }

    pub fn set_link_click_selection(&mut self, mode: LinkClickSelection) {
        self.interaction.link_click = mode;
    }

    pub fn select_nodes(
        &mut self,
        indices: &[u32],
        op: SelectOp,
    ) -> Result<SelectionSummary, SceneError> {
        if indices.len() > MAX_INDEX_LIST {
            return Err(too_many(indices.len()));
        }
        let Some(graph) = &self.graph else {
            if indices.is_empty() {
                return Ok(SelectionSummary { nodes: 0, links: 0 });
            }
            return Err(SceneError::Selection(
                sociogram_core::SelectionError::NodeOutOfRange {
                    index: indices[0],
                    len: 0,
                },
            ));
        };
        self.interaction.selection.apply_nodes(graph, indices, op)?;
        self.push_dimming();
        Ok(self.summary())
    }

    pub fn select_in_rect(
        &mut self,
        a: [f32; 2],
        b: [f32; 2],
        op: SelectOp,
    ) -> Result<SelectionSummary, SceneError> {
        if !(finite2(a) && finite2(b)) {
            return Err(invalid("rectangle corners must be finite numbers"));
        }
        self.project();
        let (wa, wb) = (
            self.camera.screen_to_world(a),
            self.camera.screen_to_world(b),
        );
        let found = nodes_in_rect(&self.snapshot, wa, wb);
        self.select_nodes(&found, op)
    }

    pub fn select_in_polygon(
        &mut self,
        screen_polygon: &[[f32; 2]],
        op: SelectOp,
    ) -> Result<SelectionSummary, SceneError> {
        if screen_polygon.len() > MAX_POLYGON_VERTICES {
            return Err(invalid(format!(
                "polygon has {} vertices, at most {MAX_POLYGON_VERTICES}",
                screen_polygon.len()
            )));
        }
        if !screen_polygon.iter().copied().all(finite2) {
            return Err(invalid("polygon vertices must be finite numbers"));
        }
        self.project();
        let world: Vec<[f32; 2]> = screen_polygon
            .iter()
            .map(|&p| self.camera.screen_to_world(p))
            .collect();
        let found = nodes_in_polygon(&self.snapshot, &world);
        self.select_nodes(&found, op)
    }

    /// Link under the pointer (edge index), by distance to its segment.
    pub fn pick_link(&mut self, x: f32, y: f32) -> Option<usize> {
        if !(x.is_finite() && y.is_finite()) {
            return None;
        }
        self.project();
        let world = self.camera.screen_to_world([x, y]);
        let radius = PICK_RADIUS_PX / self.camera.zoom;
        self.link_near(world, radius)
    }

    /// Select what is under the pointer: a node (with its neighbours when
    /// `neighbours`), else a link with its endpoints. Nothing under the
    /// pointer leaves the selection unchanged and returns [`SelectHit::None`].
    pub fn select_at(
        &mut self,
        x: f32,
        y: f32,
        neighbours: bool,
        op: SelectOp,
    ) -> Result<SelectHit, SceneError> {
        if !(x.is_finite() && y.is_finite()) {
            return Err(invalid("pointer position must be finite"));
        }
        if let Some(node) = self.pick(x, y) {
            let mut nodes = vec![node as u32];
            if neighbours {
                if let Some(g) = &self.graph {
                    nodes.extend_from_slice(g.neighbors_of(node));
                }
            }
            self.select_nodes(&nodes, op)?;
            return Ok(SelectHit::Node(node));
        }
        if let Some(edge) = self.pick_link(x, y) {
            let ends = match self.interaction.link_click {
                LinkClickSelection::WithEnds => true,
                LinkClickSelection::Only => false,
                LinkClickSelection::Off => return Ok(SelectHit::Ignored),
            };
            if let Some(graph) = &self.graph {
                self.interaction
                    .selection
                    .apply_link(graph, edge as u32, op, ends)?;
                self.push_dimming();
            }
            return Ok(SelectHit::Link(edge));
        }
        Ok(SelectHit::None)
    }

    pub fn clear_selection(&mut self) {
        self.interaction.selection.clear();
        self.push_dimming();
    }

    /// Screen position (canvas pixels) of a node from the latest snapshot;
    /// `None` also for one behind the camera of a graph in space.
    pub fn node_screen_position(&self, index: usize) -> Option<[f32; 2]> {
        if let Some(positions) = self.positions3() {
            return self.world_to_screen3(*positions.get(index)?);
        }
        let p = *self.snapshot.get(index)?;
        Some(self.camera.world_to_screen(p))
    }
}
