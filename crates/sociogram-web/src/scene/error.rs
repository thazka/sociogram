//! What can go wrong with a [`Scene`](super::Scene).

use sociogram_core::{GraphError, SelectionError};
use sociogram_gpu::GpuError;
use std::fmt;

#[derive(Debug)]
pub enum SceneError {
    Graph(GraphError),
    Gpu(GpuError),
    Selection(SelectionError),
    /// More nodes or links than [`Scene::set_size_limit`](super::Scene::set_size_limit) allows.
    TooLarge {
        size: GraphSize,
        limit: GraphSize,
    },
}

/// A number of nodes and links.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GraphSize {
    pub nodes: usize,
    pub links: usize,
}

impl fmt::Display for SceneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SceneError::Graph(e) => write!(f, "invalid graph: {e}"),
            SceneError::Gpu(e) => write!(f, "{e}"),
            SceneError::Selection(e) => write!(f, "{e}"),
            SceneError::TooLarge { size, limit } => write!(
                f,
                "the graph has {} nodes and {} links; the limit is {} nodes and {} links",
                size.nodes, size.links, limit.nodes, limit.links
            ),
        }
    }
}

impl From<SelectionError> for SceneError {
    fn from(e: SelectionError) -> Self {
        SceneError::Selection(e)
    }
}

impl std::error::Error for SceneError {}

impl From<GraphError> for SceneError {
    fn from(e: GraphError) -> Self {
        SceneError::Graph(e)
    }
}

impl From<GpuError> for SceneError {
    fn from(e: GpuError) -> Self {
        SceneError::Gpu(e)
    }
}
