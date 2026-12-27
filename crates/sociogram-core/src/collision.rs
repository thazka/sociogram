//! What the layouts on the GPU and the CPU share about collision: overlapping
//! nodes push each other apart, and finding them takes grids whose cells are as
//! wide as the nodes in them.

use crate::grid_layout::ConfigError;

/// Largest collision strength accepted.
pub const MAX_COLLISION_STRENGTH: f32 = 1.0;
/// Most grids for nodes of different sizes; the same as in `collide.wgsl`.
pub const MAX_TIERS: usize = 4;
/// Cells per side of a grid. More would cost more to count than they save.
const SIDES: std::ops::RangeInclusive<u32> = 16..=512;
/// The friction collision assumes at least (without any, a push would never stop).
pub const MIN_FRICTION: f32 = 0.05;

/// Check the collision settings for a graph of `nodes` nodes. `Ok(false)`:
/// they are fine, but push nothing.
pub fn check_collision(nodes: usize, radii: &[f32], strength: f32) -> Result<bool, ConfigError> {
    let bad = |message: String| Err(ConfigError(message));
    if !strength.is_finite() || !(0.0..=MAX_COLLISION_STRENGTH).contains(&strength) {
        return bad(format!(
            "collision strength must be from 0 to {MAX_COLLISION_STRENGTH}"
        ));
    }
    if !radii.is_empty() && radii.len() != nodes {
        return bad(format!(
            "collision needs one radius per node ({nodes} expected, got {})",
            radii.len()
        ));
    }
    if radii.iter().any(|r| !r.is_finite() || *r < 0.0) {
        return bad("collision radii must be finite numbers of at least 0".into());
    }
    Ok(strength > 0.0 && radii.iter().any(|&r| r > 0.0))
}

/// The grid for the nodes up to one size.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Tier {
    /// The largest radius in it, and the side of a cell in world units.
    pub widest: f32,
    pub cell: f32,
    /// Cells per side (a power of two), and its first cell in the list of all.
    pub side: u32,
    pub first: u32,
}

/// The nodes of one grid: how many, and the largest radius among them.
#[derive(Debug, Clone, Copy, Default)]
struct SizeGroup {
    count: u32,
    widest: f32,
}

/// Which nodes share a grid, smallest first. How far a node has to search
/// depends on the largest one it could touch, so a few huge nodes in the only
/// grid make everyone search far. But nodes come to rest best when all their
/// contacts are visited in the order of their places, which takes a single
/// grid. So: the fewest grids that keep the search under `enough_work` (looks at
/// another node, by all nodes together), or those with the least work when none do.
fn size_groups(radii: &[f32], enough_work: f64) -> Vec<SizeGroup> {
    let widest = radii.iter().copied().fold(0.0, f32::max);
    let mut quarters = [SizeGroup::default(); MAX_TIERS];
    let (mut sum, mut squares) = (0.0, 0.0);
    for &r in radii {
        // The last quarter is for more than 1/4 of the widest, the one before for more than 1/16...
        let below = (1..MAX_TIERS).take_while(|k| r <= widest / 4f32.powi(*k as i32));
        let group = &mut quarters[MAX_TIERS - 1 - below.count()];
        group.count += 1;
        group.widest = group.widest.max(r);
        sum += f64::from(r);
        squares += f64::from(r) * f64::from(r);
    }
    // A node of radius r searches a square of side 2r + 3w in a grid whose widest
    // is w. Nodes that no longer overlap fill about the sum of their (2r)^2, so
    // this is how many nodes all of them look at together.
    let nodes = radii.len() as f64;
    let work = |groups: &[SizeGroup]| -> f64 {
        let looked_at = groups.iter().map(|g| {
            let w = f64::from(g.widest);
            f64::from(g.count) * (4.0 * squares + 12.0 * w * sum + 9.0 * nodes * w * w)
        });
        (looked_at.sum::<f64>() / (4.0 * squares)).max(enough_work)
    };
    // Every way to join neighbouring quarters: bit k set cuts after quarter k.
    let ways = (0..1u32 << (MAX_TIERS - 1)).map(|cuts| {
        let mut groups = vec![quarters[0]];
        for (k, next) in quarters[1..].iter().enumerate() {
            match groups.last_mut() {
                Some(last) if cuts >> k & 1 == 0 => {
                    last.count += next.count;
                    last.widest = last.widest.max(next.widest);
                }
                _ => groups.push(*next),
            }
        }
        groups.retain(|g| g.count > 0);
        groups
    });
    ways.min_by(|a, b| work(a).total_cmp(&work(b)).then(a.len().cmp(&b.len())))
        .unwrap_or_default()
}

/// Grids for these radii (not all 0), smallest first, and their number of cells.
/// `enough_work`: how often nodes may look at each other in a step before more
/// grids are worth it.
pub fn tiers_for(radii: &[f32], space_half: f32, enough_work: f64) -> (Vec<Tier>, u32) {
    let mut first = 0;
    let tiers = size_groups(radii, enough_work).into_iter().map(|group| {
        // One to four cells per node.
        let side = 1 << (4 * u64::from(group.count)).ilog2().div_euclid(2);
        let side = side.clamp(*SIDES.start(), *SIDES.end());
        let tier = Tier {
            widest: group.widest,
            // Not so small that cell numbers lose precision.
            cell: group.widest.max(space_half / (1 << 20) as f32),
            side,
            first,
        };
        first += side * side;
        tier
    });
    (tiers.collect(), first)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn widths(radii: &[f32]) -> Vec<f32> {
        let (tiers, _) = tiers_for(radii, 1000.0, 8e6);
        tiers.iter().map(|t| t.widest).collect()
    }

    /// `count` nodes, one in `every` of them of radius `large` and the rest `small`.
    fn sizes(count: usize, every: usize, small: f32, large: f32) -> Vec<f32> {
        let one = |i| if i % every == 7 { large } else { small };
        (0..count).map(one).collect()
    }

    #[test]
    fn a_few_huge_nodes_do_not_widen_the_search_among_many_others() {
        assert_eq!(widths(&vec![4.0; 100_000]), [4.0]);
        let radii = sizes(100_000, 100_000, 4.0, 200.0);
        assert_eq!(widths(&radii), [4.0, 200.0]);
        let (tiers, _) = tiers_for(&radii, 1000.0, 8e6);
        assert_eq!(tiers[0].cell, 4.0);
        assert_eq!(widths(&sizes(100_000, 10_000, 4.0, 60.0)), [4.0, 60.0]);
    }

    #[test]
    fn nodes_share_one_grid_while_the_search_is_cheap() {
        assert_eq!(widths(&sizes(1000, 1000, 4.0, 200.0)), [200.0]);
        // Sizes from 1 to 30, many of each: the large ones fill most of the space.
        let mixed: Vec<f32> = (0..100_000).map(|i| 1.0 + (i % 30) as f32).collect();
        assert_eq!(widths(&mixed), [30.0]);
    }

    #[test]
    fn every_step_in_size_can_get_a_grid_and_none_is_empty() {
        let mut radii = vec![0.1; 1_000_000];
        radii[..1000].fill(1.0);
        radii[..100].fill(10.0);
        radii[0] = 40.0;
        assert_eq!(widths(&radii).first(), Some(&0.1));
        assert_eq!(widths(&radii).last(), Some(&40.0));
        for radii in [radii, vec![0.0, 3.0], vec![2.0]] {
            let (tiers, cells) = tiers_for(&radii, 1000.0, 8e6);
            assert!(tiers.len() <= MAX_TIERS && tiers.iter().all(|t| t.side >= 16));
            assert!(tiers.windows(2).all(|t| t[0].widest < t[1].widest));
            assert_eq!(cells, tiers.iter().map(|t| t.side * t.side).sum::<u32>());
        }
    }

    #[test]
    fn grids_follow_each_other_and_grow_with_their_nodes() {
        let (tiers, cells) = tiers_for(&sizes(100_000, 100, 1.0, 60.0), 1000.0, 8e6);
        assert_eq!([tiers[0].side, tiers[1].side], [512, 32]);
        assert_eq!([tiers[0].first, tiers[1].first], [0, 512 * 512]);
        assert_eq!(cells, 512 * 512 + 32 * 32);
        let (few, _) = tiers_for(&[1.0], 1000.0, 8e6);
        assert_eq!(few[0].side, 16);
        let (many, _) = tiers_for(&vec![1.0; 500_000], 1000.0, 8e6);
        assert_eq!(many[0].side, 512);
    }

    #[test]
    fn cells_are_never_too_small_to_number() {
        let (tiers, _) = tiers_for(&[1e-9, 1e-9], 32_768.0, 8e6);
        assert!(32_768.0 / tiers[0].cell <= (1 << 20) as f32);
    }
}
