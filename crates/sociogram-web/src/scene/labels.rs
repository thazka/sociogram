//! Which node labels to show, from the current camera, positions, weights and
//! selection. The decision lives in `sociogram_core::labels`; this adds the
//! scene state (weights) and the input checks.

use super::interaction::{invalid, MAX_INDEX_LIST};
use super::{Scene, SceneError};
use sociogram_core::{choose_labels, Graph, LabelPick, LabelRequest};

/// Most labels one request may ask for in any one group.
pub const MAX_LABELS: usize = 10_000;

/// Where the label weights came from, to know what to do when the graph changes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum WeightsFrom {
    #[default]
    Degree,
    Sizes,
    Host,
}

/// Weights when the host gives none: the node sizes if it supplied them,
/// otherwise the number of links.
pub(super) fn default_weights(graph: &Graph, sizes_given: bool) -> Vec<f32> {
    if sizes_given {
        graph.sizes().to_vec()
    } else {
        (0..graph.node_count())
            .map(|i| graph.degree(i) as f32)
            .collect()
    }
}

impl Scene {
    /// Weights that rank nodes for labelling (one per node, finite). Replaced by
    /// the defaults when new data is set.
    pub fn set_label_weights(&mut self, weights: &[f32]) -> Result<(), SceneError> {
        if weights.len() != self.label_weights.len() {
            return Err(invalid(format!(
                "label weights must have one number per node ({} expected, got {})",
                self.label_weights.len(),
                weights.len()
            )));
        }
        if weights.iter().any(|w| !w.is_finite()) {
            return Err(invalid("label weights must be finite numbers"));
        }
        self.label_weights.copy_from_slice(weights);
        self.weights_from = WeightsFrom::Host;
        Ok(())
    }

    /// The labels to draw now, in priority order. The position is the bottom of
    /// the node, in drawing-buffer pixels, so a label put there does not cover
    /// it. Uses the latest position snapshot.
    pub fn label_picks(
        &mut self,
        forced: &[u32],
        top_n: usize,
        dynamic_count: usize,
        selected_max: usize,
        show_unselected: bool,
    ) -> Result<Vec<LabelPick>, SceneError> {
        if forced.len() > MAX_INDEX_LIST {
            return Err(invalid(format!(
                "too many indices ({}, at most {MAX_INDEX_LIST})",
                forced.len()
            )));
        }
        if top_n > MAX_LABELS || dynamic_count > MAX_LABELS || selected_max > MAX_LABELS {
            return Err(invalid(format!("at most {MAX_LABELS} labels per group")));
        }
        self.project();
        let selection = &self.interaction.selection;
        let flags = selection.is_active().then(|| selection.node_flags());
        let request = LabelRequest {
            forced,
            top_n,
            dynamic_count,
            selected_max,
            show_unselected,
        };
        let mut picks = choose_labels(
            &self.snapshot,
            &self.label_weights,
            flags,
            &self.camera,
            &request,
        );
        for pick in &mut picks {
            pick.y += self.screen_radius(pick.index as usize);
        }
        Ok(picks)
    }
}
