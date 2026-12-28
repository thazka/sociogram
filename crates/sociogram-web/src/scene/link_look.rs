//! Stroke patterns, arrows and the global look of links, and finding the link
//! under the pointer when links are curved.

use super::interaction::invalid;
use super::{Scene, SceneError};
use sociogram_core::link_index::LinkIndex;
use sociogram_core::links::{nearest_link, Curve, LinkLook, Slack, PATTERN_DOTTED};

/// Below this many links a scan is quick enough and no grid is built.
const INDEX_MIN_LINKS: usize = 5_000;

/// What the search for the link under the pointer remembers between searches.
#[derive(Default)]
pub(super) struct PickState {
    /// The host found scanning too slow and asked for grids.
    use_index: bool,
    /// The positions the last search used.
    searched_version: u64,
    /// A grid over the links, and the positions it was built from.
    index: Option<(u64, LinkIndex)>,
}

impl Scene {
    /// Let searches for the link under the pointer use grids. Building them
    /// costs about as much as ten scans, so the host switches this on only
    /// when it has seen that scanning is slow on this machine.
    pub fn set_link_index(&mut self, enabled: bool) {
        self.pick_state.use_index = enabled;
        if !enabled {
            self.pick_state.index = None;
        }
    }

    pub fn link_look(&self) -> LinkLook {
        self.link_look
    }

    /// The look shared by all links; stays when new data is set.
    pub fn set_link_look(&mut self, look: LinkLook) -> Result<(), SceneError> {
        look.validate()?;
        self.link_look = look;
        self.painter.set_link_look(look);
        Ok(())
    }

    /// One pattern per link (0 solid, 1 dashed, 2 dotted); empty means all solid.
    pub fn set_link_patterns(&mut self, patterns: &[u8]) -> Result<(), SceneError> {
        self.check_per_link("link patterns", patterns, PATTERN_DOTTED)?;
        self.style.set_patterns(patterns);
        self.upload_links();
        Ok(())
    }

    /// One flag per link (0 no arrow, 1 arrow); empty means no arrows.
    pub fn set_link_arrows(&mut self, arrows: &[u8]) -> Result<(), SceneError> {
        self.check_per_link("link arrows", arrows, 1)?;
        self.style.set_arrows(arrows);
        self.upload_links();
        Ok(())
    }

    fn check_per_link(&self, what: &str, values: &[u8], highest: u8) -> Result<(), SceneError> {
        if !values.is_empty() && values.len() != self.edge_count() {
            return Err(invalid(format!(
                "{what} need one entry per link ({} expected, got {})",
                self.edge_count(),
                values.len()
            )));
        }
        if values.iter().any(|&v| v > highest) {
            return Err(invalid(format!("{what} may only hold 0 to {highest}")));
        }
        Ok(())
    }

    /// The link (index into the edges) near a world position, following the
    /// curve when links are curved.
    ///
    /// Scans every link, unless the host asked for grids (see
    /// [`Scene::set_link_index`]). With grids, the first search after the
    /// positions changed still scans; a search on positions that did not change
    /// since the last one builds the grids, and it and every later one look only
    /// at the links near the pointer. While the layout moves the nodes the grids
    /// would be rebuilt every time, so scanning is the cheaper way then.
    pub(super) fn link_near(&mut self, world: [f32; 2], radius: f32) -> Option<usize> {
        let edges = self.graph.as_ref()?.edges();
        let look = self.link_look;
        let curve = look.curved.then(|| Curve {
            distance: look.curve_distance,
            weight: look.curve_weight,
            segments: look.segments(self.link_count),
        });
        // A wide link is found from further away, measured from its edge.
        // (In space `camera` only says that a unit is a pixel, and links grow with
        // the zoom as they do in the middle of the view.)
        let zoom = self.camera.zoom;
        let grown = if look.scale_with_zoom {
            self.space.as_ref().map_or(zoom, |s| s.camera.zoom).sqrt()
        } else {
            1.0
        };
        let slack = Slack {
            widths: self.style.link_widths(),
            world_per_width: 0.5 * look.width_scale * grown / zoom,
            max_width: self.style.max_link_width(),
        };
        let state = &mut self.pick_state;
        let unchanged = state.searched_version == self.snapshot_version;
        state.searched_version = self.snapshot_version;
        if state.use_index && unchanged && edges.len() >= INDEX_MIN_LINKS {
            let usable = matches!(
                &state.index,
                Some((version, index)) if *version == self.snapshot_version && index.is_for(curve)
            );
            if !usable {
                state.index = LinkIndex::build(&self.snapshot, edges, curve)
                    .map(|index| (self.snapshot_version, index));
            }
            if let Some((_, index)) = &state.index {
                return index.nearest(&self.snapshot, edges, world, radius, Some(slack));
            }
        }
        nearest_link(&self.snapshot, edges, world, radius, Some(slack), curve)
    }
}
