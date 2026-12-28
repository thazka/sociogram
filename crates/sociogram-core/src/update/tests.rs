use super::*;

const PATH: [[u32; 2]; 3] = [[0, 1], [1, 2], [2, 3]];

#[test]
fn removing_a_node_removes_its_links_and_closes_the_gaps() {
    let change = GraphChange {
        remove_nodes: &[1, 1],
        ..Default::default()
    };
    let plan = plan_change(4, &PATH, &change).unwrap();
    assert_eq!(plan.node_map, [0, REMOVED, 1, 2]);
    assert_eq!(plan.edge_map, [REMOVED, REMOVED, 0]);
    assert_eq!(plan.edges, [[1, 2]]);
    assert_eq!((plan.node_count, plan.kept_edges), (3, 1));
}

#[test]
fn added_links_use_the_indices_from_before_the_change() {
    // Node 0 goes; the two added nodes are 4 and 5.
    let change = GraphChange {
        add_nodes: 2,
        add_edges: &[[3, 4], [4, 5]],
        remove_nodes: &[0],
        remove_edges: &[2],
    };
    let plan = plan_change(4, &PATH, &change).unwrap();
    assert_eq!(plan.node_count, 5);
    assert_eq!(plan.edges, [[0, 1], [2, 3], [3, 4]]);
    assert_eq!(plan.edge_map, [REMOVED, 0, REMOVED]);
    assert_eq!(plan.kept_edges, 1);
}

#[test]
fn bad_input_is_an_error() {
    let err = |change: GraphChange| plan_change(4, &PATH, &change).unwrap_err();
    let base = GraphChange::default();
    assert!(matches!(
        err(GraphChange {
            remove_nodes: &[4],
            ..base.clone()
        }),
        ChangeError::NodeOutOfRange { index: 4, len: 4 }
    ));
    assert!(matches!(
        err(GraphChange {
            remove_edges: &[3],
            ..base.clone()
        }),
        ChangeError::EdgeOutOfRange { index: 3, len: 3 }
    ));
    assert!(matches!(
        err(GraphChange {
            add_nodes: 1,
            add_edges: &[[0, 5]],
            ..base.clone()
        }),
        ChangeError::NodeOutOfRange { index: 5, len: 5 }
    ));
    assert!(matches!(
        err(GraphChange {
            add_edges: &[[0, 2]],
            remove_nodes: &[2],
            ..base.clone()
        }),
        ChangeError::LinkToRemovedNode { link: 0, node: 2 }
    ));
    assert!(matches!(
        err(GraphChange {
            add_nodes: usize::MAX,
            ..base
        }),
        ChangeError::TooLarge
    ));
}

#[test]
fn values_move_with_their_items() {
    let map = [0, REMOVED, 1, 2];
    assert_eq!(
        carry(&[10, 11, 12, 13], &map, 5, |i| i * 100),
        [10, 12, 13, 300, 400]
    );
    assert_eq!(kept_runs(&map), [(0, 0, 1), (2, 1, 2)]);
    assert!(kept_runs(&[REMOVED]).is_empty());
}

#[test]
fn added_nodes_start_near_their_neighbours_and_apart() {
    let mut p = vec![[0.0, 0.0], [100.0, 0.0], [0.0; 2], [0.0; 2], [0.0; 2]];
    // 2 joins the two old nodes, 3 hangs on 2, 4 has no link.
    let edges = [[2, 0], [1, 2], [3, 2], [4, 4]];
    place_added(&mut p, 2, &edges, 2.0);
    let near = |a: [f32; 2], b: [f32; 2]| (a[0] - b[0]).hypot(a[1] - b[1]) <= 2.001;
    assert!(near(p[2], [50.0, 0.0]), "{:?}", p[2]);
    assert!(near(p[3], p[2]), "{:?}", p[3]);
    assert!(near(p[4], [50.0, 0.0]), "{:?}", p[4]);
    assert!(p[2] != p[3] && p[2] != p[4]);
}

#[test]
fn random_changes_match_a_plain_model() {
    let mut rng = crate::rng::Rng::new(7);
    let mut pick = |n: usize| ((rng.next_f32() * n as f32) as usize).min(n - 1) as u32;
    for round in 0..300 {
        let n = 1 + pick(12) as usize;
        let edges: Vec<[u32; 2]> = (0..pick(20)).map(|_| [pick(n), pick(n)]).collect();
        let remove_nodes: Vec<u32> = (0..pick(4)).map(|_| pick(n)).collect();
        let remove_edges: Vec<u32> = if edges.is_empty() {
            vec![]
        } else {
            (0..pick(4)).map(|_| pick(edges.len())).collect()
        };
        let change = GraphChange {
            add_nodes: round % 3,
            add_edges: &[],
            remove_nodes: &remove_nodes,
            remove_edges: &remove_edges,
        };
        let plan = plan_change(n, &edges, &change).unwrap();
        // The model: names survive, links are pairs of names.
        let names: Vec<u32> = (0..n as u32)
            .filter(|i| !remove_nodes.contains(i))
            .collect();
        let expected: Vec<[u32; 2]> = edges
            .iter()
            .enumerate()
            .filter(|(i, e)| {
                !remove_edges.contains(&(*i as u32))
                    && e.iter().all(|node| !remove_nodes.contains(node))
            })
            .map(|(_, e)| *e)
            .collect();
        let got: Vec<[u32; 2]> = plan
            .edges
            .iter()
            .map(|e| [names[e[0] as usize], names[e[1] as usize]])
            .collect();
        assert_eq!(got, expected, "round {round}");
        assert_eq!(plan.node_count, names.len() + round % 3);
    }
}

#[test]
fn added_nodes_in_space_start_near_their_neighbours_and_apart() {
    let mut p = vec![[0.0; 3]; 60];
    p[1] = [100.0, 0.0, 40.0];
    let edges: Vec<[u32; 2]> = (2..60).flat_map(|i| [[i, 0], [1, i]]).collect();
    place_added3(&mut p, 2, &edges, 2.0);
    let gap = |a: [f32; 3], b: [f32; 3]| (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f32>().sqrt();
    for i in 2..60 {
        assert!(gap(p[i], [50.0, 0.0, 20.0]) <= 2.001, "{:?}", p[i]);
        assert!((2..i).all(|j| gap(p[i], p[j]) > 0.01), "{i}");
    }
    // They go to all sides, also along z.
    for k in 0..3 {
        let from_middle = |i: usize| p[i][k] - [50.0, 0.0, 20.0][k];
        assert!((2..60).any(|i| from_middle(i) > 0.8) && (2..60).any(|i| from_middle(i) < -0.8));
    }
}
