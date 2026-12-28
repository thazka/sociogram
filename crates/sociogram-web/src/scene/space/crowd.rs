//! Keeping links from hiding the graph. In space many links lie in front of the
//! nodes; drawn as strong as in the plane, those of a large graph add up to a
//! fog. So they are drawn the fainter, the more of them there are on each spot.

/// Links looked at for the estimate.
const SAMPLE: usize = 4_096;
/// How many links may lie on each other on average before they get fainter.
const LAYERS: f64 = 1.0;
/// They never get fainter than this.
const LEAST: f64 = 0.04;

/// Multiplier for the alpha of links: 1 for few links. `nodes` is where the
/// nodes are on screen, in pixels from the middle; links longer than `longest`
/// (unless that is 0) are not drawn.
pub(super) fn link_opacity(
    nodes: &[[f32; 2]],
    edges: &[[u32; 2]],
    viewport: [f32; 2],
    longest: f32,
) -> f32 {
    let visible = |p: &[f32; 2]| (0..2).all(|k| p[k].abs() <= viewport[k] * 0.5);
    let step = edges.len().div_ceil(SAMPLE).max(1);
    let (mut drawn, mut length) = (0.0f64, 0.0f64);
    // Middle and spread of the links, which say how much room they take.
    let (mut sum, mut squares) = ([0.0f64; 2], [0.0f64; 2]);
    for &[a, b] in edges.iter().step_by(step) {
        let (Some(a), Some(b)) = (nodes.get(a as usize), nodes.get(b as usize)) else {
            continue;
        };
        let middle = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        let long = (a[0] - b[0]).hypot(a[1] - b[1]);
        if !visible(&middle) || (longest > 0.0 && long > longest) {
            continue;
        }
        drawn += 1.0;
        length += f64::from(long);
        for k in 0..2 {
            let v = f64::from(middle[k]);
            sum[k] += v;
            squares[k] += v * v;
        }
    }
    if drawn == 0.0 {
        return 1.0;
    }
    let spread = |k: usize| {
        (squares[k] / drawn - (sum[k] / drawn).powi(2))
            .max(1.0)
            .sqrt()
    };
    let screen = f64::from(viewport[0]) * f64::from(viewport[1]);
    let room = (std::f64::consts::PI * 4.0 * spread(0) * spread(1)).min(screen);
    let layers = length * step as f64 / room;
    (LAYERS / layers.max(1e-9)).clamp(LEAST, 1.0) as f32
}

#[cfg(test)]
mod tests {
    use super::*;
    use sociogram_core::rng::Rng;

    fn crowd(links: u32, size: f32) -> (Vec<[f32; 2]>, Vec<[u32; 2]>) {
        let mut rng = Rng::new(2);
        let mut at = || (rng.next_f32() - 0.5) * size;
        let nodes = (0..links).flat_map(|_| {
            let (x, y) = (at(), at());
            [[x, y], [x + 20.0, y]]
        });
        let edges = (0..links).map(|i| [2 * i, 2 * i + 1]);
        (nodes.collect(), edges.collect())
    }

    #[test]
    fn few_links_keep_their_strength_and_many_share_it() {
        let opacity = |links, size| {
            let (nodes, edges) = crowd(links, size);
            link_opacity(&nodes, &edges, [1000.0, 1000.0], 0.0)
        };
        assert_eq!(opacity(100, 600.0), 1.0);
        let (some, more) = (opacity(100_000, 600.0), opacity(200_000, 600.0));
        assert!(
            some < 0.5 && (more * 2.0 / some - 1.0).abs() < 0.1,
            "{some} {more}"
        );
        // The same links on more room, as when zooming in, are clearer again.
        assert!(opacity(100_000, 900.0) > some * 1.5);
        assert_eq!(opacity(20_000_000 / 10, 300.0), LEAST as f32);
    }

    #[test]
    fn what_is_not_drawn_does_not_count() {
        let (mut nodes, edges) = crowd(100_000, 600.0);
        assert_eq!(link_opacity(&nodes, &edges, [1000.0; 2], 10.0), 1.0);
        nodes.iter_mut().for_each(|p| p[0] += 5_000.0);
        assert_eq!(link_opacity(&nodes, &edges, [1000.0; 2], 0.0), 1.0);
        nodes.fill([f32::NAN; 2]);
        assert_eq!(link_opacity(&nodes, &edges, [1000.0; 2], 0.0), 1.0);
        assert_eq!(link_opacity(&[], &[], [1000.0; 2], 0.0), 1.0);
    }
}
