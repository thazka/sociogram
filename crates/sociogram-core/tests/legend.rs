//! The legend must describe the same scale the colouring uses.

use sociogram_core::style::{
    legend, node_colors, node_colors_within, node_sizes_within, sample_palette, Legend,
    LegendSource, LinkColorMode, NodeColorMode, SizeMode, StyleError,
};
use sociogram_core::{Graph, GraphData};

const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const TWO: [[f32; 4]; 2] = [RED, BLUE];
const PIXELS: [f32; 2] = [2.0, 12.0];
const COLORS: LegendSource = LegendSource::NodeColor(NodeColorMode::Continuous);
const SIZES: LegendSource = LegendSource::NodeSize(SizeMode::Auto);

fn graph(node_count: usize, edges: Vec<[u32; 2]>) -> Graph {
    Graph::new(GraphData {
        node_count,
        edges,
        ..GraphData::default()
    })
    .unwrap()
}

/// Node 0 has `leaves` links, every other node one.
fn star(leaves: u32) -> Graph {
    graph(leaves as usize + 1, (1..=leaves).map(|i| [0, i]).collect())
}

fn found(graph: &Graph, source: LegendSource, values: &[f32], bounds: Option<[f32; 2]>) -> Legend {
    legend(graph, source, values, &TWO, PIXELS, bounds)
        .unwrap()
        .unwrap()
}

#[test]
fn legend_and_colours_share_the_scale() {
    let graph = star(4);
    let values = [0.0, 10.0, 20.0, f32::NAN, 40.0];
    let shown = found(&graph, COLORS, &values, None);
    assert_eq!(shown.domain, [0.0, 20.0, 40.0]);
    assert_eq!(shown.outputs, TWO.concat());
    assert_eq!(shown.items.len(), 5);
    let mode = NodeColorMode::Continuous;
    let colors = node_colors(&graph, mode, &values, &[], &TWO, RED, RED).unwrap();
    assert_eq!(colors[1], sample_palette(&TWO, 0.25));
}

#[test]
fn quantiles_cut_the_outliers_of_legend_and_style_alike() {
    let graph = star(10);
    let values: Vec<f32> = (0..11).map(|v| v as f32 * 10.0).collect();
    let bounds = Some([0.1, 0.9]);
    let shown = found(&graph, SIZES, &values, bounds);
    let [low, _, high] = shown.domain;
    assert!((low - 10.0).abs() < 0.01 && (high - 90.0).abs() < 0.01);
    assert_eq!(shown.outputs, PIXELS);
    let sizes = node_sizes_within(&graph, SizeMode::Auto, &values, PIXELS, 4.0, bounds).unwrap();
    // Everything at or beyond an end of the legend is drawn at that end.
    for (i, &v) in values.iter().enumerate() {
        if v <= low {
            assert_eq!(sizes[i], 2.0, "node {i}");
        }
        if v >= high {
            assert_eq!(sizes[i], 12.0, "node {i}");
        }
    }
    let mode = NodeColorMode::Continuous;
    let colors = node_colors_within(&graph, mode, &values, &[], &TWO, RED, RED, bounds).unwrap();
    assert_eq!([colors[0], colors[1], colors[9]], [RED, RED, BLUE]);
}

#[test]
fn the_middle_of_a_compressed_scale_is_the_value_drawn_half_way() {
    let graph = star(2);
    let shown = found(&graph, SIZES, &[0.0, 50.0, 1000.0], None);
    let probe = [0.0, shown.domain[1], 1000.0];
    let sizes = node_sizes_within(&graph, SizeMode::Auto, &probe, PIXELS, 4.0, None).unwrap();
    assert!((sizes[1] - 7.0).abs() < 0.01, "{sizes:?}");
}

#[test]
fn degrees_buckets_and_directions_give_items() {
    let graph = star(20);
    let by_degree = LegendSource::NodeColor(NodeColorMode::Degree);
    let degree = found(&graph, by_degree, &[], None);
    // The one hub is above the 95th percentile, so the scale ends at 1.
    assert_eq!(degree.domain, [1.0, 1.0, 1.0]);
    assert_eq!(degree.items[0], 20.0);

    let values: Vec<f32> = (0..21).map(|v| v as f32).collect();
    let by_bucket = LegendSource::NodeColor(NodeColorMode::Buckets);
    let buckets = found(&graph, by_bucket, &values, None);
    assert_eq!([buckets.domain[0], buckets.domain[2]], [0.0, 20.0]);
    assert_eq!([buckets.items[9], buckets.items[10]], [0.0, 1.0]);

    let by_direction = LegendSource::NodeColor(NodeColorMode::LinkDirection);
    let direction = legend(&graph, by_direction, &[], &[], PIXELS, None)
        .unwrap()
        .unwrap();
    assert_eq!([direction.items[0], direction.items[1]], [0.0, 2.0]);
    assert_eq!(direction.outputs.len(), 12);
}

#[test]
fn link_counts_are_per_link() {
    let graph = graph(3, vec![[0, 1], [1, 0], [1, 2]]);
    let count = LegendSource::LinkColor(LinkColorMode::Count);
    let shown = found(&graph, count, &[], None);
    assert_eq!(shown.items, [2.0, 2.0, 1.0]);
    assert_eq!(shown.domain, [1.0, 1.5, 2.0]);
}

#[test]
fn nothing_to_show_and_bad_input() {
    let graph = star(2);
    let single = LegendSource::NodeColor(NodeColorMode::Single);
    assert_eq!(legend(&graph, single, &[], &[], PIXELS, None), Ok(None));
    let missing = legend(&graph, SIZES, &[f32::NAN; 3], &[], PIXELS, None);
    assert_eq!(missing, Ok(None));
    let short = legend(&graph, SIZES, &[1.0], &[], PIXELS, None);
    assert!(matches!(short, Err(StyleError::Length { .. })));
    for bad in [[0.5, 0.5], [-0.1, 0.5], [0.0, 1.1], [f32::NAN, 0.5]] {
        let out = node_sizes_within(&graph, SizeMode::Degree, &[], PIXELS, 1.0, Some(bad));
        assert!(out.is_err(), "{bad:?}");
    }
}
