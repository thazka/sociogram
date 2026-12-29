mod lod;
mod scene;

pub use lod::{
    auto_space_half, FrameBudget, LinkFade, LINK_FADE_AUTO_MIN_LINKS, LOD_MIN_SCALE,
    MAX_AUTO_SPACE_HALF,
};
pub use scene::{
    Capture, Change, CollisionSettings, GraphSize, Items, LinkClickSelection, NewImages, Picture,
    Scene, SceneError, SceneOptions, SeenLabel, SelectHit, SelectionSummary, SimulationState,
    SpaceLook, Updated, MAX_CAPTURE_SIDE, MAX_INDEX_LIST, MAX_LABELS, MAX_POLYGON_VERTICES,
};

#[cfg(target_arch = "wasm32")]
mod web;
