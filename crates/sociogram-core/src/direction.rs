//! Going from node to node with the arrow keys. A key press looks at every
//! node once, which is fast enough without an index.

/// The node to go to from `from` when looking along `dir`: the closest within
/// 45 degrees of it, where being off to the side counts as being further away.
/// So one of the four directions leads to every node that is somewhere else.
pub fn node_in_direction(positions: &[[f32; 2]], from: usize, dir: [f32; 2]) -> Option<usize> {
    let p = *positions.get(from)?;
    let length = dir[0].hypot(dir[1]);
    if !(length > 0.0 && length.is_finite()) {
        return None;
    }
    let (ux, uy) = (dir[0] / length, dir[1] / length);
    closest(positions, |q| {
        let (dx, dy) = (q[0] - p[0], q[1] - p[1]);
        let ahead = dx * ux + dy * uy;
        let aside = (dx * uy - dy * ux).abs();
        (ahead > 0.0 && aside <= ahead).then(|| ahead.hypot(aside) + 2.0 * aside)
    })
}

/// The node closest to a point, however far away.
pub fn closest_node(positions: &[[f32; 2]], p: [f32; 2]) -> Option<usize> {
    closest(positions, |q| Some((q[0] - p[0]).hypot(q[1] - p[1])))
}

/// The lowest cost, ties by lowest index. A cost that is no number is skipped.
fn closest(positions: &[[f32; 2]], cost: impl Fn(&[f32; 2]) -> Option<f32>) -> Option<usize> {
    let mut best = (f32::INFINITY, None);
    for (i, q) in positions.iter().enumerate() {
        if let Some(c) = cost(q) {
            if c < best.0 {
                best = (c, Some(i));
            }
        }
    }
    best.1
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    const RIGHT: [f32; 2] = [1.0, 0.0];

    #[test]
    fn goes_to_the_closest_node_in_each_direction() {
        let cross = [
            [0.0, 0.0],
            [5.0, 0.0],
            [9.0, 0.0],
            [-5.0, 0.0],
            [0.0, 5.0],
            [0.0, -5.0],
        ];
        assert_eq!(node_in_direction(&cross, 0, RIGHT), Some(1));
        assert_eq!(node_in_direction(&cross, 1, RIGHT), Some(2));
        assert_eq!(node_in_direction(&cross, 2, RIGHT), None);
        assert_eq!(node_in_direction(&cross, 0, [-3.0, 0.0]), Some(3));
        assert_eq!(node_in_direction(&cross, 0, [0.0, 1.0]), Some(4));
        assert_eq!(node_in_direction(&cross, 0, [0.0, -1.0]), Some(5));
    }

    #[test]
    fn prefers_straight_ahead_over_a_little_closer_to_the_side() {
        let nodes = [[0.0, 0.0], [6.0, 5.0], [10.0, 0.0]];
        assert_eq!(node_in_direction(&nodes, 0, RIGHT), Some(2));
    }

    #[test]
    fn some_direction_leads_to_every_other_place() {
        let mut rng = Rng::new(7);
        for _ in 0..500 {
            let nodes = [[0.0, 0.0], [rng.next_f32() - 0.5, rng.next_f32() - 0.5]];
            let found = [RIGHT, [-1.0, 0.0], [0.0, 1.0], [0.0, -1.0]]
                .iter()
                .any(|d| node_in_direction(&nodes, 0, *d) == Some(1));
            assert!(found, "{nodes:?}");
        }
        assert_eq!(
            node_in_direction(&[[0.0, 0.0], [3.0, 3.0]], 0, RIGHT),
            Some(1)
        );
    }

    #[test]
    fn bad_input_leads_nowhere() {
        let nodes = [[0.0, 0.0], [f32::NAN, 0.0], [0.0, 0.0]];
        assert_eq!(node_in_direction(&nodes, 0, RIGHT), None);
        assert_eq!(node_in_direction(&nodes, 9, RIGHT), None);
        assert_eq!(node_in_direction(&[[0.0; 2], [1.0; 2]], 0, [0.0; 2]), None);
        assert_eq!(
            node_in_direction(&[[0.0; 2], [1.0; 2]], 0, [f32::NAN, 1.0]),
            None
        );
    }

    #[test]
    fn finds_the_closest_node_and_the_first_of_equals() {
        let nodes = [[f32::NAN, 0.0], [4.0, 0.0], [2.0, 0.0], [-2.0, 0.0]];
        assert_eq!(closest_node(&nodes, [0.0, 0.0]), Some(2));
        assert_eq!(closest_node(&nodes, [1.0e6, 0.0]), Some(1));
        assert_eq!(closest_node(&[], [0.0, 0.0]), None);
    }
}
