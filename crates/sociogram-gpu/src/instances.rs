use bytemuck::{Pod, Zeroable};
use sociogram_core::Graph;

/// Per-node instance data. Node `i` is drawn at `positions[i]` of the bound
/// positions buffer. Field order and sizes must match `NodeIn` in
/// `shader.wgsl` and the attributes in `renderer.rs`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Pod, Zeroable)]
pub struct NodeInstance {
    /// Radius in pixels at zoom 1; rendered radius is `size * sqrt(zoom)` pixels (min 1 px).
    pub size: f32,
    pub color: [f32; 4],
}

/// Per-link instance data. `src` and `dst` index the bound positions buffer;
/// `width` is in pixels.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Pod, Zeroable)]
pub struct LinkInstance {
    pub src: u32,
    pub dst: u32,
    pub color: [f32; 4],
    pub width: f32,
    /// Stroke pattern in the low two bits, `ARROW_BIT` for an arrow; see
    /// `sociogram_core::links`.
    pub style: u32,
}

/// One instance per node from its size and colour (equal lengths).
pub fn node_instances(sizes: &[f32], colors: &[[f32; 4]]) -> Vec<NodeInstance> {
    sizes
        .iter()
        .zip(colors)
        .map(|(&size, &color)| NodeInstance { size, color })
        .collect()
}

/// One instance per edge that is not a self-loop, in edge order. `colors`,
/// `widths` and `styles` hold one entry per edge of the graph (self-loops
/// included).
pub fn link_instances(
    graph: &Graph,
    colors: &[[f32; 4]],
    widths: &[f32],
    styles: &[u32],
) -> Vec<LinkInstance> {
    graph
        .edges()
        .iter()
        .enumerate()
        .filter(|(_, e)| e[0] != e[1])
        .map(|(i, &[src, dst])| LinkInstance {
            src,
            dst,
            color: colors[i],
            width: widths[i],
            style: styles[i],
        })
        .collect()
}

pub fn instances_from_graph(
    graph: &Graph,
    link_color: [f32; 4],
    link_width: f32,
) -> (Vec<NodeInstance>, Vec<LinkInstance>) {
    let edges = graph.edge_count();
    (
        node_instances(graph.sizes(), graph.colors()),
        link_instances(
            graph,
            &vec![link_color; edges],
            &vec![link_width; edges],
            &vec![0; edges],
        ),
    )
}

/// For each edge of the graph, the index of its link instance, or `u32::MAX`
/// for a self-loop (those are not drawn).
pub fn edge_instance_map(graph: &Graph) -> Vec<u32> {
    let mut next = 0u32;
    graph
        .edges()
        .iter()
        .map(|e| {
            if e[0] == e[1] {
                u32::MAX
            } else {
                next += 1;
                next - 1
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sociogram_core::{Graph, GraphData};

    #[test]
    fn instance_layouts_have_no_hidden_padding() {
        // vertex_attr_array! packs attributes back to back: 4 + 16.
        assert_eq!(std::mem::size_of::<NodeInstance>(), 20);
        // 4 + 4 + 16 + 4 + 4.
        assert_eq!(std::mem::size_of::<LinkInstance>(), 32);
    }

    #[test]
    fn builds_one_node_per_node_and_one_link_per_edge() {
        let g = Graph::new(GraphData {
            node_count: 3,
            edges: vec![[0, 1], [1, 2]],
            sizes: Some(vec![1.0, 2.0, 3.0]),
            ..Default::default()
        })
        .unwrap();
        let (nodes, links) = instances_from_graph(&g, [0.5, 0.5, 0.5, 1.0], 2.0);
        assert_eq!(nodes.len(), 3);
        assert_eq!(links.len(), 2);
        assert_eq!(nodes[2].size, 3.0);
        assert_eq!((links[1].src, links[1].dst), (1, 2));
        assert_eq!(links[0].width, 2.0);
    }

    #[test]
    fn edge_instance_map_skips_self_loops_and_keeps_order() {
        let g = Graph::new(GraphData {
            node_count: 3,
            edges: vec![[0, 1], [1, 1], [1, 2]],
            ..Default::default()
        })
        .unwrap();
        assert_eq!(edge_instance_map(&g), vec![0, u32::MAX, 1]);
        let (_, links) = instances_from_graph(&g, [1.0; 4], 1.0);
        assert_eq!(links.len(), 2, "the map agrees with the instance list");
    }

    #[test]
    fn self_loops_produce_no_link() {
        let g = Graph::new(GraphData {
            node_count: 2,
            edges: vec![[0, 0], [0, 1]],
            ..Default::default()
        })
        .unwrap();
        let (_, links) = instances_from_graph(&g, [1.0; 4], 1.0);
        assert_eq!(links.len(), 1);
    }
}
