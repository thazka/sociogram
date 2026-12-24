//! What a legend needs from the graph: the scale of a style (see
//! `sociogram_core::style::legend`) and the nodes at the ends of links.

use super::interaction::invalid;
use super::style::{colors_from, range_or};
use super::{Scene, SceneError};
use sociogram_core::style::{
    legend, LegendSource, LinkColorMode, LinkWidthMode, NodeColorMode, SizeMode,
    DEFAULT_SIZE_RANGE, DEFAULT_WIDTH_RANGE,
};

impl Scene {
    /// The scale of one style: `channel` 0 node colours, 1 node sizes, 2 link
    /// colours, 3 link widths. Flat: start, middle, end, the number `n` of
    /// outputs, `n` outputs (palette as RGBA, or the size range), then one
    /// number per node or link. Empty when the strategy has nothing to show.
    pub fn legend(
        &self,
        channel: u8,
        mode: u8,
        values: &[f32],
        palette: &[f32],
        range: [f32; 2],
        quantiles: Option<[f32; 2]>,
    ) -> Result<Vec<f32>, SceneError> {
        let unknown = || invalid("unknown legend strategy");
        let (source, fallback) = match channel {
            0 => (
                LegendSource::NodeColor(NodeColorMode::from_code(mode).ok_or_else(unknown)?),
                DEFAULT_SIZE_RANGE,
            ),
            1 => (
                LegendSource::NodeSize(SizeMode::from_code(mode).ok_or_else(unknown)?),
                DEFAULT_SIZE_RANGE,
            ),
            2 => (
                LegendSource::LinkColor(LinkColorMode::from_code(mode).ok_or_else(unknown)?),
                DEFAULT_WIDTH_RANGE,
            ),
            3 => (
                LegendSource::LinkWidth(LinkWidthMode::from_code(mode).ok_or_else(unknown)?),
                DEFAULT_WIDTH_RANGE,
            ),
            _ => return Err(invalid("unknown legend channel")),
        };
        let Some(graph) = &self.graph else {
            return Ok(Vec::new());
        };
        let found = legend(
            graph,
            source,
            values,
            &colors_from(palette, "palette")?,
            range_or(range[0], range[1], fallback),
            quantiles,
        )?;
        Ok(found.map_or_else(Vec::new, |l| {
            let mut flat = l.domain.to_vec();
            flat.push(l.outputs.len() as f32);
            flat.extend(l.outputs);
            flat.extend(l.items);
            flat
        }))
    }

    /// Links of every node, self-loops not counted.
    pub fn degrees(&self) -> Vec<u32> {
        self.graph.as_ref().map_or_else(Vec::new, |graph| {
            (0..graph.node_count())
                .map(|i| graph.degree(i) as u32)
                .collect()
        })
    }

    /// The nodes at either end of these links, each once, in rising order.
    pub fn nodes_of_links(&self, links: &[u32]) -> Result<Vec<u32>, SceneError> {
        let Some(graph) = &self.graph else {
            return Ok(Vec::new());
        };
        let mut used = vec![false; graph.node_count()];
        for &link in links {
            let &[a, b] = graph
                .edges()
                .get(link as usize)
                .ok_or_else(|| invalid("unknown link"))?;
            used[a as usize] = true;
            used[b as usize] = true;
        }
        Ok((0..used.len() as u32)
            .filter(|&i| used[i as usize])
            .collect())
    }
}
