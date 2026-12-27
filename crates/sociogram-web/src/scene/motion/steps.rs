//! How far a picture drawn by the CPU is simplified while it moves.

/// A frame slower than this counts against the detail, in milliseconds.
const SLOW_MS: f32 = 19.0;
/// This much slowness, and the picture gets simpler. A frame that takes twice as
/// long counts twice, a single hitch for less than this.
const PATIENCE: f32 = 4.0;
/// What a quick frame makes good. On a screen with 60 frames per second a
/// dropped one counts for 1.75, so it may be one in five: 50 frames per second.
const RELIEF: f32 = 0.45;
const MOST_AT_ONCE: f32 = 3.0;
/// Movements before a step that was too slow is tried again, at most.
const LONGEST_WAIT: u32 = 16;

/// The number of steps taken towards a simpler picture. While the picture moves
/// there are only ever more, so nothing flickers. It is drawn in full when it
/// rests, and a later movement tries with one step less.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Steps {
    taken: u32,
    slow: f32,
    moving: bool,
    /// Movements to go until the next try, and how many it was the last time.
    wait: u32,
    waited: u32,
    trying: bool,
}

impl Steps {
    pub(super) fn taken(&self) -> u32 {
        self.taken
    }

    /// Before every frame: whether it belongs to a movement.
    pub(super) fn begin_frame(&mut self, moving: bool) {
        if moving && !self.moving {
            self.slow = 0.0;
            self.trying = false;
            if self.taken > 0 {
                if self.wait == 0 {
                    self.taken -= 1;
                    self.trying = true;
                } else {
                    self.wait -= 1;
                }
            }
        }
        self.moving = moving;
    }

    /// A frame of a movement took `ms`; there are `most` steps.
    pub(super) fn report(&mut self, ms: f32, most: u32) {
        if !ms.is_finite() || ms <= 0.0 {
            return;
        }
        if ms <= SLOW_MS {
            self.slow = (self.slow - RELIEF).max(0.0);
            return;
        }
        self.slow += (ms / SLOW_MS).min(MOST_AT_ONCE);
        if self.slow >= PATIENCE {
            self.slow = 0.0;
            self.taken = (self.taken + 1).min(most);
            if self.trying {
                // Too early: wait twice as long before the next try.
                self.waited = (self.waited * 2).clamp(1, LONGEST_WAIT);
                self.wait = self.waited;
                self.trying = false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(steps: &mut Steps, ms: f32, frames: u32) {
        for _ in 0..frames {
            steps.begin_frame(true);
            steps.report(ms, 10);
        }
    }

    #[test]
    fn slow_frames_simplify_and_quick_ones_do_not_undo_it_before_a_rest() {
        let mut s = Steps::default();
        run(&mut s, 16.7, 100);
        assert_eq!(s.taken(), 0);
        run(&mut s, 25.0, 8);
        assert_eq!(s.taken(), 2);
        run(&mut s, 5.0, 500);
        assert_eq!(s.taken(), 2);
        run(&mut s, 60.0, 100);
        assert_eq!(s.taken(), 10, "never more than there are");
        s.begin_frame(false);
        s.begin_frame(true);
        assert_eq!(s.taken(), 9);
    }

    #[test]
    fn a_hitch_or_a_dropped_frame_now_and_then_changes_nothing() {
        let mut s = Steps::default();
        for _ in 0..30 {
            run(&mut s, 200.0, 1);
            run(&mut s, 16.7, 7);
        }
        for _ in 0..100 {
            run(&mut s, 33.3, 1);
            run(&mut s, 16.7, 4);
        }
        run(&mut s, f32::NAN, 100);
        run(&mut s, -30.0, 100);
        assert_eq!(s.taken(), 0);
    }

    #[test]
    fn dropping_every_third_frame_is_too_slow() {
        let mut s = Steps::default();
        for _ in 0..30 {
            run(&mut s, 33.3, 1);
            run(&mut s, 16.7, 2);
        }
        assert!(s.taken() > 0);
    }

    #[test]
    fn a_step_that_stays_too_slow_is_tried_less_and_less_often() {
        let mut s = Steps::default();
        run(&mut s, 25.0, 4);
        let mut tries = Vec::new();
        for movement in 0..70 {
            s.begin_frame(false);
            s.begin_frame(true);
            if s.taken() == 0 {
                tries.push(movement);
                run(&mut s, 25.0, 4);
            }
            assert_eq!(s.taken(), 1);
        }
        assert_eq!(tries, [0, 2, 5, 10, 19, 36, 53]);
    }
}
