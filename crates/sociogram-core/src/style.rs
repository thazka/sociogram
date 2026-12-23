//! Colour and size strategies: the numeric work behind `setNodeColors`,
//! `setNodeSizes`, `setLinkColors` and `setLinkWidths`. Pure functions over a
//! graph and plain numbers, so they are tested without a GPU or a browser.
//!
//! The host turns its data into numbers first (categories into indices, colour
//! names into RGBA, callbacks into values); this module does the passes that are
//! heavy on large graphs: degrees, percentiles, grouping of parallel links,
//! scales and palettes.

use crate::graph::{Graph, DEFAULT_COLOR, DEFAULT_SIZE};
use std::fmt;

pub type Color = [f32; 4];

/// Colour of values that have none (missing, unknown, not a colour).
pub const UNKNOWN_COLOR: Color = [0.50, 0.53, 0.58, 1.0];
/// Default size range, in pixels, of the `auto`, `degree` and `preciseDegree` strategies.
pub const DEFAULT_SIZE_RANGE: [f32; 2] = [2.0, 12.0];
/// Default width range, in pixels, of the aggregating link strategies.
pub const DEFAULT_WIDTH_RANGE: [f32; 2] = [1.0, 6.0];

const CATEGORICAL: [Color; 10] = [
    [0.357, 0.553, 0.937, 1.0],
    [0.961, 0.647, 0.141, 1.0],
    [0.235, 0.812, 0.569, 1.0],
    [0.937, 0.357, 0.420, 1.0],
    [0.655, 0.482, 0.953, 1.0],
    [0.169, 0.769, 0.851, 1.0],
    [0.949, 0.788, 0.298, 1.0],
    [1.000, 0.541, 0.357, 1.0],
    [0.561, 0.820, 0.310, 1.0],
    [0.851, 0.478, 0.718, 1.0],
];
const CONTINUOUS: [Color; 2] = [[0.357, 0.486, 0.980, 1.0], [1.0, 0.820, 0.400, 1.0]];
const LINK_CONTINUOUS: [Color; 2] = [[0.357, 0.486, 0.980, 0.55], [1.0, 0.820, 0.400, 0.85]];
/// Source, both, target.
const DIRECTION: [Color; 3] = [
    [0.357, 0.486, 0.980, 1.0],
    [0.604, 0.643, 0.698, 1.0],
    [1.0, 0.361, 0.541, 1.0],
];

#[derive(Debug, Clone, PartialEq)]
pub enum StyleError {
    Length {
        field: &'static str,
        expected: usize,
        actual: usize,
    },
    Invalid(String),
}

impl fmt::Display for StyleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StyleError::Length {
                field,
                expected,
                actual,
            } => write!(f, "{field} must have {expected} entries, got {actual}"),
            StyleError::Invalid(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for StyleError {}

fn invalid<T>(message: impl Into<String>) -> Result<T, StyleError> {
    Err(StyleError::Invalid(message.into()))
}

fn check_len(field: &'static str, expected: usize, actual: usize) -> Result<(), StyleError> {
    if expected == actual {
        Ok(())
    } else {
        Err(StyleError::Length {
            field,
            expected,
            actual,
        })
    }
}

macro_rules! modes {
    ($(#[$m:meta])* $name:ident { $($variant:ident = $code:literal),+ $(,)? }) => {
        $(#[$m])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum $name { $($variant),+ }
        impl $name {
            /// The mode for a numeric code shared with the host, if there is one.
            pub fn from_code(code: u8) -> Option<Self> {
                match code { $($code => Some(Self::$variant),)+ _ => None }
            }
        }
    };
}

modes!(
    /// How node sizes are chosen.
    SizeMode { Single = 0, Direct = 1, Auto = 2, Degree = 3, PreciseDegree = 4 }
);
modes!(
    /// How node colours are chosen.
    NodeColorMode {
        Single = 0, Direct = 1, Categories = 2, Buckets = 3, Continuous = 4,
        Degree = 5, PreciseDegree = 6, LinkDirection = 7,
    }
);
modes!(
    /// How link colours are chosen.
    LinkColorMode {
        Single = 0, Direct = 1, Categories = 2, Buckets = 3, Sum = 4, Average = 5, Count = 6,
    }
);
modes!(
    /// How link widths are chosen.
    LinkWidthMode { Single = 0, Direct = 1, Sum = 2, Average = 3, Count = 4 }
);

/// How parallel links (same two nodes, either direction) are combined.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Aggregate {
    Sum,
    Average,
    Count,
}

fn color_ok(c: &Color) -> bool {
    c.iter().all(|x| x.is_finite())
}

fn palette_or<'a>(given: &'a [Color], fallback: &'a [Color]) -> Result<&'a [Color], StyleError> {
    if given.is_empty() {
        Ok(fallback)
    } else if given.iter().all(color_ok) {
        Ok(given)
    } else {
        invalid("palette colours must be finite numbers")
    }
}

fn or_unknown(c: Color, unknown: Color) -> Color {
    if color_ok(&c) {
        c
    } else {
        unknown
    }
}

/// Colours from palette indices (cycling), numeric buckets, or a gradient.
fn paint(
    mode_values: &[f32],
    palette: &[Color],
    unknown: Color,
    pick: impl Fn(f32, &[Color]) -> Option<Color>,
) -> Vec<Color> {
    mode_values
        .iter()
        .map(|&v| pick(v, palette).unwrap_or(unknown))
        .collect()
}

fn by_index(v: f32, palette: &[Color]) -> Option<Color> {
    (v.is_finite() && v >= 0.0).then(|| palette[v as usize % palette.len()])
}

fn gradient(v: f32, palette: &[Color]) -> Option<Color> {
    v.is_finite().then(|| sample_palette(palette, v))
}

/// Equal-width buckets over the finite values, one per palette colour.
fn buckets(values: &[f32], count: usize) -> Vec<f32> {
    let t = normalise(values, false, false);
    t.iter()
        .map(|&t| {
            if t.is_finite() {
                ((t * count as f32).floor()).min(count as f32 - 1.0)
            } else {
                f32::NAN
            }
        })
        .collect()
}

/// Colours of the nodes. `values` is one number per node (indices for
/// `Categories`), `direct` one colour per node; the unused one may be empty.
/// `palette` empty means the built-in palette of the mode.
pub fn node_colors(
    graph: &Graph,
    mode: NodeColorMode,
    values: &[f32],
    direct: &[Color],
    palette: &[Color],
    unknown: Color,
    default: Color,
) -> Result<Vec<Color>, StyleError> {
    node_colors_within(graph, mode, values, direct, palette, unknown, default, None)
}

/// [`node_colors`] with chosen outlier bounds for the gradient strategies.
#[allow(clippy::too_many_arguments)]
pub fn node_colors_within(
    graph: &Graph,
    mode: NodeColorMode,
    values: &[f32],
    direct: &[Color],
    palette: &[Color],
    unknown: Color,
    default: Color,
    quantiles: Option<[f32; 2]>,
) -> Result<Vec<Color>, StyleError> {
    check_quantiles(quantiles)?;
    let n = graph.node_count();
    let need = |field: &'static str, len: usize| check_len(field, n, len);
    Ok(match mode {
        NodeColorMode::Single => vec![default; n],
        NodeColorMode::Direct => {
            need("direct colours", direct.len())?;
            direct.iter().map(|&c| or_unknown(c, unknown)).collect()
        }
        NodeColorMode::Categories => {
            need("values", values.len())?;
            paint(
                values,
                palette_or(palette, &CATEGORICAL)?,
                unknown,
                by_index,
            )
        }
        NodeColorMode::Buckets => {
            need("values", values.len())?;
            let p = palette_or(palette, &CATEGORICAL)?;
            paint(&buckets(values, p.len()), p, unknown, by_index)
        }
        NodeColorMode::Continuous => {
            need("values", values.len())?;
            let t = normalise_within(values, false, quantiles);
            paint(&t, palette_or(palette, &CONTINUOUS)?, unknown, gradient)
        }
        NodeColorMode::Degree | NodeColorMode::PreciseDegree => {
            let clamp = (mode == NodeColorMode::Degree).then_some(DEFAULT_QUANTILES);
            let t = normalise_within(&degrees(graph), false, quantiles.or(clamp));
            paint(&t, palette_or(palette, &CONTINUOUS)?, unknown, gradient)
        }
        NodeColorMode::LinkDirection => {
            let p = palette_or(palette, &DIRECTION)?;
            if p.len() != 3 {
                return invalid("the link direction palette needs 3 colours: source, both, target");
            }
            paint(&link_direction(graph), p, unknown, by_index)
        }
    })
}

/// Sizes (pixel radius at zoom 1) of the nodes. `range` is `[min, max]` for the
/// scaling strategies; values that are not usable become `default`.
pub fn node_sizes(
    graph: &Graph,
    mode: SizeMode,
    values: &[f32],
    range: [f32; 2],
    default: f32,
) -> Result<Vec<f32>, StyleError> {
    node_sizes_within(graph, mode, values, range, default, None)
}

/// [`node_sizes`] with chosen outlier bounds for the scaling strategies.
pub fn node_sizes_within(
    graph: &Graph,
    mode: SizeMode,
    values: &[f32],
    range: [f32; 2],
    default: f32,
    quantiles: Option<[f32; 2]>,
) -> Result<Vec<f32>, StyleError> {
    check_quantiles(quantiles)?;
    let n = graph.node_count();
    check_range(range)?;
    check_size("default size", default)?;
    let scale = |t: Vec<f32>| -> Vec<f32> {
        t.iter()
            .map(|&t| {
                if t.is_finite() {
                    range[0] + t * (range[1] - range[0])
                } else {
                    default
                }
            })
            .collect()
    };
    Ok(match mode {
        SizeMode::Single => vec![default; n],
        SizeMode::Direct => {
            check_len("values", n, values.len())?;
            values
                .iter()
                .map(|&v| {
                    if v.is_finite() && v >= 0.0 {
                        v
                    } else {
                        default
                    }
                })
                .collect()
        }
        SizeMode::Auto => {
            check_len("values", n, values.len())?;
            scale(normalise_within(values, true, quantiles))
        }
        SizeMode::Degree | SizeMode::PreciseDegree => {
            let clamp = (mode == SizeMode::Degree).then_some(DEFAULT_QUANTILES);
            scale(normalise_within(
                &degrees(graph),
                false,
                quantiles.or(clamp),
            ))
        }
    })
}

/// Colours of the links, one per edge (self-loops included, they are not drawn).
pub fn link_colors(
    graph: &Graph,
    mode: LinkColorMode,
    values: &[f32],
    direct: &[Color],
    palette: &[Color],
    unknown: Color,
    default: Color,
) -> Result<Vec<Color>, StyleError> {
    let e = graph.edge_count();
    let aggregated = |how| -> Result<Vec<f32>, StyleError> {
        let given = (how != Aggregate::Count).then_some(values);
        Ok(normalise(
            &aggregate_parallel(graph.edges(), given, how)?,
            false,
            false,
        ))
    };
    Ok(match mode {
        LinkColorMode::Single => vec![default; e],
        LinkColorMode::Direct => {
            check_len("direct colours", e, direct.len())?;
            direct.iter().map(|&c| or_unknown(c, unknown)).collect()
        }
        LinkColorMode::Categories => {
            check_len("values", e, values.len())?;
            paint(
                values,
                palette_or(palette, &CATEGORICAL)?,
                unknown,
                by_index,
            )
        }
        LinkColorMode::Buckets => {
            check_len("values", e, values.len())?;
            let p = palette_or(palette, &CATEGORICAL)?;
            paint(&buckets(values, p.len()), p, unknown, by_index)
        }
        LinkColorMode::Sum | LinkColorMode::Average | LinkColorMode::Count => {
            let how = match mode {
                LinkColorMode::Sum => Aggregate::Sum,
                LinkColorMode::Average => Aggregate::Average,
                _ => Aggregate::Count,
            };
            let p = palette_or(palette, &LINK_CONTINUOUS)?;
            paint(&aggregated(how)?, p, unknown, gradient)
        }
    })
}

/// Widths (pixels) of the links, one per edge.
pub fn link_widths(
    graph: &Graph,
    mode: LinkWidthMode,
    values: &[f32],
    range: [f32; 2],
    default: f32,
) -> Result<Vec<f32>, StyleError> {
    let e = graph.edge_count();
    check_range(range)?;
    check_size("default width", default)?;
    let how = match mode {
        LinkWidthMode::Single => return Ok(vec![default; e]),
        LinkWidthMode::Direct => {
            check_len("values", e, values.len())?;
            return Ok(values
                .iter()
                .map(|&v| {
                    if v.is_finite() && v >= 0.0 {
                        v
                    } else {
                        default
                    }
                })
                .collect());
        }
        LinkWidthMode::Sum => Aggregate::Sum,
        LinkWidthMode::Average => Aggregate::Average,
        LinkWidthMode::Count => Aggregate::Count,
    };
    let given = (how != Aggregate::Count).then_some(values);
    let t = normalise(
        &aggregate_parallel(graph.edges(), given, how)?,
        false,
        false,
    );
    Ok(t.iter()
        .map(|&t| {
            if t.is_finite() {
                range[0] + t * (range[1] - range[0])
            } else {
                default
            }
        })
        .collect())
}

fn check_range(range: [f32; 2]) -> Result<(), StyleError> {
    if range.iter().all(|v| v.is_finite()) && range[0] >= 0.0 && range[0] <= range[1] {
        Ok(())
    } else {
        invalid("range must be [min, max] with 0 <= min <= max")
    }
}

fn check_quantiles(quantiles: Option<[f32; 2]>) -> Result<(), StyleError> {
    match quantiles {
        Some([low, high]) if !(0.0 <= low && low < high && high <= 1.0) => {
            invalid("quantiles must be [low, high] with 0 <= low < high <= 1")
        }
        _ => Ok(()),
    }
}

fn check_size(what: &str, v: f32) -> Result<(), StyleError> {
    if v.is_finite() && v >= 0.0 {
        Ok(())
    } else {
        invalid(format!("{what} must be a number of at least 0"))
    }
}

/// The size a node has when nothing was chosen.
pub const FALLBACK_NODE_SIZE: f32 = DEFAULT_SIZE;
/// The colour a node has when nothing was chosen.
pub const FALLBACK_NODE_COLOR: Color = DEFAULT_COLOR;

mod legend;
pub use legend::{legend, Legend, LegendSource};
mod numeric;
pub use numeric::{
    aggregate_parallel, degrees, extent, link_direction, normalise, normalise_within, percentile,
    sample_palette, symlog_back, symlog_of, DEFAULT_QUANTILES,
};

#[cfg(test)]
mod tests;
