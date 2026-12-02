use super::*;

fn camera() -> Camera {
    // 1 world unit = 1 pixel, world (0, 0) in the middle of a 200 x 100 view.
    Camera::new([200.0, 100.0])
}

fn request() -> LabelRequest<'static> {
    LabelRequest {
        top_n: 2,
        selected_max: 2,
        ..Default::default()
    }
}

fn ids(picks: &[LabelPick]) -> Vec<u32> {
    picks.iter().map(|p| p.index).collect()
}

fn line(n: usize) -> Vec<[f32; 2]> {
    (0..n).map(|i| [i as f32 * 10.0 - 40.0, 0.0]).collect()
}

#[test]
fn the_heaviest_nodes_come_first_and_ties_go_to_the_lower_index() {
    let positions = line(6);
    let weights = [1.0, 5.0, 5.0, 3.0, 9.0, 2.0];
    let picks = choose_labels(&positions, &weights, None, &camera(), &request());
    assert_eq!(ids(&picks), vec![4, 1]);
    // Node 4 is at world x = 0: the middle of the view, in pixels.
    assert_eq!((picks[0].x, picks[0].y), (100.0, 50.0));
    assert!(!picks[0].dimmed);
}

#[test]
fn equal_weights_are_decided_by_index() {
    let positions = line(6);
    let weights = [4.0; 6];
    let picks = choose_labels(&positions, &weights, None, &camera(), &request());
    assert_eq!(ids(&picks), vec![0, 1]);
}

#[test]
fn nodes_off_screen_or_without_a_position_are_never_chosen() {
    let positions = vec![
        [1000.0, 0.0],
        [f32::NAN, 0.0],
        [0.0, f32::INFINITY],
        [0.0, 0.0],
    ];
    let weights = [100.0, 100.0, 100.0, 1.0];
    let picks = choose_labels(&positions, &weights, None, &camera(), &request());
    assert_eq!(ids(&picks), vec![3]);
}

#[test]
fn forced_nodes_come_first_in_their_own_order_without_duplicates() {
    let positions = line(6);
    let weights = [1.0, 5.0, 5.0, 3.0, 9.0, 2.0];
    let forced = [0, 4, 99, 0];
    let req = LabelRequest {
        forced: &forced,
        ..request()
    };
    let picks = choose_labels(&positions, &weights, None, &camera(), &req);
    assert_eq!(ids(&picks), vec![0, 4, 1]);
}

#[test]
fn a_forced_node_that_is_off_screen_is_skipped() {
    let positions = vec![[5000.0, 0.0], [0.0, 0.0]];
    let forced = [0];
    let req = LabelRequest {
        forced: &forced,
        ..Default::default()
    };
    assert!(choose_labels(&positions, &[1.0, 1.0], None, &camera(), &req).is_empty());
}

#[test]
fn zero_counts_give_no_labels() {
    let positions = line(4);
    let picks = choose_labels(
        &positions,
        &[1.0; 4],
        None,
        &camera(),
        &LabelRequest::default(),
    );
    assert!(picks.is_empty());
}

#[test]
fn nan_weights_sort_last() {
    let positions = line(3);
    let weights = [f32::NAN, 0.5, f32::NAN];
    let req = LabelRequest {
        top_n: 3,
        ..Default::default()
    };
    let picks = choose_labels(&positions, &weights, None, &camera(), &req);
    assert_eq!(ids(&picks), vec![1, 0, 2]);
}

#[test]
fn dynamic_labels_spread_over_the_screen() {
    // Two crowds, far apart. Top 1 takes the heaviest; the dynamic ones add the
    // heaviest of other cells instead of the next nodes of the same crowd.
    let mut positions = Vec::new();
    let mut weights = Vec::new();
    for i in 0..5 {
        positions.push([-90.0 + i as f32, 0.0]);
        weights.push(10.0 - i as f32);
    }
    for i in 0..5 {
        positions.push([90.0, 40.0]);
        weights.push(1.0 + i as f32 * 0.1);
    }
    let req = LabelRequest {
        top_n: 1,
        dynamic_count: 4,
        ..Default::default()
    };
    let picks = choose_labels(&positions, &weights, None, &camera(), &req);
    let chosen = ids(&picks);
    assert_eq!(chosen[0], 0);
    assert!(
        chosen.contains(&9),
        "the other crowd is labelled: {chosen:?}"
    );
    assert!(chosen.len() <= 5);
}

#[test]
fn a_selection_labels_the_selected_nodes_first_and_dims_the_rest() {
    let positions = line(6);
    let weights = [1.0, 5.0, 5.0, 3.0, 9.0, 2.0];
    let selected = [true, false, false, true, false, true];
    let req = LabelRequest {
        show_unselected: true,
        ..request()
    };
    let picks = choose_labels(&positions, &weights, Some(&selected), &camera(), &req);
    assert_eq!(ids(&picks), vec![3, 5, 4, 1]);
    assert_eq!(
        picks.iter().map(|p| p.dimmed).collect::<Vec<_>>(),
        vec![false, false, true, true]
    );
}

#[test]
fn selected_labels_have_their_own_limit() {
    let positions = line(6);
    let weights = [1.0, 5.0, 5.0, 3.0, 9.0, 2.0];
    let selected = [true; 6];
    let req = LabelRequest {
        top_n: 1,
        selected_max: 3,
        show_unselected: true,
        ..Default::default()
    };
    let picks = choose_labels(&positions, &weights, Some(&selected), &camera(), &req);
    assert_eq!(ids(&picks), vec![4, 1, 2]);
    assert!(picks.iter().all(|p| !p.dimmed));
}

#[test]
fn without_show_unselected_only_selected_and_forced_nodes_are_labelled() {
    let positions = line(4);
    let weights = [1.0, 2.0, 3.0, 4.0];
    let selected = [true, false, false, false];
    let forced = [3];
    let req = LabelRequest {
        forced: &forced,
        show_unselected: false,
        ..request()
    };
    let picks = choose_labels(&positions, &weights, Some(&selected), &camera(), &req);
    assert_eq!(ids(&picks), vec![3, 0]);
    assert!(
        picks[0].dimmed,
        "a forced node outside the selection is dimmed"
    );
}

#[test]
fn an_empty_selection_dims_everything() {
    let positions = line(3);
    let weights = [1.0, 2.0, 3.0];
    let selected = [false; 3];
    let req = LabelRequest {
        show_unselected: true,
        ..request()
    };
    let picks = choose_labels(&positions, &weights, Some(&selected), &camera(), &req);
    assert_eq!(ids(&picks), vec![2, 1]);
    assert!(picks.iter().all(|p| p.dimmed));
}

#[test]
fn mismatched_lengths_use_the_shorter_one() {
    let positions = line(5);
    let weights = [1.0, 2.0];
    let req = LabelRequest {
        top_n: 10,
        ..Default::default()
    };
    let picks = choose_labels(&positions, &weights, None, &camera(), &req);
    assert_eq!(ids(&picks), vec![1, 0]);
}
