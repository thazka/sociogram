use super::*;
use crate::links::nearest_link;

/// A small deterministic random source.
struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> f32 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((self.0 >> 40) as f32) / (1u64 << 24) as f32
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() * n as f32) as usize % n
    }
}

struct World {
    positions: Vec<[f32; 2]>,
    edges: Vec<[u32; 2]>,
    widths: Vec<f32>,
}

fn world(seed: u64, nodes: usize, links: usize, size: f32, local: bool) -> World {
    let mut r = Lcg(seed);
    let positions: Vec<[f32; 2]> = (0..nodes)
        .map(|_| [r.next() * size, r.next() * size])
        .collect();
    let edges = (0..links)
        .map(|_| {
            let a = r.below(nodes);
            // Some self-loops, and links to a node anywhere or near in the list.
            let b = if r.next() < 0.03 {
                a
            } else if local {
                (a + 1 + r.below(8)) % nodes
            } else {
                r.below(nodes)
            };
            [a as u32, b as u32]
        })
        .collect();
    let widths = (0..links).map(|_| 1.0 + r.next() * 11.0).collect();
    World {
        positions,
        edges,
        widths,
    }
}

fn slack(w: &World) -> Slack<'_> {
    Slack {
        widths: &w.widths,
        world_per_width: 0.5,
        max_width: w.widths.iter().copied().fold(0.0, f32::max),
    }
}

/// The index answers like the scan, for many points.
fn same_answers(w: &World, curve: Option<Curve>, max_cells: usize, queries: usize, seed: u64) {
    let index = LinkIndex::build_with(&w.positions, &w.edges, curve, max_cells).unwrap();
    let mut r = Lcg(seed);
    let (mut found, mut none) = (0, 0);
    for q in 0..queries {
        let size = 1000.0;
        let p = [
            r.next() * (size + 100.0) - 50.0,
            r.next() * (size + 100.0) - 50.0,
        ];
        let radius = 2.0 + r.next() * 12.0;
        for with_slack in [None, Some(slack(w))] {
            let scan = nearest_link(&w.positions, &w.edges, p, radius, with_slack, curve);
            let fast = index.nearest(&w.positions, &w.edges, p, radius, with_slack);
            assert_eq!(fast, scan, "query {q} at {p:?} radius {radius}");
            if scan.is_some() {
                found += 1;
            } else {
                none += 1;
            }
        }
    }
    assert!(
        found > 20 && none > 20,
        "a test that finds and misses: {found} {none}"
    );
}

#[test]
fn straight_links_are_found_exactly_as_the_scan_finds_them() {
    same_answers(
        &world(1, 400, 1500, 1000.0, true),
        None,
        MAX_CELLS_PER_LINK,
        800,
        11,
    );
}

#[test]
fn links_across_the_whole_picture_are_found_too() {
    same_answers(
        &world(2, 300, 900, 1000.0, false),
        None,
        MAX_CELLS_PER_LINK,
        800,
        12,
    );
}

#[test]
fn curved_links_are_found_exactly_as_the_scan_finds_them() {
    let curve = Curve {
        distance: 0.3,
        weight: 0.8,
        segments: 12,
    };
    same_answers(
        &world(3, 400, 1500, 1000.0, true),
        Some(curve),
        MAX_CELLS_PER_LINK,
        800,
        13,
    );
    same_answers(
        &world(4, 300, 900, 1000.0, false),
        Some(curve),
        MAX_CELLS_PER_LINK,
        800,
        14,
    );
}

#[test]
fn the_list_of_long_links_gives_the_same_answers() {
    // A limit of no cells sends every link to the list searched every time.
    let w = world(5, 300, 900, 1000.0, false);
    same_answers(&w, None, 0, 400, 15);
    let index = LinkIndex::build_with(&w.positions, &w.edges, None, 0).unwrap();
    let valid = w.edges.iter().filter(|e| e[0] != e[1]).count();
    assert_eq!(index.sizes(), (vec![0, 0, 0], valid));
}

#[test]
fn links_of_every_length_find_a_grid_to_live_in() {
    // Mostly short links, some of medium length, a few across the whole picture.
    let mut r = Lcg(8);
    let positions: Vec<[f32; 2]> = (0..4000)
        .map(|_| [r.next() * 1000.0, r.next() * 1000.0])
        .collect();
    let mut edges = Vec::new();
    for i in 0..4000u32 {
        edges.push([i, (i + 1) % 4000]);
    }
    let w = World {
        widths: vec![2.0; edges.len()],
        positions,
        edges,
    };
    // 4000 nodes on a line through the list are scattered: a grid of 8 cells per
    // link forces the long ones outward.
    for max_cells in [3, 6, 24] {
        same_answers(&w, None, max_cells, 300, 16);
    }
    let index = LinkIndex::build_with(&w.positions, &w.edges, None, 6).unwrap();
    let (grids, long) = index.sizes();
    assert!(
        grids.iter().filter(|&&n| n > 0).count() >= 2,
        "{grids:?} {long}"
    );
}

#[test]
fn equally_close_links_are_decided_like_the_scan_does() {
    // Two links on top of each other: the later one wins in both.
    let positions = vec![[0.0, 0.0], [100.0, 0.0], [0.0, 0.0], [100.0, 0.0]];
    let edges = vec![[0, 1], [2, 3], [3, 2]];
    let index = LinkIndex::build(&positions, &edges, None).unwrap();
    for p in [[50.0, 0.0], [50.0, 3.0], [10.0, -2.0]] {
        let scan = nearest_link(&positions, &edges, p, 6.0, None, None);
        assert_eq!(scan, Some(2));
        assert_eq!(index.nearest(&positions, &edges, p, 6.0, None), scan);
    }
}

#[test]
fn nothing_to_index_gives_none_and_bad_positions_are_skipped() {
    assert!(LinkIndex::build(&[], &[], None).is_none());
    assert!(
        LinkIndex::build(&[[0.0, 0.0]], &[[0, 0]], None).is_none(),
        "only a self-loop"
    );
    let positions = vec![
        [0.0, 0.0],
        [f32::NAN, 0.0],
        [100.0, 0.0],
        [f32::INFINITY, 5.0],
    ];
    let edges = vec![[0, 1], [0, 2], [2, 3], [0, 9]];
    let index = LinkIndex::build(&positions, &edges, None).unwrap();
    assert_eq!(
        index.nearest(&positions, &edges, [50.0, 1.0], 4.0, None),
        Some(1)
    );
    assert_eq!(
        index.nearest(&positions, &edges, [50.0, 1.0], 4.0, None),
        nearest_link(&positions, &edges, [50.0, 1.0], 4.0, None, None)
    );
}

#[test]
fn degenerate_layouts_do_not_break_the_grid() {
    // All on one line, all on one point, and tiny and huge sizes.
    for positions in [
        (0..50).map(|i| [i as f32, 0.0]).collect::<Vec<_>>(),
        (0..50).map(|_| [5.0, 5.0]).collect(),
        (0..50).map(|i| [i as f32 * 1e-4, 0.0]).collect(),
        (0..50).map(|i| [i as f32 * 1e7, i as f32 * 3e6]).collect(),
    ] {
        let edges: Vec<[u32; 2]> = (0..49).map(|i| [i, i + 1]).collect();
        let index = LinkIndex::build(&positions, &edges, None).unwrap();
        for k in [0usize, 10, 48] {
            let a = positions[k];
            let b = positions[k + 1];
            let p = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
            assert_eq!(
                index.nearest(&positions, &edges, p, 1.0, None),
                nearest_link(&positions, &edges, p, 1.0, None, None)
            );
        }
    }
}

#[test]
fn a_grid_knows_which_curve_it_was_built_for() {
    let positions = vec![[0.0, 0.0], [10.0, 0.0]];
    let edges = vec![[0, 1]];
    let curve = Curve {
        distance: 0.5,
        weight: 0.8,
        segments: 6,
    };
    let index = LinkIndex::build(&positions, &edges, Some(curve)).unwrap();
    assert!(index.is_for(Some(curve)));
    assert!(!index.is_for(None));
    assert!(!index.is_for(Some(Curve {
        segments: 7,
        ..curve
    })));
}

#[test]
fn the_grids_stay_small() {
    let w = world(6, 20_000, 60_000, 1000.0, true);
    let index = LinkIndex::build(&w.positions, &w.edges, None).unwrap();
    let (grids, long) = index.sizes();
    // Each link is in a few cells of one grid, or in the list.
    let entries: usize = grids.iter().sum();
    assert!(
        entries < w.edges.len() * 30,
        "{entries} entries, {long} long"
    );
    assert!(entries + long > 0);
}
