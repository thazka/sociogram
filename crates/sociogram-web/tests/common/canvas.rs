//! A host for a scene without a GPU: draws its pictures by the rules of a 2D
//! canvas, so that they can be compared with those of the GPU.

use super::{H, W};
use sociogram_core::shapes::IMAGE_CELL;
use sociogram_web::{Items, Picture, Scene};
use std::collections::BTreeMap;

pub const CIRCLE: u32 = 0;
pub const LINE: u32 = 1;
pub const POLYGON: u32 = 2;
pub const IMAGE: u32 = 3;
pub const STAMP: u32 = 4;
const STAMPS_SIDE: usize = 2048;
/// The tests need few stamps: only the upper part of that sheet.
const STAMPS_HEIGHT: usize = 256;
/// Every pixel is looked at in this many places along each side.
const SAMPLES: usize = 5;

/// Items that are drawn at once.
#[derive(Debug, Clone, PartialEq)]
pub struct Group {
    pub kind: u32,
    pub width: f32,
    pub color: [f32; 4],
    /// Without the number of points of a line or polygon.
    pub items: Vec<Vec<f32>>,
}

/// Read the lists of a picture. They have to go up exactly.
pub fn groups(list: &Items) -> Vec<Group> {
    let mut values = list.values.iter().copied();
    let mut out = Vec::new();
    for run in list.runs.chunks(8) {
        let (kind, mut left, together) = (run[0] as u32, run[1] as usize, run[2] as usize);
        assert!(left > 0 && together > 0, "{run:?}");
        while left > 0 {
            let now = left.min(together);
            left -= now;
            let mut item = || {
                let count = match kind {
                    CIRCLE => 3,
                    LINE | POLYGON => 2 * values.next().unwrap() as usize,
                    IMAGE => 4,
                    STAMP => 6,
                    other => panic!("kind {other}"),
                };
                let item: Vec<f32> = values.by_ref().take(count).collect();
                assert_eq!(item.len(), count);
                assert!(item.iter().all(|v| v.is_finite()), "{item:?}");
                item
            };
            out.push(Group {
                kind,
                width: run[3],
                color: [run[4], run[5], run[6], run[7]],
                items: (0..now).map(|_| item()).collect(),
            });
        }
    }
    assert_eq!(values.next(), None);
    out
}

pub fn of_kind(p: &Picture, kind: u32) -> Vec<Group> {
    let all = groups(&p.items).into_iter();
    all.filter(|g| g.kind == kind).collect()
}

/// Straight, premultiplied colours.
struct Surface {
    width: usize,
    px: Vec<[f32; 4]>,
}

/// The browser side: the two sheets that pictures copy from.
#[derive(Default)]
pub struct Host {
    images: Option<Surface>,
    stamps: Option<Surface>,
}

impl Host {
    /// What is on screen after the next frame, row by row.
    pub fn frame(&mut self, s: &mut Scene) -> Vec<[f32; 3]> {
        s.advance();
        let picture = s.picture_on_screen().unwrap();
        self.paint(s, &picture, W as usize, H as usize)
    }

    pub fn paint(&mut self, s: &mut Scene, p: &Picture, w: usize, h: usize) -> Vec<[f32; 3]> {
        if let Some(new) = s.take_new_images() {
            let cell = IMAGE_CELL as usize;
            if let Some(cells) = new.cells {
                self.images = Some(Surface::new(cells as usize * cell, cells as usize * cell));
            }
            let sheet = self.images.as_mut().expect("a sheet comes first");
            let across = sheet.width / cell;
            for (rgba, &slot) in new.rgba.chunks(cell * cell * 4).zip(&new.slots) {
                let (x0, y0) = (slot as usize % across * cell, slot as usize / across * cell);
                for (i, c) in rgba.chunks(4).enumerate() {
                    let [r, g, b, a] = [0, 1, 2, 3].map(|k| f32::from(c[k]) / 255.0);
                    sheet.px[(y0 + i / cell) * sheet.width + x0 + i % cell] =
                        [r * a, g * a, b * a, a];
                }
            }
        }
        if p.new_stamps || self.stamps.is_none() {
            self.stamps = Some(Surface::new(STAMPS_SIDE, STAMPS_HEIGHT));
        }
        self.stamps.as_mut().unwrap().draw(&p.stamps, None, None);
        let mut out = Surface::new(w, h);
        out.px.fill(p.background);
        out.draw(&p.items, self.images.as_ref(), self.stamps.as_ref());
        out.px.iter().map(|&[r, g, b, _]| [r, g, b]).collect()
    }
}

impl Surface {
    fn new(width: usize, height: usize) -> Self {
        Surface {
            width,
            px: vec![[0.0; 4]; width * height],
        }
    }

    fn draw(&mut self, list: &Items, images: Option<&Surface>, stamps: Option<&Surface>) {
        for group in groups(list) {
            let alpha = group.color[3];
            if group.kind < IMAGE {
                self.fill(&group);
                continue;
            }
            for item in &group.items {
                let (x, y, r) = (item[0], item[1], item[2]);
                let (sheet, from, side) = if group.kind == IMAGE {
                    let sheet = images.expect("a sheet for the images");
                    let cell = IMAGE_CELL as usize;
                    let (slot, across) = (item[3] as usize, sheet.width / cell);
                    let from = [slot % across, slot / across].map(|v| (v * cell) as f32);
                    (sheet, from, cell as f32)
                } else {
                    (stamps.unwrap(), [item[3], item[4]], item[5])
                };
                self.copy(sheet, from, side, [x - r, y - r], 2.0 * r, alpha);
            }
        }
    }

    /// The whole pixels around `lo` to `hi`.
    fn around(&self, lo: [f32; 2], hi: [f32; 2]) -> Vec<(usize, usize)> {
        let ends = [self.width, self.px.len() / self.width];
        let [xs, ys] = [0, 1].map(|k| {
            let to = (hi[k].ceil().max(0.0) as usize).min(ends[k]);
            lo[k].floor().max(0.0) as usize..to
        });
        ys.flat_map(|y| xs.clone().map(move |x| (x, y))).collect()
    }

    fn blend(&mut self, (x, y): (usize, usize), over: [f32; 4]) {
        let px = &mut self.px[y * self.width + x];
        for k in 0..4 {
            px[k] = over[k] + px[k] * (1.0 - over[3]);
        }
    }

    /// Everything in a group is one path: a place in several items counts once.
    fn fill(&mut self, group: &Group) {
        let mut inside: BTreeMap<(usize, usize), u32> = BTreeMap::new();
        for item in &group.items {
            let (points, margin) = match group.kind {
                CIRCLE => (&item[..2], item[2]),
                _ => (&item[..], group.width),
            };
            let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
            for p in points.chunks(2) {
                for k in 0..2 {
                    lo[k] = lo[k].min(p[k] - margin);
                    hi[k] = hi[k].max(p[k] + margin);
                }
            }
            for (x, y) in self.around(lo, hi) {
                let hits = samples(x, y).enumerate();
                let hits = hits.filter(|&(_, at)| covers(group, item, at));
                let mask = hits.fold(0, |mask, (i, _)| mask | 1 << i);
                if mask != 0 {
                    *inside.entry((x, y)).or_default() |= mask;
                }
            }
        }
        let [r, g, b, a] = group.color;
        for (at, mask) in inside {
            let a = a * mask.count_ones() as f32 / (SAMPLES * SAMPLES) as f32;
            self.blend(at, [r * a, g * a, b * a, a]);
        }
    }

    fn copy(
        &mut self,
        sheet: &Surface,
        from: [f32; 2],
        side: f32,
        to: [f32; 2],
        size: f32,
        alpha: f32,
    ) {
        for (x, y) in self.around(to, to.map(|v| v + size)) {
            let mut sum = [0.0; 4];
            for at in samples(x, y) {
                let share = [0, 1].map(|k| (at[k] - to[k]) / size);
                if share.iter().all(|v| (0.0..1.0).contains(v)) {
                    let [u, v] = [0, 1].map(|k| (from[k] + share[k] * side) as usize);
                    let texel = sheet.px[v * sheet.width + u];
                    (0..4).for_each(|k| sum[k] += texel[k]);
                }
            }
            self.blend((x, y), sum.map(|v| v * alpha / (SAMPLES * SAMPLES) as f32));
        }
    }
}

fn samples(x: usize, y: usize) -> impl Iterator<Item = [f32; 2]> {
    let at = |from: usize, i: usize| from as f32 + (i as f32 + 0.5) / SAMPLES as f32;
    (0..SAMPLES * SAMPLES).map(move |i| [at(x, i % SAMPLES), at(y, i / SAMPLES)])
}

fn covers(group: &Group, item: &[f32], [x, y]: [f32; 2]) -> bool {
    let n = item.len() / 2;
    let point = |i: usize| [item[2 * (i % n)] - x, item[2 * (i % n) + 1] - y];
    match group.kind {
        CIRCLE => (item[0] - x).hypot(item[1] - y) <= item[2],
        // Pieces that end where the line ends.
        LINE => (0..n - 1).any(|i| {
            let (a, b) = (point(i), point(i + 1));
            let d = [b[0] - a[0], b[1] - a[1]];
            let length = d[0].hypot(d[1]);
            let along = -(a[0] * d[0] + a[1] * d[1]) / length;
            let beside = (a[0] * d[1] - a[1] * d[0]) / length;
            (0.0..=length).contains(&along) && beside.abs() <= group.width / 2.0
        }),
        // How often the outline goes around the place.
        _ => {
            let turns: i32 = (0..n)
                .map(|i| {
                    let (a, b) = (point(i), point(i + 1));
                    let side = a[0] * b[1] - a[1] * b[0];
                    match (a[1] <= 0.0, b[1] <= 0.0) {
                        (true, false) if side > 0.0 => 1,
                        (false, true) if side < 0.0 => -1,
                        _ => 0,
                    }
                })
                .sum();
            turns != 0
        }
    }
}

/// How two pictures differ, the first one with 0 to 255. Each pixel is the mean
/// of itself and its neighbours: the GPU does not soften the edges of links.
#[derive(Debug)]
pub struct Difference {
    /// Mean and largest difference, 0 to 255, of the pixels that are not background.
    pub mean: f32,
    pub worst: f32,
    /// The light of the second picture as a share of the first one's.
    pub light: f32,
    pub lit: usize,
}

pub fn compare(gpu: &[u8], canvas: &[[f32; 3]], width: usize) -> Difference {
    let height = canvas.len() / width;
    let gpu: Vec<[f32; 3]> = gpu
        .chunks(4)
        .map(|p| [0, 1, 2].map(|k| f32::from(p[k])))
        .collect();
    let canvas: Vec<[f32; 3]> = canvas
        .iter()
        .map(|p| p.map(|v| (v * 255.0).round()))
        .collect();
    let base = gpu[0];
    let light = |p: &[[f32; 3]]| -> f32 {
        let off = |c: &[f32; 3]| (0..3).map(|k| (c[k] - base[k]).abs()).sum::<f32>();
        p.iter().map(off).sum()
    };
    let mean_at = |p: &[[f32; 3]], x: usize, y: usize| {
        let mut sum = [0.0; 3];
        for i in 0..9 {
            let c = p[(y + i / 3 - 1) * width + x + i % 3 - 1];
            (0..3).for_each(|k| sum[k] += c[k] / 9.0);
        }
        sum
    };
    let (mut sum, mut worst, mut lit) = (0.0f32, 0.0f32, 0);
    for y in 1..height - 1 {
        for x in 1..width - 1 {
            let (a, b) = (mean_at(&gpu, x, y), mean_at(&canvas, x, y));
            let off =
                |a: [f32; 3], b: [f32; 3]| (0..3).map(|k| (a[k] - b[k]).abs()).fold(0.0, f32::max);
            if off(a, base) > 3.0 || off(b, base) > 3.0 {
                lit += 1;
                sum += off(a, b);
                worst = worst.max(off(a, b));
            }
        }
    }
    Difference {
        mean: sum / lit.max(1) as f32,
        worst,
        light: light(&canvas) / light(&gpu),
        lit,
    }
}
