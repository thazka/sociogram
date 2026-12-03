use super::*;
use crate::graph::GraphData;

const BLACK: Color = [0.0, 0.0, 0.0, 1.0];
const WHITE: Color = [1.0, 1.0, 1.0, 1.0];
const RED: Color = [1.0, 0.0, 0.0, 1.0];
const GREEN: Color = [0.0, 1.0, 0.0, 1.0];
const BLUE: Color = [0.0, 0.0, 1.0, 1.0];

fn graph(node_count: usize, edges: &[[u32; 2]]) -> Graph {
    Graph::new(GraphData {
        node_count,
        edges: edges.to_vec(),
        ..Default::default()
    })
    .unwrap()
}

/// Degrees 3, 2, 2, 1.
fn small() -> Graph {
    graph(4, &[[0, 1], [0, 2], [0, 3], [1, 2]])
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() < 1e-4
}

fn all_close(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| close(*x, *y))
}

#[test]
fn percentiles_interpolate_between_neighbours() {
    let v = [5.0, 1.0, 4.0, 2.0, 3.0];
    assert_eq!(percentile(&v, 50.0), Some(3.0));
    assert!(close(percentile(&v, 25.0).unwrap(), 2.0));
    assert!(close(percentile(&v, 5.0).unwrap(), 1.2));
    assert!(close(percentile(&v, 95.0).unwrap(), 4.8));
    assert_eq!(percentile(&[f32::NAN, 7.0], 90.0), Some(7.0));
    assert_eq!(percentile(&[f32::NAN], 50.0), None);
    assert_eq!(percentile(&[], 50.0), None);
}

#[test]
fn normalise_maps_to_zero_one_and_keeps_missing_values_missing() {
    assert!(all_close(
        &normalise(&[0.0, 5.0, 10.0], false, false),
        &[0.0, 0.5, 1.0]
    ));
    let n = normalise(&[0.0, f32::NAN, 10.0, f32::INFINITY], false, false);
    assert!(close(n[0], 0.0) && close(n[2], 1.0));
    assert!(n[1].is_nan() && n[3].is_nan());
    assert!(all_close(
        &normalise(&[4.0, 4.0], false, false),
        &[0.5, 0.5]
    ));
    assert!(normalise(&[f32::NAN], false, false)[0].is_nan());
    assert!(normalise(&[], false, false).is_empty());
}

#[test]
fn symmetric_log_compresses_large_values_and_keeps_the_sign() {
    // ln(1 + v) of 0, e - 1 and e^2 - 1 is 0, 1, 2.
    let e = std::f32::consts::E;
    let t = normalise(&[0.0, e - 1.0, e * e - 1.0], true, false);
    assert!(all_close(&t, &[0.0, 0.5, 1.0]));
    let s = normalise(&[-(e - 1.0), 0.0, e - 1.0], true, false);
    assert!(all_close(&s, &[0.0, 0.5, 1.0]));
}

#[test]
fn clamping_cuts_the_outliers_at_the_5th_and_95th_percentile() {
    let v = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 100.0];
    // Percentile 5 is 0.5 and percentile 95 is 54.5 (between 9 and 100).
    let t = normalise(&v, false, true);
    assert!(close(t[0], 0.0) && close(t[10], 1.0));
    assert!(close(t[9], (9.0 - 0.5) / 54.0));
    let plain = normalise(&v, false, false);
    assert!(close(plain[9], 0.09) && close(plain[10], 1.0));
}

#[test]
fn palettes_blend_linearly() {
    assert_eq!(sample_palette(&[RED], 0.7), RED);
    assert_eq!(
        sample_palette(&[BLACK, WHITE], 0.25),
        [0.25, 0.25, 0.25, 1.0]
    );
    let three = [RED, GREEN, BLUE];
    assert_eq!(sample_palette(&three, 0.5), GREEN);
    assert_eq!(sample_palette(&three, 0.75), [0.0, 0.5, 0.5, 1.0]);
    assert_eq!(sample_palette(&three, 2.0), BLUE);
    assert_eq!(sample_palette(&three, -1.0), RED);
}

#[test]
fn degrees_and_link_directions() {
    assert_eq!(degrees(&small()), vec![3.0, 2.0, 2.0, 1.0]);
    let g = graph(5, &[[0, 1], [0, 2], [1, 2], [3, 3]]);
    let d = link_direction(&g);
    assert_eq!(&d[..3], &[0.0, 1.0, 2.0]);
    assert!(d[3].is_nan(), "a self-loop is no link");
    assert!(d[4].is_nan(), "no links");
}

#[test]
fn parallel_links_are_grouped_in_both_directions() {
    let edges = [[0, 1], [1, 0], [0, 2], [1, 1]];
    let values = [1.0, 2.0, 10.0, 7.0];
    let sum = aggregate_parallel(&edges, Some(&values), Aggregate::Sum).unwrap();
    assert_eq!(sum, vec![3.0, 3.0, 10.0, 7.0]);
    let avg = aggregate_parallel(&edges, Some(&values), Aggregate::Average).unwrap();
    assert_eq!(avg, vec![1.5, 1.5, 10.0, 7.0]);
    let count = aggregate_parallel(&edges, None, Aggregate::Count).unwrap();
    assert_eq!(count, vec![2.0, 2.0, 1.0, 1.0]);
}

#[test]
fn aggregation_ignores_values_that_are_not_numbers() {
    let edges = [[0, 1], [0, 1], [2, 3]];
    let values = [4.0, f32::NAN, f32::NAN];
    let sum = aggregate_parallel(&edges, Some(&values), Aggregate::Sum).unwrap();
    assert_eq!(&sum[..2], &[4.0, 4.0]);
    assert!(sum[2].is_nan(), "a group without a number has no value");
    let avg = aggregate_parallel(&edges, Some(&values), Aggregate::Average).unwrap();
    assert_eq!(&avg[..2], &[4.0, 4.0]);
}

#[test]
fn aggregation_needs_values_of_the_right_length() {
    let edges = [[0, 1], [1, 2]];
    assert!(aggregate_parallel(&edges, None, Aggregate::Sum).is_err());
    assert!(aggregate_parallel(&edges, Some(&[1.0]), Aggregate::Sum).is_err());
    assert!(aggregate_parallel(&edges, None, Aggregate::Count).is_ok());
    assert!(aggregate_parallel(&[], None, Aggregate::Count)
        .unwrap()
        .is_empty());
}

#[test]
fn single_sizes_are_all_the_default() {
    let s = node_sizes(&small(), SizeMode::Single, &[], [2.0, 12.0], 5.0).unwrap();
    assert_eq!(s, vec![5.0; 4]);
}

#[test]
fn direct_sizes_are_used_as_given_and_bad_ones_become_the_default() {
    let v = [3.0, -1.0, f32::NAN, 0.0];
    let s = node_sizes(&small(), SizeMode::Direct, &v, [2.0, 12.0], 5.0).unwrap();
    assert_eq!(s, vec![3.0, 5.0, 5.0, 0.0]);
    assert!(node_sizes(&small(), SizeMode::Direct, &[1.0], [2.0, 12.0], 5.0).is_err());
}

#[test]
fn auto_sizes_scale_on_a_symmetric_log_into_the_range() {
    let e = std::f32::consts::E;
    let v = [0.0, e - 1.0, e * e - 1.0, f32::NAN];
    let s = node_sizes(&small(), SizeMode::Auto, &v, [2.0, 12.0], 5.0).unwrap();
    assert!(all_close(&s, &[2.0, 7.0, 12.0, 5.0]));
}

#[test]
fn degree_sizes_follow_the_links_and_precise_ones_keep_the_outliers() {
    let s = node_sizes(&small(), SizeMode::Degree, &[], [2.0, 12.0], 5.0).unwrap();
    assert!(all_close(&s, &[12.0, 7.0, 7.0, 2.0]));
    // A star: the centre has 20 links, the 20 leaves one each.
    let edges: Vec<[u32; 2]> = (1..21).map(|i| [0, i]).collect();
    let star = graph(21, &edges);
    let clamped = node_sizes(&star, SizeMode::Degree, &[], [2.0, 12.0], 5.0).unwrap();
    assert!(
        clamped.iter().all(|&v| close(v, 7.0)),
        "the outlier is cut, so everything is alike: {clamped:?}"
    );
    let precise = node_sizes(&star, SizeMode::PreciseDegree, &[], [2.0, 12.0], 5.0).unwrap();
    assert!(close(precise[0], 12.0) && close(precise[1], 2.0));
}

#[test]
fn bad_size_input_is_an_error() {
    let g = small();
    for range in [
        [-1.0, 5.0],
        [5.0, 2.0],
        [f32::NAN, 5.0],
        [1.0, f32::INFINITY],
    ] {
        assert!(
            node_sizes(&g, SizeMode::Single, &[], range, 5.0).is_err(),
            "{range:?}"
        );
    }
    assert!(node_sizes(&g, SizeMode::Single, &[], [1.0, 2.0], -1.0).is_err());
    assert!(node_sizes(&g, SizeMode::Single, &[], [1.0, 2.0], f32::NAN).is_err());
}

fn colors(
    g: &Graph,
    mode: NodeColorMode,
    values: &[f32],
    palette: &[Color],
) -> Result<Vec<Color>, StyleError> {
    node_colors(g, mode, values, &[], palette, UNKNOWN_COLOR, DEFAULT_COLOR)
}

#[test]
fn single_colours_are_the_default() {
    let c = colors(&small(), NodeColorMode::Single, &[], &[]).unwrap();
    assert_eq!(c, vec![DEFAULT_COLOR; 4]);
}

#[test]
fn categories_cycle_through_the_palette_and_missing_ones_are_unknown() {
    let v = [0.0, 1.0, 2.0, 3.0, f32::NAN, -1.0];
    let g = graph(6, &[]);
    let c = colors(&g, NodeColorMode::Categories, &v, &[RED, GREEN, BLUE]).unwrap();
    assert_eq!(c, vec![RED, GREEN, BLUE, RED, UNKNOWN_COLOR, UNKNOWN_COLOR]);
    // Without a palette the built-in one of 10 colours is used.
    let d = colors(
        &g,
        NodeColorMode::Categories,
        &[0.0, 10.0, 0.0, 0.0, 0.0, 0.0],
        &[],
    )
    .unwrap();
    assert_eq!(d[0], d[1]);
    assert_ne!(d[0], UNKNOWN_COLOR);
}

#[test]
fn buckets_split_the_range_into_equal_parts_one_per_colour() {
    let g = small();
    let c = colors(
        &g,
        NodeColorMode::Buckets,
        &[0.0, 10.0, 20.0, 30.0],
        &[RED, BLUE],
    )
    .unwrap();
    // 0 and 10 are in the lower half, 20 and 30 (the maximum) in the upper.
    assert_eq!(c, vec![RED, RED, BLUE, BLUE]);
}

#[test]
fn continuous_colours_blend_along_the_palette() {
    let g = graph(3, &[]);
    let c = colors(
        &g,
        NodeColorMode::Continuous,
        &[0.0, 5.0, 10.0],
        &[BLACK, WHITE],
    )
    .unwrap();
    assert_eq!(c[0], BLACK);
    assert_eq!(c[1], [0.5, 0.5, 0.5, 1.0]);
    assert_eq!(c[2], WHITE);
    let d = colors(
        &g,
        NodeColorMode::Continuous,
        &[1.0, f32::NAN, 1.0],
        &[BLACK, WHITE],
    )
    .unwrap();
    assert_eq!(d[0], [0.5, 0.5, 0.5, 1.0], "all alike gives the middle");
    assert_eq!(d[1], UNKNOWN_COLOR);
}

#[test]
fn degree_colours_run_from_few_to_many_links() {
    let c = colors(&small(), NodeColorMode::Degree, &[], &[BLACK, WHITE]).unwrap();
    assert_eq!(c[0], WHITE);
    assert_eq!(c[3], BLACK);
    assert!(all_close(&c[1], &[0.5, 0.5, 0.5, 1.0]), "{:?}", c[1]);
}

#[test]
fn link_direction_colours_use_source_both_target() {
    let g = graph(5, &[[0, 1], [1, 2], [3, 3]]);
    let c = colors(&g, NodeColorMode::LinkDirection, &[], &[RED, GREEN, BLUE]).unwrap();
    assert_eq!(&c[..3], &[RED, GREEN, BLUE]);
    assert_eq!(c[3], UNKNOWN_COLOR);
    assert_eq!(c[4], UNKNOWN_COLOR);
    assert!(colors(&g, NodeColorMode::LinkDirection, &[], &[RED, BLUE]).is_err());
    assert_eq!(
        colors(&g, NodeColorMode::LinkDirection, &[], &[])
            .unwrap()
            .len(),
        5
    );
}

#[test]
fn direct_colours_keep_their_value_and_bad_ones_become_unknown() {
    let g = graph(2, &[]);
    let direct = [RED, [f32::NAN, 0.0, 0.0, 1.0]];
    let c = node_colors(
        &g,
        NodeColorMode::Direct,
        &[],
        &direct,
        &[],
        UNKNOWN_COLOR,
        BLACK,
    )
    .unwrap();
    assert_eq!(c, vec![RED, UNKNOWN_COLOR]);
    let short = node_colors(
        &g,
        NodeColorMode::Direct,
        &[],
        &[RED],
        &[],
        UNKNOWN_COLOR,
        BLACK,
    );
    assert!(matches!(
        short,
        Err(StyleError::Length {
            expected: 2,
            actual: 1,
            ..
        })
    ));
}

#[test]
fn bad_palettes_and_lengths_are_errors() {
    let g = small();
    assert!(colors(&g, NodeColorMode::Continuous, &[1.0], &[RED, BLUE]).is_err());
    let nan = [RED, [f32::NAN, 0.0, 0.0, 1.0]];
    assert!(colors(&g, NodeColorMode::Continuous, &[1.0, 2.0, 3.0, 4.0], &nan).is_err());
}

fn link_graph() -> Graph {
    // The first two links are parallel (one each way); the last is a self-loop.
    graph(3, &[[0, 1], [1, 0], [0, 2], [2, 2]])
}

#[test]
fn link_colours_by_count_use_the_number_of_parallel_links() {
    let c = link_colors(
        &link_graph(),
        LinkColorMode::Count,
        &[],
        &[],
        &[BLACK, WHITE],
        UNKNOWN_COLOR,
        RED,
    )
    .unwrap();
    // Counts 2, 2, 1, 1 scaled over 1 to 2.
    assert_eq!(c, vec![WHITE, WHITE, BLACK, BLACK]);
}

#[test]
fn link_colours_by_sum_and_average() {
    let g = link_graph();
    let v = [1.0, 3.0, 10.0, 0.0];
    let sum = link_colors(
        &g,
        LinkColorMode::Sum,
        &v,
        &[],
        &[BLACK, WHITE],
        UNKNOWN_COLOR,
        RED,
    )
    .unwrap();
    // Sums 4, 4, 10, 0 over 0 to 10.
    assert_eq!(sum[0], [0.4, 0.4, 0.4, 1.0]);
    assert_eq!(sum[2], WHITE);
    assert_eq!(sum[3], BLACK);
    let avg = link_colors(
        &g,
        LinkColorMode::Average,
        &v,
        &[],
        &[BLACK, WHITE],
        UNKNOWN_COLOR,
        RED,
    )
    .unwrap();
    // Averages 2, 2, 10, 0.
    assert_eq!(avg[0], [0.2, 0.2, 0.2, 1.0]);
    assert!(link_colors(&g, LinkColorMode::Sum, &[], &[], &[], UNKNOWN_COLOR, RED).is_err());
}

#[test]
fn link_colours_by_category_and_single() {
    let g = link_graph();
    let c = link_colors(
        &g,
        LinkColorMode::Categories,
        &[0.0, 1.0, 1.0, f32::NAN],
        &[],
        &[RED, GREEN],
        UNKNOWN_COLOR,
        BLUE,
    )
    .unwrap();
    assert_eq!(c, vec![RED, GREEN, GREEN, UNKNOWN_COLOR]);
    let s = link_colors(
        &g,
        LinkColorMode::Single,
        &[],
        &[],
        &[],
        UNKNOWN_COLOR,
        BLUE,
    )
    .unwrap();
    assert_eq!(s, vec![BLUE; 4]);
}

#[test]
fn link_widths_by_strategy() {
    let g = link_graph();
    let single = link_widths(&g, LinkWidthMode::Single, &[], [1.0, 6.0], 2.0).unwrap();
    assert_eq!(single, vec![2.0; 4]);
    let direct = link_widths(
        &g,
        LinkWidthMode::Direct,
        &[3.0, -1.0, f32::NAN, 8.0],
        [1.0, 6.0],
        2.0,
    )
    .unwrap();
    assert_eq!(direct, vec![3.0, 2.0, 2.0, 8.0]);
    let count = link_widths(&g, LinkWidthMode::Count, &[], [1.0, 6.0], 2.0).unwrap();
    assert_eq!(count, vec![6.0, 6.0, 1.0, 1.0]);
    let sum = link_widths(
        &g,
        LinkWidthMode::Sum,
        &[1.0, 3.0, 10.0, 0.0],
        [1.0, 6.0],
        2.0,
    )
    .unwrap();
    assert!(all_close(&sum, &[3.0, 3.0, 6.0, 1.0]));
    assert!(link_widths(&g, LinkWidthMode::Sum, &[1.0], [1.0, 6.0], 2.0).is_err());
    assert!(link_widths(&g, LinkWidthMode::Count, &[], [6.0, 1.0], 2.0).is_err());
}

#[test]
fn a_graph_without_links_has_nothing_to_aggregate() {
    let g = graph(3, &[]);
    assert!(
        link_colors(&g, LinkColorMode::Count, &[], &[], &[], UNKNOWN_COLOR, RED)
            .unwrap()
            .is_empty()
    );
    assert!(link_widths(&g, LinkWidthMode::Count, &[], [1.0, 6.0], 2.0)
        .unwrap()
        .is_empty());
}

#[test]
fn mode_codes_round_trip_and_unknown_codes_are_refused() {
    assert_eq!(SizeMode::from_code(2), Some(SizeMode::Auto));
    assert_eq!(
        NodeColorMode::from_code(7),
        Some(NodeColorMode::LinkDirection)
    );
    assert_eq!(LinkColorMode::from_code(6), Some(LinkColorMode::Count));
    assert_eq!(LinkWidthMode::from_code(4), Some(LinkWidthMode::Count));
    assert_eq!(SizeMode::from_code(9), None);
    assert_eq!(NodeColorMode::from_code(8), None);
}
