//! A picture as plain numbers, for a host that draws it on a 2D canvas.

/// Kinds of items; the first number of a run.
pub const CIRCLE: f32 = 0.0;
pub const LINE: f32 = 1.0;
pub const POLYGON: f32 = 2.0;
pub const IMAGE: f32 = 3.0;
pub const STAMP: f32 = 4.0;
/// Numbers per run.
pub const RUN: usize = 8;

/// Runs of items, to be drawn in order. A run is a number of items in a row
/// that are of one kind and look the same.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Items {
    /// Per run: `kind, count, together, width, r, g, b, a`. That many items
    /// (`together`) may be drawn at once; where they cross, their colours do
    /// not add up. `width` is that of lines.
    pub runs: Vec<f32>,
    /// The items one after the other, in pixels with y down: `x, y, radius` for
    /// a circle, `points, x, y, x, y...` for a line or a filled polygon,
    /// `x, y, radius, slot` for a round image from the sheet of images, and
    /// `x, y, half its side, from x, from y, side there` for a stamp.
    pub values: Vec<f32>,
}

/// A picture for a 2D canvas.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Picture {
    /// Red, green, blue and alpha, 0 to 1.
    pub background: [f32; 4],
    /// What to draw, in pixels of the drawing buffer.
    pub items: Items,
    /// What to draw first on the sheet of stamps that the host keeps.
    pub stamps: Items,
    /// Whether that sheet has to be emptied before.
    pub new_stamps: bool,
}

/// How an item looks: what a run shares.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Look {
    pub(super) kind: f32,
    pub(super) together: f32,
    pub(super) width: f32,
    pub(super) color: [f32; 4],
}

impl Look {
    pub(super) fn filled(kind: f32, color: [f32; 4]) -> Self {
        Look {
            kind,
            together: 1.0,
            width: 0.0,
            color,
        }
    }
}

impl Items {
    /// One more item: in the last run if that looks the same.
    pub(super) fn add(&mut self, look: Look, item: impl IntoIterator<Item = f32>) {
        self.values.extend(item);
        let [r, g, b, a] = look.color;
        let shared = [look.together, look.width, r, g, b, a];
        if let Some(run) = self.runs.len().checked_sub(RUN) {
            let last = &mut self.runs[run..];
            if last[0] == look.kind && last[2..] == shared {
                last[1] += 1.0;
                return;
            }
        }
        self.runs.extend([look.kind, 1.0]);
        self.runs.extend(shared);
    }

    pub(super) fn add_points(&mut self, look: Look, points: &[[f32; 2]]) {
        let count = points.len() as f32;
        self.add(
            look,
            std::iter::once(count).chain(points.iter().flatten().copied()),
        );
    }
}

impl Picture {
    pub(super) fn add(&mut self, look: Look, item: impl IntoIterator<Item = f32>) {
        self.items.add(look, item);
    }
}
