//! Node positions on their way from the layout to the scene, which needs them
//! for picking, labels and fitting the view.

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
        deep: bool,
    },
    /// The layout runs on the CPU: they are here already.
    Here(Vec<[f32; 2]>),
}

pub(super) enum Positions {
    Flat(Vec<[f32; 2]>),
    /// Of a graph in space.
    Deep(Vec<[f32; 3]>),
}

/// The copy failed; ask for another one.
pub(super) struct ReadFailed;

impl Readback {
    /// Copy the positions of `nodes` nodes: two numbers each, or when they are
    /// `deep` four, of which the last is unused.
    pub(super) fn from_gpu(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        positions: &wgpu::Buffer,
        nodes: usize,
        deep: bool,
    ) -> Self {
        let size = nodes as u64 * if deep { 16 } else { 8 };
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("sociogram snapshot"),
            size,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(positions, 0, &buffer, 0, size);
        queue.submit([encoder.finish()]);
        let status = map_for_reading(&buffer);
        Readback::Gpu {
            buffer,
            status,
            deep,
        }
    }

    /// The positions, once they have arrived. Do not ask again afterwards.
    pub(super) fn take(&mut self) -> Option<Result<Positions, ReadFailed>> {
        let (buffer, status, deep) = match self {
            Readback::Gpu {
                buffer,
                status,
                deep,
            } => (buffer, status, *deep),
            Readback::Here(positions) => {
                return Some(Ok(Positions::Flat(std::mem::take(positions))));
            }
        };
        let outcome = status.lock().ok().and_then(|mut s| s.take())?;
        if outcome.is_err() {
            return Some(Err(ReadFailed));
        }
        let mapped = buffer.slice(..).get_mapped_range().expect("mapped range");
        let positions = if deep {
            Positions::Deep(numbers::<16, 3>(&mapped))
        } else {
            Positions::Flat(numbers::<8, 2>(&mapped))
        };
        drop(mapped);
        buffer.unmap();
        Some(Ok(positions))
    }
}

/// The first `N` numbers of every `BYTES` bytes.
fn numbers<const BYTES: usize, const N: usize>(bytes: &[u8]) -> Vec<[f32; N]> {
    bytes
        .as_chunks::<BYTES>()
        .0
        .iter()
        .map(|c| {
            let words = c.as_chunks::<4>().0;
            std::array::from_fn(|k| f32::from_le_bytes(words[k]))
        })
        .collect()
}
