//! Shapes and images of nodes. The host downloads and decodes the pictures;
//! they arrive one at a time, long after they were asked for, so every batch
//! has a generation and late pictures of an older batch are ignored.

use super::interaction::invalid;
use super::{Scene, SceneError};
use sociogram_core::shapes::{IMAGE_CELL, MAX_IMAGES, SHAPE_COUNT};
use sociogram_core::update::carry;
use sociogram_gpu::{ImageLook, NodeExtra};

/// Shape and image of every node.
#[derive(Default)]
pub(super) struct NodeLookState {
    /// One shape code per node; empty means all circles.
    shapes: Vec<u8>,
    /// Atlas slot of every node, -1 for none; empty without images.
    slots: Vec<i32>,
    /// Image radius at zoom 1 per node (0 = the node size).
    radii: Vec<f32>,
    /// Which atlas slots have their picture.
    loaded: Vec<bool>,
    generation: u32,
    /// The GPU does not have the latest records yet.
    dirty: bool,
}

impl NodeLookState {
    fn image_of(&self, node: usize) -> Option<usize> {
        let slot = *self.slots.get(node)?;
        let slot = usize::try_from(slot).ok()?;
        (*self.loaded.get(slot)?).then_some(slot)
    }

    /// The largest radius of a node that shows its picture.
    fn largest_image(&self) -> f32 {
        (0..self.slots.len())
            .filter(|&i| self.image_of(i).is_some())
            .map(|i| self.radii[i])
            .fold(0.0, f32::max)
    }

    /// The graph changed: shapes and pictures stay with their nodes, added
    /// nodes are circles without one. Pictures on their way still arrive.
    pub(super) fn remap(&mut self, node_map: &[u32], nodes: usize) {
        if !self.shapes.is_empty() {
            self.shapes = carry(&self.shapes, node_map, nodes, |_| 0);
        }
        if !self.slots.is_empty() {
            self.slots = carry(&self.slots, node_map, nodes, |_| -1);
            self.radii = carry(&self.radii, node_map, nodes, |_| 0.0);
        }
        self.dirty = true;
    }

    fn records(&self, node_count: usize) -> Vec<NodeExtra> {
        // All circles and no pictures: nothing to send.
        let plain = self.shapes.is_empty() && self.slots.is_empty();
        (0..if plain { 0 } else { node_count })
            .map(|i| {
                let shape = f32::from(self.shapes.get(i).copied().unwrap_or(0));
                match self.image_of(i) {
                    Some(slot) => [shape, slot as f32, self.radii[i], 0.0],
                    None => [shape, -1.0, 0.0, 0.0],
                }
            })
            .collect()
    }
}

impl Scene {
    /// New data: circles again and no images. Pictures still on their way are dropped.
    pub(super) fn reset_node_look(&mut self) {
        let had_images = !self.node_look.loaded.is_empty();
        let generation = self.node_look.generation.wrapping_add(1);
        self.node_look = NodeLookState {
            generation,
            ..Default::default()
        };
        self.painter.set_node_extras(&[]);
        if had_images {
            self.painter.new_image_atlas(0);
        }
    }

    /// One shape code per node (see `sociogram_core::shapes`); empty means circles.
    pub fn set_node_shapes(&mut self, shapes: &[u8]) -> Result<(), SceneError> {
        if !shapes.is_empty() && shapes.len() != self.node_count() {
            return Err(invalid(format!(
                "shapes need one entry per node ({} expected, got {})",
                self.node_count(),
                shapes.len()
            )));
        }
        if shapes.iter().any(|&s| s >= SHAPE_COUNT) {
            return Err(invalid(format!("shapes are 0 to {}", SHAPE_COUNT - 1)));
        }
        self.node_look.shapes = shapes.to_vec();
        self.node_look.dirty = true;
        self.flush_node_look();
        Ok(())
    }

    /// Start a new batch of images: `slots` has the atlas slot of every node
    /// (-1 for none, below `slot_count`), `radii` the image radius at zoom 1
    /// (0 = the node size). Empty lists remove all images. Returns the
    /// generation to pass to [`Scene::add_image`].
    pub fn set_node_images(
        &mut self,
        slots: &[i32],
        radii: &[f32],
        slot_count: usize,
        look: ImageLook,
    ) -> Result<u32, SceneError> {
        let n = if slots.is_empty() {
            0
        } else {
            self.node_count()
        };
        if slots.len() != n || radii.len() != n {
            return Err(invalid(format!(
                "images need one slot and one radius per node ({n} expected)"
            )));
        }
        if slot_count > MAX_IMAGES {
            return Err(invalid(format!("at most {MAX_IMAGES} different images")));
        }
        if slots
            .iter()
            .any(|&s| s < -1 || (s >= 0 && s as usize >= slot_count))
        {
            return Err(invalid("an image slot is out of range"));
        }
        if radii.iter().any(|r| !r.is_finite() || *r < 0.0) {
            return Err(invalid("image sizes must be numbers of at least 0"));
        }
        if !(0.0..=0.9).contains(&look.ring) {
            return Err(invalid("the image ring must be from 0 to 0.9"));
        }
        let state = &mut self.node_look;
        state.generation = state.generation.wrapping_add(1);
        state.slots = slots.to_vec();
        state.radii = radii.to_vec();
        state.loaded = vec![false; if slots.is_empty() { 0 } else { slot_count }];
        state.dirty = true;
        let generation = state.generation;
        self.painter.new_image_atlas(slot_count);
        self.painter.set_image_look(look);
        self.flush_node_look();
        Ok(generation)
    }

    /// The picture of a slot, `IMAGE_CELL` pixels square, RGBA. Returns false,
    /// doing nothing, for a picture of an older batch.
    pub fn add_image(
        &mut self,
        generation: u32,
        slot: usize,
        rgba: &[u8],
    ) -> Result<bool, SceneError> {
        if generation != self.node_look.generation {
            return Ok(false);
        }
        let expected = (IMAGE_CELL * IMAGE_CELL * 4) as usize;
        if rgba.len() != expected {
            return Err(invalid(format!(
                "an image is {IMAGE_CELL} x {IMAGE_CELL} RGBA ({expected} bytes, got {})",
                rgba.len()
            )));
        }
        let Some(loaded) = self.node_look.loaded.get_mut(slot) else {
            return Err(invalid("an image slot is out of range"));
        };
        *loaded = true;
        self.painter.write_image(slot, rgba);
        self.node_look.dirty = true;
        Ok(true)
    }

    /// Send changed node records to the GPU (once per frame, however many
    /// pictures arrived).
    pub(super) fn flush_node_look(&mut self) {
        if !self.node_look.dirty {
            return;
        }
        self.node_look.dirty = false;
        let records = self.node_look.records(self.node_count());
        self.painter.set_node_extras(&records);
        self.update_pick_extent();
    }

    /// Radius of a node on screen, in drawing-buffer pixels, as the shader draws it.
    pub(super) fn screen_radius(&self, node: usize) -> f32 {
        let scale = if self.space.is_some() {
            self.node_scale3(node).unwrap_or(0.0)
        } else {
            self.camera.zoom.sqrt()
        };
        (self.drawn_size(node) * scale).max(1.0)
    }

    /// The size a node is drawn with: that of its picture if that has its own.
    pub(super) fn drawn_size(&self, node: usize) -> f32 {
        match self.node_look.image_of(node) {
            Some(_) if self.node_look.radii[node] > 0.0 => self.node_look.radii[node],
            _ => self.style.size_of(node),
        }
    }

    /// Picking looks this far around the pointer for large nodes and pictures.
    pub(super) fn update_pick_extent(&mut self) {
        self.max_size = self
            .style
            .largest_node()
            .max(self.node_look.largest_image());
    }
}
