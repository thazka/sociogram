//! Which discs on screen are hidden by others in front of them: the nodes of a
//! graph in space whose labels would name something that is not to be seen.

/// A node as it is on screen, in pixels from the middle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Disc {
    pub at: [f32; 2],
    pub radius: f32,
    /// How far away its front is; the smaller one hides the other.
    pub front: f32,
}

/// Side of the cells that discs are looked up in, in pixels.
const CELL: f32 = 24.0;
/// A disc counts as hidden when its middle and four points this far out (in
/// radii) are: then hardly anything is left to see, however many hide it.
const OUT: f32 = 0.6;
const POINTS: [[f32; 2]; 5] = [[0.0, 0.0], [OUT, 0.0], [-OUT, 0.0], [0.0, OUT], [0.0, -OUT]];
const ALL: u8 = (1 << POINTS.len()) - 1;

/// For each of `discs` whether the `others` hide it. Those may include the disc
/// itself. Discs whose middle is not on a screen of this size are never hidden.
pub fn covered(
    discs: &[Disc],
    others: impl Iterator<Item = Disc>,
    viewport: [f32; 2],
) -> Vec<bool> {
    let half = viewport.map(|side| side * 0.5);
    let columns = (viewport[0] / CELL) as usize + 1;
    let rows = (viewport[1] / CELL) as usize + 1;
    // The first and last cell that a stretch of the screen touches, along an axis.
    let cells = |at: f32, reach: f32, half: f32, count: usize| {
        let cell = |v: f32| (((v + half) / CELL).max(0.0) as usize).min(count - 1);
        (cell(at - reach), cell(at + reach))
    };
    let around = |d: &Disc, reach: f32| {
        let (left, right) = cells(d.at[0], reach, half[0], columns);
        let (top, bottom) = cells(d.at[1], reach, half[1], rows);
        (top..=bottom).flat_map(move |y| y * columns + left..=y * columns + right)
    };
    let mut near: Vec<Vec<u32>> = vec![Vec::new(); columns * rows];
    let mut hidden = vec![0u8; discs.len()];
    let mut furthest = f32::NEG_INFINITY;
    for (i, d) in discs.iter().enumerate() {
        if (0..2).all(|k| d.at[k].abs() <= half[k]) {
            furthest = furthest.max(d.front);
            for cell in around(d, d.radius * OUT) {
                near[cell].push(i as u32);
            }
        }
    }
    for o in others {
        // What is not a number is not less than anything, so it is left out.
        let on_screen = o.at[0].abs() <= half[0] + o.radius && o.at[1].abs() <= half[1] + o.radius;
        let before_any = o.front < furthest;
        if !(on_screen && before_any) {
            continue;
        }
        for cell in around(&o, o.radius) {
            for &i in &near[cell] {
                let d = &discs[i as usize];
                let apart = [d.at[0] - o.at[0], d.at[1] - o.at[1]];
                let reach = o.radius + d.radius * OUT;
                let beside = apart[0] * apart[0] + apart[1] * apart[1] >= reach * reach;
                if beside || o.front >= d.front || hidden[i as usize] == ALL {
                    continue;
                }
                for (bit, p) in POINTS.iter().enumerate() {
                    let gap = [0, 1].map(|k| apart[k] + p[k] * d.radius);
                    if gap[0] * gap[0] + gap[1] * gap[1] < o.radius * o.radius {
                        hidden[i as usize] |= 1 << bit;
                    }
                }
            }
        }
    }
    hidden.into_iter().map(|points| points == ALL).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    const SCREEN: [f32; 2] = [800.0, 600.0];

    fn disc(x: f32, y: f32, radius: f32, front: f32) -> Disc {
        Disc {
            at: [x, y],
            radius,
            front,
        }
    }

    fn hides(d: Disc, others: &[Disc]) -> bool {
        covered(&[d], others.iter().copied(), SCREEN)[0]
    }

    #[test]
    fn a_disc_is_hidden_by_a_nearer_one_over_it() {
        let d = disc(100.0, 50.0, 10.0, 20.0);
        assert!(hides(d, &[disc(102.0, 49.0, 10.0, 10.0)]));
        assert!(!hides(d, &[disc(102.0, 49.0, 10.0, 30.0)]), "behind it");
        assert!(!hides(d, &[d]), "itself");
        assert!(!hides(d, &[disc(112.0, 50.0, 10.0, 10.0)]), "beside it");
        assert!(
            !hides(d, &[disc(100.0, 50.0, 3.0, 10.0)]),
            "small before it"
        );
        let nan = f32::NAN;
        assert!(!hides(d, &[disc(nan, nan, 10.0, 10.0)]));
        assert!(!hides(d, &[disc(100.0, 50.0, 10.0, nan)]));
        assert!(!hides(disc(nan, nan, 10.0, 20.0), &[d]));
    }

    #[test]
    fn several_hide_a_disc_together() {
        let d = disc(0.0, 0.0, 20.0, 20.0);
        let halves = [disc(-12.0, 0.0, 18.0, 5.0), disc(12.0, 0.0, 18.0, 6.0)];
        assert!(!hides(d, &halves[..1]) && !hides(d, &halves[1..]));
        assert!(hides(d, &halves));
        // Also when one of them is in other cells than its middle.
        let d = disc(-15.0, 0.0, 40.0, 20.0);
        let two = [disc(0.0, 0.0, 35.0, 5.0), disc(-39.0, 0.0, 20.0, 5.0)];
        assert!(!hides(d, &two[..1]) && hides(d, &two));
    }

    /// Large discs reach over many cells, and from outside the screen.
    #[test]
    fn it_finds_what_a_plain_search_finds() {
        let mut rng = Rng::new(5);
        let mut some = |n: usize, spread: f32, size: f32| -> Vec<Disc> {
            let mut r = |by: f32| rng.next_f32() * by;
            let all = (0..n).map(|_| {
                let at = [0; 2].map(|_| r(spread) - spread * 0.5);
                disc(at[0], at[1], 1.0 + r(size), r(100.0))
            });
            all.collect()
        };
        for (size, many) in [(30.0f32, 3_000), (90.0, 300), (700.0, 30)] {
            let discs = some(300, 1_000.0, size.min(150.0));
            let others = some(many, 1_800.0, size);
            let got = covered(&discs, others.iter().copied(), SCREEN);
            let expected: Vec<bool> = discs
                .iter()
                .map(|d| {
                    let there = d.at[0].abs() <= 400.0 && d.at[1].abs() <= 300.0;
                    let over = |p: &[f32; 2]| {
                        let q = [0, 1].map(|k| d.at[k] + p[k] * d.radius);
                        others.iter().any(|o| {
                            o.front < d.front && (q[0] - o.at[0]).hypot(q[1] - o.at[1]) < o.radius
                        })
                    };
                    there && POINTS.iter().all(over)
                })
                .collect();
            assert_eq!(got, expected, "{size}");
            let count = got.iter().filter(|&&h| h).count();
            assert!(count > 0 && count < 300, "{size}: {count}");
        }
    }
}
