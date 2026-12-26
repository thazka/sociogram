//! Node positions on their way from the layout to the scene, which needs them
//! for picking, labels and fitting the view.

use sociogram_gpu::GpuLayout;
use std::sync::{Arc, Mutex};

/// The outcome of mapping a buffer, once there is one.
pub(super) type MapStatus = Arc<Mutex<Option<Result<(), String>>>>;

/// Map the whole buffer for reading; the outcome arrives in the returned status.
pub(super) fn map_for_reading(buffer: &wgpu::Buffer) -> MapStatus {
    let status: MapStatus = Arc::new(Mutex::new(None));
    let callback_status = Arc::clone(&status);
    buffer.slice(..).map_async(wgpu::MapMode::Read, move |r| {
        if let Ok(mut s) = callback_status.lock() {
            *s = Some(r.map_err(|e| e.to_string()));
        }
    });
    status
}

/// A position readback in flight.
pub(super) enum Readback {
    Gpu {
        buffer: wgpu::Buffer,
        status: MapStatus,
    },
    /// The layout runs on the CPU: they are here already.
    Here(Vec<[f32; 2]>),
}

/// The copy failed; ask for another one.
pub(super) struct ReadFailed;

impl Readback {
    pub(super) fn from_gpu(device: &wgpu::Device, queue: &wgpu::Queue, layout: &GpuLayout) -> Self {
        let size = layout.node_count() as u64 * std::mem::size_of::<[f32; 2]>() as u64;
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram snapshot"),
            size,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(layout.positions_buffer(), 0, &buffer, 0, size);
        queue.submit([encoder.finish()]);
        let status = map_for_reading(&buffer);
        Readback::Gpu { buffer, status }
    }

    /// The positions, once they have arrived. Do not ask again afterwards.
    pub(super) fn take(&mut self) -> Option<Result<Vec<[f32; 2]>, ReadFailed>> {
        let (buffer, status) = match self {
            Readback::Gpu { buffer, status } => (buffer, status),
            Readback::Here(positions) => return Some(Ok(std::mem::take(positions))),
        };
        let outcome = status.lock().ok().and_then(|mut s| s.take())?;
        if outcome.is_err() {
            return Some(Err(ReadFailed));
        }
        let mapped = buffer.slice(..).get_mapped_range().expect("mapped range");
        let positions = positions_from(&mapped);
        drop(mapped);
        buffer.unmap();
        Some(Ok(positions))
    }
}

fn positions_from(bytes: &[u8]) -> Vec<[f32; 2]> {
    bytes
        .as_chunks::<8>()
        .0
        .iter()
        .map(|c| {
            [
                f32::from_le_bytes([c[0], c[1], c[2], c[3]]),
                f32::from_le_bytes([c[4], c[5], c[6], c[7]]),
            ]
        })
        .collect()
}
