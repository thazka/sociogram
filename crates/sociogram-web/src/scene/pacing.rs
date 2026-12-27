//! When a [`Scene`] is worth drawing again. A frame that has to queue on the GPU
//! is seen late and holds up the next layout step, so drawing waits instead: the
//! frame drawn a moment later shows the newest camera and positions anyway.

use super::backend::Backend;
use super::readback::Readback;
use super::Scene;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

/// One frame the GPU works on and one to go on with. With only one, a slow
/// layout step would hold back the camera; with three, all of them are late.
const MAX_FRAMES: u32 = 2;

/// Frames sent to the GPU that it has not finished.
#[derive(Default)]
pub(super) struct FramesInFlight(Arc<AtomicU32>);

impl FramesInFlight {
    /// Call right after a frame was submitted.
    pub(super) fn sent(&self, backend: &Backend) {
        self.0.fetch_add(1, Ordering::AcqRel);
        let count = Arc::clone(&self.0);
        backend.when_done(move || {
            count.fetch_sub(1, Ordering::AcqRel);
        });
    }

    fn full(&self) -> bool {
        self.0.load(Ordering::Acquire) >= MAX_FRAMES
    }
}

impl Scene {
    /// Whether the picture changes, but only once the GPU is done with earlier
    /// work: drawing should wait for it. `changed`: something happened since the
    /// last frame, such as a moved camera, that the picture does not show yet.
    pub fn awaits_gpu(&self, changed: bool) -> bool {
        (changed || self.is_animating())
            && (self.frames.full() || (!changed && self.awaits_layout()))
    }

    /// Whether the GPU still has to say that it is done with something.
    pub fn expects_gpu(&self) -> bool {
        self.frames.0.load(Ordering::Acquire) > 0
            || self.layout_busy.load(Ordering::Acquire)
            || matches!(self.readback, Some(Readback::Gpu { .. }))
            || self.capture.is_some()
            || (self.idle_waiting && !self.idle_done.load(Ordering::Acquire))
    }

    /// Give the GPU a new, empty piece of work if something is expected of it.
    /// Firefox looks only every 100 ms whether work is done, unless there is more.
    pub fn nudge_gpu(&self) {
        if self.expects_gpu() {
            self.backend.nudge();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SceneOptions;
    use sociogram_core::GraphData;

    fn scene(ctx: &sociogram_gpu::GpuContext) -> Scene {
        let format = wgpu::TextureFormat::Rgba8Unorm;
        let mut s = Scene::new(
            &ctx.device,
            &ctx.queue,
            format,
            [64.0, 64.0],
            SceneOptions::default(),
        );
        let data = GraphData {
            node_count: 2,
            edges: vec![[0, 1]],
            ..Default::default()
        };
        s.set_data(data).unwrap();
        s
    }

    #[test]
    fn drawing_waits_while_two_frames_are_on_the_gpu() {
        let Some(ctx) = pollster::block_on(sociogram_gpu::testing::test_context()) else {
            return;
        };
        let mut s = scene(&ctx);
        for (frames, waits) in [(0, false), (1, false), (2, true), (3, true)] {
            s.frames.0.store(frames, Ordering::Release);
            assert_eq!(s.awaits_gpu(true), waits, "a change, {frames} frames");
            assert_eq!(s.awaits_gpu(false), waits, "a layout step, {frames} frames");
        }
        s.stop();
        assert!(!s.awaits_gpu(false), "a still picture waits for nothing");
        assert!(s.awaits_gpu(true));
    }

    #[test]
    fn a_change_is_drawn_while_a_layout_step_is_running() {
        let Some(ctx) = pollster::block_on(sociogram_gpu::testing::test_context()) else {
            return;
        };
        let s = scene(&ctx);
        s.layout_busy.store(true, Ordering::Release);
        assert!(s.awaits_gpu(false));
        assert!(!s.awaits_gpu(true));
    }

    #[test]
    fn frames_count_until_the_gpu_has_finished_them() {
        let Some(ctx) = pollster::block_on(sociogram_gpu::testing::test_context()) else {
            return;
        };
        let mut s = scene(&ctx);
        let target = ctx.device.create_texture(&wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d {
                width: 64,
                height: 64,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let view = target.create_view(&Default::default());
        assert!(!s.expects_gpu());
        s.frame(&view);
        assert!(s.expects_gpu());
        // Natively it is only counted down when the device is polled or gets more work.
        assert_eq!(s.frames.0.load(Ordering::Acquire), 1);
        ctx.device
            .poll(wgpu::PollType::wait_indefinitely())
            .unwrap();
        assert_eq!(s.frames.0.load(Ordering::Acquire), 0);
        assert!(!s.expects_gpu());
    }

    #[test]
    fn copies_and_an_idle_gpu_are_expected_until_they_are_fetched() {
        let Some(ctx) = pollster::block_on(sociogram_gpu::testing::test_context()) else {
            return;
        };
        let mut s = scene(&ctx);
        let finish = |s: &Scene| {
            assert!(s.expects_gpu());
            s.nudge_gpu();
            let wait = wgpu::PollType::wait_indefinitely();
            ctx.device.poll(wait).unwrap();
        };
        assert!(s.request_snapshot());
        finish(&s);
        assert!(s.poll_snapshot() && !s.expects_gpu());
        s.request_capture().unwrap();
        finish(&s);
        assert!(s.poll_capture().is_some() && !s.expects_gpu());
        s.request_idle();
        finish(&s);
        assert!(s.poll_idle() && !s.expects_gpu());
    }
}
