//! What a legend of a style needs: the ends of its scale, what the ends and the
//! items are drawn with, and one number per item to count and select by. It goes
//! through the same passes as the colouring, so the two cannot disagree.

use super::{
    aggregate_parallel, buckets, check_len, check_quantiles, check_range, degrees, extent,
    link_direction, palette_or, symlog_back, symlog_of, Aggregate, Color, LinkColorMode,
    LinkWidthMode, NodeColorMode, SizeMode, StyleError, CATEGORICAL, CONTINUOUS, DEFAULT_QUANTILES,
    DIRECTION, LINK_CONTINUOUS,
};
use crate::graph::Graph;

/// The style a legend describes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegendSource {
    NodeColor(NodeColorMode),
    NodeSize(SizeMode),
    LinkColor(LinkColorMode),
    LinkWidth(LinkWidthMode),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Legend {
    /// Value at the start, the middle and the end of the scale.
    pub domain: [f32; 3],
    /// Colour strategies: the palette in use, four numbers per colour. Size and
    /// width strategies: the smallest and largest size in pixels.
    pub outputs: Vec<f32>,
    /// One number per node or link: its value, or for `Categories`, `Buckets`
    /// and `LinkDirection` the index of its category. `NaN` without one.
    pub items: Vec<f32>,
}

/// The legend of a strategy, or `None` when it has none to show (`Single` and
/// `Direct`, or no finite value). `values`, `palette`, `range` and `quantiles`
/// are those given to the colouring; `range` is only read for sizes and widths.
pub fn legend(
    graph: &Graph,
    source: LegendSource,
    values: &[f32],
    palette: &[Color],
    range: [f32; 2],
    quantiles: Option<[f32; 2]>,
) -> Result<Option<Legend>, StyleError> {
    check_quantiles(quantiles)?;
    let nodes = |v: &[f32]| check_len("values", graph.node_count(), v.len());
    let links = |v: &[f32]| check_len("values", graph.edge_count(), v.len());
    let colors = |fallback: &[Color]| -> Result<Vec<f32>, StyleError> {
        Ok(palette_or(palette, fallback)?.concat())
    };
    let sizes = || -> Result<Vec<f32>, StyleError> {
        check_range(range)?;
        Ok(range.to_vec())
    };
    let aggregated = |how| {
        let given = (how != Aggregate::Count).then_some(values);
        aggregate_parallel(graph.edges(), given, how)
    };
    let degree_clamp = |on: bool| quantiles.or(on.then_some(DEFAULT_QUANTILES));

    // Items, outputs, whether the scale is compressed, and its outlier bounds.
    let (items, outputs, symlog, bounds) = match source {
        LegendSource::NodeColor(mode) => match mode {
            NodeColorMode::Single | NodeColorMode::Direct => return Ok(None),
            NodeColorMode::Categories | NodeColorMode::Buckets => {
                nodes(values)?;
                (values.to_vec(), colors(&CATEGORICAL)?, false, None)
            }
            NodeColorMode::Continuous => {
                nodes(values)?;
                (values.to_vec(), colors(&CONTINUOUS)?, false, quantiles)
            }
            NodeColorMode::Degree | NodeColorMode::PreciseDegree => (
                degrees(graph),
                colors(&CONTINUOUS)?,
                false,
                degree_clamp(mode == NodeColorMode::Degree),
            ),
            NodeColorMode::LinkDirection => {
                (link_direction(graph), colors(&DIRECTION)?, false, None)
            }
        },
        LegendSource::NodeSize(mode) => match mode {
            SizeMode::Single | SizeMode::Direct => return Ok(None),
            SizeMode::Auto => {
                nodes(values)?;
                (values.to_vec(), sizes()?, true, quantiles)
            }
            SizeMode::Degree | SizeMode::PreciseDegree => (
                degrees(graph),
                sizes()?,
                false,
                degree_clamp(mode == SizeMode::Degree),
            ),
        },
        LegendSource::LinkColor(mode) => match mode {
            LinkColorMode::Single | LinkColorMode::Direct => return Ok(None),
            LinkColorMode::Categories | LinkColorMode::Buckets => {
                links(values)?;
                (values.to_vec(), colors(&CATEGORICAL)?, false, None)
            }
            LinkColorMode::Sum => (
                aggregated(Aggregate::Sum)?,
                colors(&LINK_CONTINUOUS)?,
                false,
                None,
            ),
            LinkColorMode::Average => (
                aggregated(Aggregate::Average)?,
                colors(&LINK_CONTINUOUS)?,
                false,
                None,
            ),
            LinkColorMode::Count => (
                aggregated(Aggregate::Count)?,
                colors(&LINK_CONTINUOUS)?,
                false,
                None,
            ),
        },
        LegendSource::LinkWidth(mode) => {
            let how = match mode {
                LinkWidthMode::Single | LinkWidthMode::Direct => return Ok(None),
                LinkWidthMode::Sum => Aggregate::Sum,
                LinkWidthMode::Average => Aggregate::Average,
                LinkWidthMode::Count => Aggregate::Count,
            };
            (aggregated(how)?, sizes()?, false, None)
        }
    };

    let Some([lo, hi]) = extent(&items, bounds) else {
        return Ok(None);
    };
    let middle = if symlog {
        symlog_back((symlog_of(lo) + symlog_of(hi)) / 2.0)
    } else {
        (lo + hi) / 2.0
    };
    let items = match source {
        LegendSource::NodeColor(NodeColorMode::Buckets)
        | LegendSource::LinkColor(LinkColorMode::Buckets) => buckets(&items, outputs.len() / 4),
        _ => items,
    };
    Ok(Some(Legend {
        domain: [lo, middle, hi],
        outputs,
        items,
    }))
}
