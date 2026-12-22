//! Adding and removing nodes and links from JavaScript. Input checks live in
//! `Scene`; here only the flat lists are cut into pairs and fours.

use super::{js_error, Sociogram};
use crate::Change;
use wasm_bindgen::prelude::*;

fn groups<T: Copy, const N: usize>(flat: &[T], what: &str) -> Result<Vec<[T; N]>, JsError> {
    let (groups, rest) = flat.as_chunks::<N>();
    if !rest.is_empty() {
        return Err(JsError::new(&format!("{what} need {N} numbers each")));
    }
    Ok(groups.to_vec())
}

#[wasm_bindgen]
impl Sociogram {
    /// Change the graph (see `Scene::update_data`). Returns the new index of
    /// every old node, then of every old link; `0xFFFFFFFF` for removed ones.
    #[allow(clippy::too_many_arguments)]
    pub fn update_data(
        &mut self,
        add_nodes: u32,
        positions: &[f32],
        sizes: &[f32],
        colors: &[f32],
        label_weights: &[f32],
        add_edges: &[u32],
        remove_nodes: &[u32],
        remove_edges: &[u32],
        clusters: &[u32],
        impulse: f32,
    ) -> Result<Vec<u32>, JsError> {
        let positions = groups::<f32, 2>(positions, "positions")?;
        let colors = groups::<f32, 4>(colors, "colors")?;
        let add_edges = groups::<u32, 2>(add_edges, "links")?;
        let inner = self.inner_mut()?;
        let updated = inner
            .scene
            .update_data(
                &inner.ctx.device,
                &inner.ctx.queue,
                Change {
                    add_nodes: add_nodes as usize,
                    positions: &positions,
                    sizes,
                    colors: &colors,
                    label_weights,
                    add_edges: &add_edges,
                    remove_nodes,
                    remove_edges,
                    clusters,
                    impulse: (!impulse.is_nan()).then_some(impulse),
                },
            )
            .map_err(js_error)?;
        let mut maps = updated.node_map;
        maps.extend(updated.edge_map);
        Ok(maps)
    }
}
