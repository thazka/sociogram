//! Labels in space: which nodes they name can be seen, and how clearly.

use super::super::Scene;
use sociogram_core::covered::{covered, Disc};

/// How the label of a node in space is seen.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SeenLabel {
    /// Where it goes, as in `Scene::label_picks`; not a number for a node that
    /// is behind the camera or does not exist.
    pub at: [f32; 2],
    /// 1 in front, and less in the haze, like the node itself.
    pub strength: f32,
    /// Other nodes hide the node.
    pub hidden: bool,
}

const NOWHERE: SeenLabel = SeenLabel {
    at: [f32::NAN; 2],
    strength: 0.0,
    hidden: false,
};

impl Scene {
    /// How labels of these nodes are seen; nothing in the plane. The nodes of an
    /// active selection are neither hidden nor in the haze: they were asked for.
    pub fn labels_in_space(&mut self, nodes: &[u32]) -> Vec<SeenLabel> {
        self.project();
        let Some(space) = &self.space else {
            return Vec::new();
        };
        let camera = &space.camera;
        let (grown, focal) = (camera.zoom.sqrt() * camera.distance(), camera.focal());
        let disc = |i: usize| -> Option<Disc> {
            let (&at, &far) = (self.snapshot.get(i)?, space.fars.get(i)?);
            let radius = (self.drawn_size(i) * grown / far).max(1.0);
            // As in the shader: the front of the ball counts.
            let front = far * (1.0 - radius / focal);
            Some(Disc { at, radius, front })
        };
        let discs: Vec<Disc> = nodes
            .iter()
            .map(|&i| {
                disc(i as usize).unwrap_or(Disc {
                    at: [f32::NAN; 2],
                    radius: 0.0,
                    front: f32::NAN,
                })
            })
            .collect();
        let selection = &self.interaction.selection;
        let selected = selection.is_active().then(|| selection.node_flags());
        let greyed = selected.filter(|_| self.interaction.dim);
        // Only what is drawn solid hides anything.
        let solid = (0..self.snapshot.len())
            .filter(|&i| self.style.is_opaque(i) && greyed.is_none_or(|flags| flags[i]));
        let hidden = covered(&discs, solid.filter_map(disc), camera.viewport);
        let [start, end] = space.haze;
        let seen = nodes.iter().zip(&discs).zip(hidden);
        seen.map(|((&i, d), hidden)| {
            if d.at[0].is_nan() {
                return NOWHERE;
            }
            let [x, y] = camera.to_screen(d.at);
            let asked_for = selected.is_some_and(|flags| flags[i as usize]);
            let t = ((space.fars[i as usize] - start) / (end - start)).clamp(0.0, 1.0);
            let haze = t * t * (3.0 - 2.0 * t) * self.space_look.depth_fade;
            SeenLabel {
                at: [x, y + d.radius],
                strength: if asked_for { 1.0 } else { 1.0 - haze },
                hidden: hidden && !asked_for,
            }
        })
        .collect()
    }
}
