<p align="center">
  <img src="docs/images/logo.png" alt="Sociogram" width="360">
</p>

<h3 align="center">Interactive, GPU-accelerated network graphs in your browser.</h3>

<p align="center">
  <a href="https://github.com/thazka/sociogram/actions/workflows/ci.yml"><img src="https://github.com/thazka/sociogram/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <img src="https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue" alt="License: MIT OR Apache-2.0">
  <img src="https://img.shields.io/badge/status-early%20(0.1)-orange" alt="Status: early (0.1)">
</p>

<p align="center">
  <img src="docs/images/banner.jpg" alt="Concept illustration: a large network graph with a dashboard around it">
</p>
<p align="center"><sub>Concept illustration. sociogram is the graph engine (layout and rendering). Dashboards like the one in the picture are built on top of it and are not part of this repository yet.</sub></p>

GPU-accelerated graph visualization for the browser, written in Rust and compiled to WebAssembly. Force-directed layout and rendering both run on the GPU through WebGPU (wgpu), so large networks stay interactive. Where there is no WebGPU, [smaller graphs run on the CPU](#without-webgpu).

> **Status: early (0.1).** It works and is tested, but the API will change and it is not yet published to npm or crates.io. See [Status and limits](#status-and-limits).

## Screenshot

A real one: 100,000 nodes and 305,000 links grouped into communities, drawn at 48 frames per second on an integrated GPU.

![sociogram showing 100,000 nodes grouped into communities](docs/images/100k.png)

## What it does

- Force-directed layout on the GPU (hierarchical-grid repulsion, springs, gravity). Tested at 100,000 nodes and 300,000 links.
- Renders nodes (anti-aliased circles) and links with per-node color and size.
- Pan, zoom to the cursor, hover and click on nodes, auto-fit camera.
- Sharp on high-DPI screens (the drawing buffer follows `devicePixelRatio`), also when Windows scales the screen by 125% or 150% and when the browser is zoomed. The graph keeps its size in CSS pixels, so moving the window to a denser screen shows the same part.
- `screenshot()` renders the current view offscreen and returns a PNG, optionally larger (`{ scale: 2 }`).
- Colours and sizes of nodes and links chosen by a strategy: by category, gradient, value map, degree, direction of links, or your own function; parallel links can be summed, averaged or counted.
- Link styles: solid, dashed or dotted, arrows, curves, a colour gradient from node to node, and global opacity and width.
- Hovering, focusing, clicking and right clicking links, with events, a highlight and a cursor.
- Node shapes, including person, organization and media badges, and pictures on nodes (photos and logos).
- Node labels and free text annotations, chosen by weight and kept from overlapping, styled with CSS variables, and drawn into screenshots.
- Animated camera: fit all nodes, some nodes or some points, zoom to a node, with the pan and zoom you do yourself always taking over.
- Drag nodes, pin nodes, and select nodes and links by click, rectangle or lasso; everything outside the selection is dimmed.
- Three dimensions: the same graph in space, with a layout of its own, spheres, depth, and an animated change from the plane and back.
- Large graphs stay fast: long links fade out by on-screen length, and the detail adapts to the frame rate.
- Works with React, Next.js, Vue, Nuxt and Angular (see [Use it in your framework](#use-it-in-your-framework)), or with plain TypeScript.

## Quick start

Not on npm yet, so build from source (see below). Then:

```ts
import { SociogramView } from "sociogram";

const canvas = document.querySelector("canvas")!; // give it a CSS size
const view = await SociogramView.create(canvas);

view.setData({
  nodeCount: 4,
  edges: new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0]), // source, target, source, target, ...
  colors: new Float32Array([
    0.96, 0.45, 0.45, 1, //  RGBA per node
    0.45, 0.80, 0.55, 1,
    0.45, 0.60, 0.97, 1,
    0.97, 0.80, 0.40, 1,
  ]),
});

view.on("nodeClick", (index) => console.log("clicked node", index));
view.on("nodeHover", (index) => console.log("hover", index)); // null when leaving a node

const png: Blob = await view.screenshot();
view.destroy(); // releases the GPU; safe to call twice
```

`create()` rejects with `WasmLoadError` when the engine file cannot be loaded, and with `WebGpuUnsupportedError` when WebGPU is there but cannot be started. Invalid data makes `setData()` throw and keeps the previous graph.

`await view.whenIdle()` resolves once the GPU has finished what was submitted so far (shaders compiled, graph uploaded, first frame drawn); on the development machine that took about 0.25 s for 100,000 nodes. `mountSociogram(...).ready` is the same wait after the view is created and the initial props are applied; it resolves `undefined` instead of rejecting when creation failed or the mount was destroyed. Use them to hide a loading state. They do not speed anything up: in 6 cold-start runs here (headless Chrome, Intel integrated GPU) the first seconds showed no multi-second stall either way, so the occasional stall seen earlier in a benchmark page is still unexplained.

### Without WebGPU

In a browser or on a computer without WebGPU, the same view computes the layout on the CPU and draws on a 2D canvas. Nothing has to be changed for it: events, selection, dragging, the keyboard, labels, search, filters and screenshots work the same. The user is not told; `view.renderer` is `"webgpu"` or `"cpu"`, and the console says it once.

```ts
import { CpuLimitError, SociogramView } from "sociogram";

const view = await SociogramView.create(canvas, {
  renderer: "auto",                       // default; "webgpu" rejects without it, "cpu" never uses the GPU
  cpuLimit: { nodes: 3000, links: 9000 }, // default; false for no limit; no effect with WebGPU
});

try {
  view.setData(graph);
} catch (e) {
  if (e instanceof CpuLimitError) console.log(e.size, e.limit); // { nodes, links } each
}
```

- A CPU is much slower, so the size of graphs is limited to what still moves smoothly. `setData()` and `updateData()` throw `CpuLimitError` for a larger graph, and the graph on screen stays. The React and Vue components show their `fallback` until they get data that fits.
- Graphs look as with WebGPU: node shapes, icons and images, and arrows, dashes, curves and gradients of links. Clusters and collision work too.
- While the picture moves and the computer cannot keep up, it gets simpler step by step: first links lose their arrows and dashes, then curves get coarser and links have one colour each, and last the longest links are left out. Everything is back as soon as the picture rests, and not before, so that nothing flickers. Screenshots always have everything. `setLinkFade("off")` always draws everything, however slow that is.
- Small differences: arrows are drawn on top of all links, not only on those before them; a gradient is a few pieces of one colour; shapes with a radius of less than 3 pixels are circles.

## Dragging, pinning and selection

```ts
const view = await SociogramView.create(canvas, {
  dragNodes: true,          // default: dragging a node moves it, dragging empty space pans
  clickSelection: "neighbours", // "neighbours" (default: the node and the nodes linked to it) | "node" | "none"
  dragHeat: 0.3,            // layout temperature kept while dragging (0 to 1)
  dimUnselected: true,      // default
});

view.setSelectionTool("rectangle"); // "rectangle" | "lasso" | "none" (default)
view.setPinnedNodes([0, 5]);        // pinned nodes ignore the forces; [] unpins all
view.setSelection([1, 2, 3]);       // also selects the links among them
view.on("selectionChange", ({ nodes, linkCount }) => console.log(nodes.length, linkCount));
view.on("nodeDragEnd", ({ index, x, y }) => console.log(index, x, y)); // world coordinates
```

- With a selection tool active, a drag draws a rectangle or a lasso instead of panning. Shift adds to the selection, Alt removes. A click on a node selects it and the nodes linked to it (`clickSelection: "node"` for the node alone), a click on a link selects it with its two ends, a click on empty space clears the selection.
- After release a dragged node rejoins the layout, so its links pull it back; pin it to keep it where it was dropped.
- A selection with nothing in it still dims everything. `clearSelection()` removes the dimming.
- Index lists are validated: an unknown, fractional or negative index throws a `RangeError` and changes nothing. New data (`setData`) clears pins and selection.
- In the wrappers: `dragNodes`, `pinnedNodes` and `selectionTool` are props (keep the `pinnedNodes` array reference stable; a new array re-applies the pins), and `selectionChange`, `nodeDragStart`, `nodeDrag`, `nodeDragEnd` are events (`onSelectionChange` and so on in React, lower case on the Web Component). `dragHeat`, `clickSelection` and `dimUnselected` go in `options` and are read when the view is created.
- Limits: picking and selection use a position snapshot that can lag the GPU by a few frames while the layout is running, so a node can jump slightly when a drag starts; "single" variants of area selection are not exposed.

## Touch screens and touchpads

- One finger does what the mouse does: it pans, drags a node, or draws the selection. Two fingers pan and zoom together, and what is under them stays under them. A second finger ends what the first was doing: a dragged node is put down, and nothing is clicked or selected.
- A finger is never still, so a tap may move up to 10 CSS pixels and is still a click (4 for a mouse or a pen).
- A pinch on a touchpad zooms the graph, not the page.
- **The page does not scroll from the canvas.** The view sets `touch-action: none` on its canvas and puts the old value back in `destroy()`. If your CSS gives the canvas another `touch-action`, the view leaves it alone: with `pan-y`, a finger that moves up or down scrolls the page past the graph.
- Tested with simulated fingers in desktop Chrome, not on a real phone or tablet.

## Keyboard and screen readers

Tab reaches the graph and leaves it again. The current node has a ring:

| Key | What it does |
|---|---|
| Arrows | go to the next node in that direction on the screen |
| N, Shift+N | go round the nodes linked to the one last clicked or reached with an arrow |
| Enter, Space | click the node, as the mouse does; with Shift it is added to the selection, Alt+Enter removes it |
| Escape | clear the selection (without one the key is left to the page) |
| Shift + arrows | move the view |
| W, A, S, D | in three dimensions: look from further above, left, below or right, for as long as the key is down |
| `+`, `-`, `0` | zoom in, zoom out, show everything (in three dimensions from the first angle again) |

```ts
view.on("nodeFocus", (index) => console.log(index)); // null when the keyboard leaves the graph
SociogramView.create(canvas, {
  keyboard: { label: "Graf", describe: ({ index, label, neighbors, selected }) => `${label ?? index}, ${neighbors} sambungan` },
}); // or `keyboard: false` for none of this
```

- It begins at a selected node, or the one closest to the middle, and goes on from a node clicked with the mouse. A node outside the view, or close to its edge, is brought to the middle, without an animation when the system asks for less motion.
- The canvas gets `tabindex`, `role="application"` and an `aria-label`, unless the page has set its own, and a screen reader is told the text of the node (`labels`), how many nodes it is linked to and whether it is selected. `keyboard.label` and `keyboard.describe` change the words.
- The CSS variable `--sociogram-focus-color` sets the colour of the ring (default white, with a dark edge). It is not part of a screenshot.
- In the wrappers: `keyboard` goes in `options` and is read when the view is created; the event is `onNodeFocus` in React, `@node-focus` in Vue and `nodefocus` on the Web Component.
- W, A, S and D are meant by their place on the keyboard, so they are Z, Q, S and D on a French one. In two dimensions, and with Ctrl, Alt, Shift or Cmd, they are left to the page. When the system asks for less motion, the graph stops at once when the key is let go.
- Nodes in exactly the same place cannot be told apart by the arrows; use N or the search box. The texts were checked, but not with a real screen reader.

## Controlling the simulation

```ts
view.pauseSimulation();          // freeze; resumeSimulation() continues
view.startSimulation(1);         // run with energy 0 to 1 (also restarts a stopped simulation)
view.stopSimulation();           // stop now
view.stepSimulation();           // one layout step, then stopped
view.setSimulationEnabled(false);
view.setLayoutSettings({ linkDistance: 60, center: 0.05 });
view.simulationState;            // "running" | "paused" | "stopped"
view.simulationProgress;         // 0 at full energy, 1 when over
view.on("simulationTick", ({ energy, hoveredIndex, hoveredPosition }) => {});
// also: "simulationStart" | "simulationPause" | "simulationResume" | "simulationEnd"
```

- **On or off.** Left on automatic, the simulation runs when the data has links or has no positions. A graph that brings its own positions and has no links is now static by default. `simulationEnabled` in the create options, or `setSimulationEnabled`, overrides this and the choice stays for later data.
- **Settings.** `gravity`, `center`, `repulsion`, `linkSpring` (each 0 to 1e9), `linkDistance` (above 0, up to 1e9), `friction` and `decay` (0 up to, not including, 1). Defaults: 0.02, 0, 20, 0.1, 30, 0.2, 0.01. Collision settings follow below. The values are specific to this engine and do not match other libraries' numbers. A bad value or unknown key throws a `RangeError` and changes nothing. Applying the same values again does nothing; changing them warms the layout again, unless it is paused or switched off. `getLayoutSettings()` reads them back; `layout` in the create options sets them at start.
- **Collision.** `collision` (0 to 1, default 0 = off), `collisionRadius` and `collisionPadding` (0 or more, world units) make overlapping nodes push each other apart while the layout runs. A node's radius is its size (the radius of the node at zoom 1) unless `collisionRadius` is above 0, which gives every node that radius; `collisionPadding` is added to every radius, so nodes keep a gap of twice that. `collision` is the share of an overlap undone: 1 resolves it fully (spread over the next steps, because moving nodes keep some of their speed), lower values make nodes give way more softly. The lighter node gives way more, a pinned or dragged node does not move but still pushes others, and radii follow `setNodeSizes`, `setData` and `updateData`. It only acts while the layout is running: a settled, paused or stopped layout is not corrected. There is no iterations setting (a push is added to the node's speed, so repeating it in one step would change nothing). Measured natively at 100,000 nodes and 300,000 links on an integrated GPU: 15.3 ms per layout step without collision, 22.9 ms with every radius 1, 22.5 ms with radius 4 and 27.7 ms with radius 12, where the graph is a dense pile that overlaps heavily. A few huge nodes among many small ones do not slow it down much either (one of radius 200 among nodes of radius 4: 30 ms). The first steps of a layout that starts as one tight pile cost more, about 0.1 to 0.4 seconds each (`cargo run --release -p sociogram-gpu --example bench_layout -- 100000 3 64 1 0 <radius>`). Collision off costs nothing.
- **Events.** `simulationTick` fires once per frame in which the layout stepped; the payload is built only while someone listens. `step` leaves the simulation stopped, with the remaining energy kept. Velocities are kept after `stop`, so a `step` right after stopping mid-motion can still move nodes slightly.
- **Dragging.** A drag with `dragHeat` above 0 restarts a paused or stopped simulation (and a switched-off one does not run). Pause again afterwards if you want it frozen.
- **Wrappers.** Props `paused`, `layoutSettings`, `simulationEnabled`; events `simulationStart`, `simulationPause`, `simulationResume`, `simulationEnd`, `simulationTick` (`onSimulationTick` in React, lower case `simulationtick` on the Web Component, with `detail`). A drag can restart a paused simulation; toggle `paused` to pause it again. Pass a stable `layoutSettings` object: a new object with changed values warms the layout again.
- **Still graphs cost almost nothing.** The engine draws a frame only when something changed: the layout is moving nodes, or the camera, data, selection, settings or size changed. A paused, stopped or cooled graph leaves the canvas as it is. (Measured in headless Chrome: paused or stopped uses the same CPU as an empty `requestAnimationFrame` loop.)
- Not included yet: other forces than the ones above.

## Adding and removing nodes and links

```ts
const { nodeMap, firstNewNode } = view.updateData({
  addNodes: { count: 2, labels: ["Ada", "Grace"] }, // also positions, sizes, colors, labelWeights
  addLinks: [0, 100, 100, 101], // the k-th added node is nodeCount + k
  removeNodes: [3, 7],          // their links go with them
  removeLinks: [12],
  impulse: 0.3,                 // how hard the layout is warmed, 0 to 1 (default 0.3)
  // addNodes.data: values of the node columns for the added nodes (see Search)
});
```

- **Indices.** Everything you pass uses the indices from *before* the call. Afterwards the kept nodes and links close the gaps in their old order, and added ones follow. `nodeMap` and `linkMap` give the new index of every old item, or -1.
- **What stays.** Kept nodes keep their position and movement; the camera does not move; pins, the selection, highlighted and focused links follow their items (`selectionChange` is sent if there is a selection). A running or settled layout is warmed a little; a paused or stopped one stays so. A drag or area selection in progress is cancelled.
- **Impulse.** `impulse` (0 to 1, default 0.3) is the energy the layout is warmed to so the change settles; 0 leaves the layout as it is, so added nodes stay where they were put and kept nodes do not stir. A paused, stopped or switched-off simulation stays so whatever the impulse. A value outside 0 to 1 is a `RangeError`.
- **Where new nodes appear.** At `positions` if given, else next to the nodes they are linked to, else in the middle.
- **How they look.** A style given without `values` or `fn` (for example `{ strategy: "degree" }` or `{ default: true }` for arrows) is applied again to the whole graph. Otherwise kept items keep their look and added ones get `colors` / `sizes` or the default; call the setter again to give them their own. Added nodes are circles without a picture, added links are not highlighted or selected.
- **Errors.** Bad input throws `RangeError` and changes nothing.
- **Cost.** Every call rebuilds the graph on the GPU, so it grows with the size of the graph, not of the change: collect changes into one call, and do not use it for dozens of updates a second on a large graph. Measured in headless Chrome on an integrated GPU, adding or removing 1 to 1000 nodes holds the page for about 6 ms at 10,000 nodes, 33 to 42 ms at 100,000 nodes and 300,000 links, and 70 to 90 ms at 200,000 nodes and 1,000,000 links. With the CPU slowed 4 times: about 30 ms, 0.25 to 0.33 s and 0.8 to 1.1 s. That is up to about half again as long as `setData` for the same graph. Run `node web/update-probe.mjs` to measure your machine.
- **Frameworks.** The wrappers' `data` prop still replaces the graph: when it changes, what `updateData` did is gone. Use `updateData` through `handle.view` and leave the `data` prop as it is.

## Camera and screenshots

```ts
view.fitView();                                        // all nodes, animated (250 ms, 10% free on each side)
view.fitView({ duration: 0, padding: 0 });             // jump, fill the view
view.fitViewToNodes([3, 8, 21], { duration: 500 });
view.fitViewToPoints([0, 0, 100, 50]);                 // world coordinates x0, y0, x1, y1, ...
view.zoomToNode(42, { zoom: 4 });                      // centre a node; keeps the zoom without `zoom`
view.setZoom(2, { duration: 300 });                    // around the middle of the view
view.getZoom();                                        // CSS pixels per world unit
view.worldToScreen(x, y);                              // CSS pixels from the top-left of the canvas
view.screenToWorld(px, py);
view.worldToScreenRadius(r);
view.on("cameraChange", ({ x, y, zoom }) => {});       // once per drawn frame in which the camera moved
const png = await view.screenshot({ scale: 2 });       // twice as many pixels, same view
```

- **The user wins.** Panning, zooming with the wheel or two fingers, or dragging a node stops a running animation where it is, with no jump.
- **The target is fixed when you call.** A fit uses the node positions at that moment. While the layout is still moving the graph, the nodes keep moving after the camera has arrived, so fit again (or wait for `simulationEnd`) when the layout has settled.
- **Padding** is a fraction of the viewport on each side, from 0 up to, not including, 0.5. The automatic fit after `setData` still keeps a fixed 40 pixels.
- **Behaviour change.** `fitView()` used to jump; it now animates. Use `{ duration: 0 }` for the old behaviour. Any camera call turns the automatic fit off.
- **Bad input** (negative or non-finite duration, padding out of range, an unknown node index, an empty list, an odd number of coordinates, a zoom that is not positive) throws a `RangeError` and changes nothing.
- **Screenshots.** `scale` is a positive number; the picture may not exceed 8192 pixels on either side (`RangeError`). Node sizes, link widths and link fade grow with the picture, so a larger screenshot is a sharper copy of the same view, not a wider one. The default scale is 1.
- **Wrappers.** `fitView(options)` and `screenshot(options)` on the handle pass the options on; for the rest use `handle.view`. `cameraChange` is available on the view only.
- Limit: the animation target comes from a position snapshot that can lag the GPU by a few frames while the layout runs.

## Three dimensions

```ts
const view = await SociogramView.create(canvas, { dimensions: 3 });
view.setData({ nodeCount, edges });                    // positionsZ gives nodes a third coordinate

view.setDimensions(2);                                 // and back, animated (800 ms)
view.setDimensions(3, { duration: 0 });
view.dimensions;                                       // 2 or 3

view.setOrbit({ yaw: 40, pitch: 20 }, { duration: 500 }); // degrees: from the right, from above
view.getOrbit();                                       // { yaw, pitch }; undefined in two dimensions
view.resetView();                                      // everything, from the first angle
view.setSpaceOptions({ shading: "flat", depthFade: 0.4, fieldOfView: 60 }); // or `space` in the create options
```

| Pointer | What it does |
|---|---|
| Drag on empty canvas, one finger | turn the graph; let go in motion and it turns on for a moment |
| Shift + drag, two fingers | move the view |
| Wheel, pinch | nearer to, or away from, the node under the pointer |
| Drag a node | moves it parallel to the screen |

With the keyboard, W, A, S and D turn the graph; the other keys work as in [two dimensions](#keyboard-and-screen-readers).

- **Changing over** keeps the nodes, the selection, pins and looks. The graph turns out of the plane and the layout then settles in the new dimension, unless the simulation is paused, stopped or off. Going back flattens it the same way; the depths are kept for the next time.
- **Depth.** Nodes hide what is behind them, nearer ones are larger, and what is further back fades into the background (`depthFade`, 0 to 1, default `0.7`). Where very many links lie on each other they are drawn fainter, so that they do not hide the groups. `fieldOfView` is in degrees, 10 to 120, default 45.
- **The camera** circles around the point in the middle of the view. `zoomToNode` makes that a node. `cameraChange` also has `z`, `yaw` and `pitch`, node drag events have `z`, and `worldToScreen(x, y, z)` and `screenToWorld` take and give it; none of them has it in two dimensions. `worldToScreen` gives `NaN` for a point behind the camera, and `fitViewToPoints` takes points of the plane `z = 0`.
- **Data.** `positionsZ` has one number per node, in `setData` and in `addNodes` (there together with `positions`). A graph with positions but without `positionsZ` starts (almost) flat.
- **Less motion.** When the system asks for it, the change has no animation unless you give a `duration`, and a turn stops when you let go.
- **It needs WebGPU.** Without it the graph is shown in two dimensions, and the console says so once per call; check `view.dimensions`.
- **Looks.** Node shapes, icons and pictures face the camera; circles without a picture are spheres. Curves bend on screen, so they show from every side, and a click follows the curve you see. Arrows fade on links that are hardly longer than the arrow, because they would hide the nodes.
- **Clusters** gather in space too. A place in `positions` can have a third number: `{ Sales: [-400, 0, 200] }`; without it `z` is 0.
- **Labels** go with their nodes: the label of a node that others hide disappears once it has been hidden for 0.3 seconds, and labels at the back are fainter, like the nodes there. They come and go softly, so turning the graph does not make them flicker. The hovered, focused and selected nodes and those in `ids` always keep their label. Cluster names and annotations are always shown.
- **The rectangle and the lasso** select what is where on screen, also behind other nodes.
- **Collision** has the same settings as in two dimensions and goes on when the graph changes over. With the default forces nodes hardly ever overlap in space, so it is for large nodes, weak `repulsion` and tight clusters. It makes a step of 100,000 nodes about 10 ms longer (Intel UHD Graphics). Where very many nodes lie on each other, a step looks at some of them at a time, so that it does not hold up the page.
- In the wrappers: `dimensions` and `space` are props. The graph begins in the `dimensions` it is given, and a change later is animated. Keep the `space` object stable, as a new one is applied again. They also work in `options`, which are read when the view is created and give way to the props. For the rest use `handle.view`.

## Colours and sizes

```ts
view.setNodeColors({ strategy: "categorical", values: topics, palette: ["#5b8def", "#f5a524", "#3ccf91"] });
view.setNodeColors({ values: scores });                       // numbers: a gradient (strategy chosen for you)
view.setNodeColors({ strategy: "map", values: status, map: { active: "#4caf50", closed: "#f44336" }, unknown: "#888" });
view.setNodeColors({ strategy: "degree", palette: ["#ffffff", "#3f51b5"] });
view.setNodeColors({ values: scores, fn: (v) => (v > 10 ? "tomato" : undefined) });
view.setNodeSizes({ strategy: "auto", values: importance, range: [2, 15] });   // pixels
view.setNodeSizes({ strategy: "degree" });
view.setLinkColors({ strategy: "count", palette: ["#2b55a8", "#ff9583"] });    // parallel links
view.setLinkWidths({ strategy: "sum", values: weights, range: [1, 8] });
view.setNodeColors(undefined);                                // back to the colours of the data
```

The same objects can come with the data (`setData({ nodeCount, edges, nodeColors: { ... }, linkWidths: { ... } })`), which is the way to use them from the React, Vue and Web Component wrappers: put them in the `data` prop.

| | Strategies |
| --- | --- |
| `setNodeColors` | `single`, `categorical`, `continuous`, `map`, `degree`, `preciseDegree`, `linkDirection`, `direct` |
| `setNodeSizes` | `single`, `auto`, `degree`, `preciseDegree`, `direct` |
| `setLinkColors` | `single`, `sum`, `average`, `count`, `categorical`, `direct` |
| `setLinkWidths` | `single`, `sum`, `average`, `count`, `direct` |

- **Values.** There are no data tables here, so a "column" is an array: one entry per node for node strategies, one per link (in the order of `edges`) for link strategies. `values` may hold numbers, text, booleans or `null`.
- **Without `strategy`.** Colours of nodes: `fn` gives `direct`, a `map` gives `map`, numbers give `continuous`, text gives `categorical`, links give `degree`, else `single`. Sizes of nodes: `fn` gives `direct`, numbers give `auto`, links give `degree`, else `single`. Colours and widths of links: `fn` gives `direct`, numbers give `sum`, text (colours only) gives `categorical`, links give `count`, else `single`.
- **What they do.** `categorical` gives each distinct value a colour of the palette (it cycles when the palette is shorter; numbers are split into equal-width buckets, one per colour). `continuous` blends along the palette (text is ranked in sorted order). `map` looks values up in your object. `degree` uses the number of links of a node, cut at the 5th and 95th percentile so a hub does not flatten everyone else; `preciseDegree` does not cut. `linkDirection` needs 3 colours: only a source, both, only a target. `auto` size scales numbers on a symmetric log into `range` (default 2 to 12 pixels). `sum`, `average` and `count` combine all links between the same two nodes, in either direction, and every one of them gets the result (link `range` default 1 to 6 pixels). `direct` takes colours or pixel sizes from `values` or `fn`.
- **Colours.** CSS strings (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `hsl()`, and names like `tomato` in a browser) or `[r, g, b, a]` from 0 to 1. A value that is not a colour (or a size that is not a number of at least 0) gets the `unknown` colour (`default` size or width). Palettes and the default colours are this library's own.
- **Errors.** An unknown strategy or option, `values` of the wrong length, a missing `values`, a bad colour in a palette or map, a `range` that is not `[min, max]` with `0 <= min <= max`: `RangeError`, and nothing changes. With data, a bad style leaves the previous graph in place.
- **New data** starts from its own colours and sizes again; the strategies are not kept.
- **Size and picking.** Hover and click radius follow the largest node, so bigger nodes stay easy to hit.
- **Cost.** The numeric work runs in the engine, once per call, and the frame cost does not change. At 100,000 nodes and 300,000 links in headless Chrome (integrated GPU, median of 3 calls, one run): a node setter takes 4 to 5 ms and a link setter 20 to 42 ms; with the CPU slowed 4 times (a rough stand-in for a weak laptop) 22 to 34 ms and 142 to 226 ms. A `fn` over 100,000 nodes takes 9 ms (71 ms slowed). The page is blocked for that long.
- **Outliers.** `quantileExtent: [low, high]` (0 to 1) on a node colour or size cuts the scale at those quantiles, for `continuous`, `auto`, `degree` and `preciseDegree`. `degree` uses `[0.05, 0.95]` when left out. Values beyond an end are drawn as that end.

## Link styles

```ts
view.setLinkStyles({ values: kinds, fn: (k) => (k === "weak" ? "dashed" : "solid") });
view.setLinkStyles({ default: "dotted" });                 // every link
view.setLinkArrows({ values: directed });                  // one boolean per link
view.setLinkOptions({ curved: true, gradient: true });
view.setLinkOptions({ opacity: 0.6, widthScale: 2 });
view.setLinkStyles(undefined);                             // all solid again
```

Like colours, strokes and arrows can come with the data (`linkStyles`, `linkArrows`) and are given one entry per link in the order of `edges`. The look shared by all links can also be set at start (`links` in the create options).

| Link option | Default | |
| --- | --- | --- |
| `curved` | `false` | a rational quadratic curve; a link back the other way bends to the other side |
| `curveSegments` | `"auto"` | 2 to 64; automatic is 19 up to 20,000 links, then 14, 10 and 6 above 100,000 |
| `curveWeight`, `curveDistance` | 0.8, 0.5 | shape of the curve; distance of the control point in link lengths |
| `arrowScale` | 1 | arrows sit in the middle of the link and grow with its width |
| `opacity`, `widthScale` | 1, 1 | applied on top of each link's own colour and width |
| `scaleWithZoom` | `false` | widths follow the square root of the zoom (like node sizes) and dashes are measured in world units |
| `dashLength`, `dashGap` | 8, 4 | pixels; dots are as long as the link is wide |
| `gradient` | `false` | colour from the source node to the target node |

- Strokes are `"solid"`, `"dashed"`, `"dotted"` (or 0, 1, 2); anything else gets the `default`. A bad value, unknown option, or list of the wrong length throws a `RangeError` and changes nothing. New data clears strokes and arrows; the shared look stays.
- Clicking a link follows the curve you see. Dashes on curves are only about evenly spaced.
- **Cost.** Links with nothing special (straight, solid, no arrow, default look) use the same simple shader as before. Measured with 100,000 nodes and all 300,000 links drawn (link fade off) on an integrated Intel GPU in headless Chrome, where the picture is already limited by pixel fill at about 5 frames per second: median frame time 201 ms before this feature and 202 ms after (6 interleaved runs each; frames per second 4.7 to 5.2 before, 4.3 to 5.5 after, with the same spread). In the same scene, medians of 3 runs: dashed about 5.8, arrows 5.0, curved with automatic segments 4.5, curved with 19 segments 4.2. A scene limited by vertex work instead of pixels may pay more for curves.
- Not included yet: hovering, focusing and click events on links, and arrow shapes or colours.

## Node shapes and pictures

```ts
view.setNodeShapes({ values: kinds });                 // "account", "person", "organization", "media", "square", ...
view.setNodeShapes({ values: scores, fn: (v) => (v > 10 ? "star" : "circle") });
view.setNodeImages({ values: avatarUrls });            // one URL per node, or nothing
view.setNodeImages({ values: avatarUrls, size: 12, ring: 0.2, badge: false });
await view.whenImagesLoaded();
view.on("imageError", ({ url, error }) => {});
view.setNodeImages(undefined);                          // no pictures
view.setNodeShapes(undefined);                          // circles again
```

Both can come with the data (`nodeShapes`, `nodeImages`), which is how the React, Vue and Web Component wrappers use them (`data` prop).

| Shape | Number | |
| --- | --- | --- |
| `circle`, `square`, `triangle`, `diamond`, `pentagon`, `hexagon`, `star`, `cross`, `none` | 0 to 8 | `account` is another name for `circle` |
| `person`, `organization`, `media` | 9 to 11 | a circle in the node colour with a white icon (dark on very light colours) |

- **Shapes.** Values may be names or numbers. Any other text gets a drawable shape (`circle` to `cross`) in turn, in order of first appearance. Missing or invalid values get `default` (circle). Icons appear once a node is at least 14 pixels across; smaller typed nodes are plain circles. Hover and click use a circle of the node size.
- **Pictures.** Cut round, with a ring in the node colour (`ring`, 0 to 0.9, default 0.16) so group colours stay visible. `fit: "auto"` (default) crops pictures of accounts and persons (`cover`) and shows logos of organizations and media whole on white (`contain`). Large pictures of person, organization and media nodes carry a small type icon in the corner (`badge`). `hideShape: false` keeps the shape visible around the picture. `size` or `sizes` set picture radii in pixels at zoom 1, like node sizes; by default a picture is as large as its node. Below 14 pixels across the node is drawn without its picture.
- **Loading.** The browser fetches 8 pictures at a time, without cookies or referrer. One that fails (missing, or from another origin without CORS headers) leaves the node as it is and raises `imageError`. Equal URLs are fetched once; at most 4,096 different pictures are shown (an atlas of up to 64 MB of GPU memory, sized to what is needed). New data cancels downloads still running. Pictures are stored at 64 x 64 pixels and have no mipmaps, so they look soft when very large and can shimmer when small.
- **Your data decides what is contacted.** Image URLs in the data make the browser request those addresses. Social media avatar URLs often expire or refuse cross-origin use; serve them through your own server.
- **Cost.** A graph of plain circles uses the same shader as before: at 100,000 nodes the median of 8 alternating runs was 57.0 frames per second both before and after this feature. Other shapes cost more per pixel. Measured with 100,000 nodes on an integrated Intel GPU in headless Chrome: eight mixed shapes 25 to 28 fps against 56 to 57 for circles of the same size; with larger nodes, circles 21 to 23 fps, typed icons about 6.7 and 500 different pictures about 6.7 (loading them took 0.4 seconds). Graphs of a few thousand nodes are far from these limits.
- Bad options throw a `RangeError` and change nothing.

## Hovering and clicking links

```ts
view.on("linkHover", (index) => {});                 // a link index, or null
view.on("linkClick", ({ index, source, target, clientX, clientY }) => {});
view.on("linkContextMenu", (e) => {});               // the browser menu is suppressed while someone listens
view.setFocusedLink(12);                             // draw it wider; null clears it
view.setLinkOptions({ hoverColor: "#ff5a30", hoverWidthIncrease: 3, hoverCursor: "pointer" });
view.setLinkOptions({ hover: false });               // do not look for the link under the pointer at all
```

| Option | Default | |
| --- | --- | --- |
| `hover` | `true` | find the link under a resting pointer: highlight and `linkHover` |
| `hoverColor` | `null` | colour of a hovered link; `null` keeps its own |
| `hoverWidthIncrease` | 5 | pixels added to a hovered link |
| `focusWidthIncrease` | 5 | pixels added to the focused link |
| `hoverCursor` | `"auto"` | CSS cursor over a hovered link (`"auto"` leaves it alone) |

- **What counts as under the pointer.** The link nearest to the pointer within 6 drawing-buffer pixels of its drawn edge, so a wide link is easier to hit. It follows the curve. A node always wins over a link at the same spot (no link hover, no `linkClick`, no `linkContextMenu`). The index is the position in your `edges`.
- **Hover waits.** The search starts when the pointer has rested for 50 ms, and at most every 80 ms while the picture moves under a resting pointer (layout, zoom, animations). Nothing is searched during a drag or while the pointer is over a node.
- **Clicks.** `linkClick` fires for a click (not a drag) that is not on a node. Clicking a link still selects it with its two nodes, as before. A tap on a touch screen is a click: touch has no hover, so use `linkClick` there. `linkContextMenu` suppresses the browser menu only when it is on a link and someone listens.
- **Focus.** `setFocusedLink(index)` throws a `RangeError` for an index that is not a link of the current data; new data clears the focus and any hover. Both are drawn on top of the other links, wider, and are not dimmed by a selection.
- **Cost.** The search looks at every link. To keep that cheap, the engine uses grids over the links when it has seen a search take longer than 12 ms on this machine and the layout is not moving the nodes. A grid is built once for a set of positions (about 0.1 s for 300,000 links, 0.2 s for 1,000,000; several times that on a slow CPU, once) and then finds the link in a fraction of a millisecond. If grids turn out not to be at least 30% faster, as with links that run across the whole picture, they are given up for that data. Measured in headless Chrome on an integrated GPU machine, per search, with the CPU slowed 4 times (a rough stand-in for a weak laptop) in brackets: 300,000 short links 3.3 ms (27 ms) scanning, 0.1 ms (0.4 ms) with grids; 1,000,000 short links 14 ms (83 ms) scanning, 0.2 ms (1.4 ms) with grids; 300,000 links up to a whole row long 6.5 ms (41 ms), 2.4 ms (12 ms) with grids; 300,000 links between random positions 9 ms (128 ms), where grids do not help and are given up. Curved links cost more (short ones: 6.8 ms and 46 ms scanning). Building a grid once holds the page for the times above, longer for curves: 1.2 s for 300,000 curved links on the slowed CPU. `hover: false` switches the search off.
- Links can only be hovered with a mouse; the keyboard goes from node to node, not to links; `setFocusedLink` and the `linkClick` data cover that from your own controls.

### Highlighting links, and what a click selects

```ts
view.setHighlightedLinks([3, 4]); // every other link is greyed out; [] greys all; null restores
view.setSelectLinkOnClick("single"); // true (default) | "single" | false; also a create option
```

- Highlighting is independent of the selection and of `dimUnselected`, and leaves nodes alone. With both a selection and a highlight, a link stays bright only if both keep it. Hovered and focused links are never greyed. New data clears the highlight, and an unknown index throws a `RangeError` and changes nothing.
- `selectLinkOnClick`: `true` selects the link and its two nodes; `"single"` selects the link alone (so every node is dimmed); `false` leaves the selection as it is when a link is clicked. Shift adds and Alt removes, as for nodes. `linkClick` fires in all three cases. It has no effect with `clickSelection: "none"`, and `"neighbours"` only applies to nodes.

## Labels

```ts
view.setData({
  nodeCount: 3,
  edges: [0, 1, 1, 2],
  labels: ["Ada", "Grace", "Alan"],        // one text per node
  labelWeights: [3, 9, 5],                  // optional: higher is labelled first
});
view.setLabels({ maxLabels: 50, dynamic: 20, ids: [0], unselectedOpacity: 0.2 });
view.setAnnotations([{ x: 0, y: 0, text: "Start here" }]);   // a text at a world position
view.setFocusedNode(2);                     // always labelled (zoomToNode sets it too)
const png = await view.screenshot({ scale: 2, labels: true }); // labels are drawn into the picture
```

```css
.graph { /* all optional, set on the canvas or any parent */
  --sociogram-label-color: #e6ebf5;
  --sociogram-label-font: 12px system-ui, sans-serif;   /* shorthand: size and family */
  --sociogram-label-background: transparent;
  --sociogram-label-padding: 1px 4px;
  --sociogram-label-radius: 3px;
  --sociogram-label-shadow: 0 0 3px rgba(0, 0, 0, 0.85);
  --sociogram-label-offset: 2px;                        /* gap between a node and its label */
}
```

- **Which nodes get a label.** In this order: the hovered node, the focused node, the nodes in `ids` (all while they are on screen), then the `maxLabels` heaviest nodes on screen (default 100), then up to `dynamic` more spread evenly over the screen (the heaviest node of each cell of a grid). Weight is `labelWeights`, else `sizes` if you gave them, else the number of links.
- **Overlap.** A label that would cover one with a higher priority is hidden, so a crowded area shows its heaviest labels instead of a mess. Zoom in to see more.
- **Selection.** While a selection is active, selected nodes are labelled first (at most `maxSelected`, default 100, switch `showSelected`), and the other labels are shown dimmed at `unselectedOpacity` (default 0.2) unless `showUnselected` is `false`.
- **Options.** `show`, `maxLabels`, `dynamic`, `ids`, `showHovered`, `showFocused`, `showSelected`, `maxSelected`, `showUnselected`, `unselectedOpacity`. `setLabels` changes only what you pass; `getLabelOptions()` reads them all. They can also be given as `labels` in the create options (or `options.labels` in the wrappers). A bad value or unknown key throws a `RangeError` and changes nothing. Unknown indices in `ids` are ignored.
- **Data.** `labels` needs one string per node and `labelWeights` one finite number per node, or `setData` throws a `RangeError` and keeps the previous graph. The `labels` array is not copied: do not change it after passing it. New data drops the focused node and the weights.
- **Screenshots.** The labels that are on screen are drawn into the picture with the page's font and colours, scaled with `scale`. Pass `labels: false` to leave them out. The text shadow and the border radius are not drawn, only the text and a solid background.
- **Cost.** Labels are plain DOM elements without pointer events, created only once you use labels, and recomputed only when the camera, the selection, the hovered node, the size or the node positions change. A still graph costs nothing. Measured at 100,000 nodes with the camera moving every frame (headless Chrome, integrated GPU): 100 labels 122 to 140 frames per second against 139 to 144 without labels; 300 labels plus 100 dynamic 79 to 104. While labels are on, node positions are read from the GPU every 2 frames instead of 6, so labels can trail nodes by a frame or two while the layout is hot. In three dimensions, turning 100,000 nodes with 100 labels costs about 6 ms of each frame.
- Not included yet: rich text and label click events. Clusters are named too: see [Clusters](#clusters).

## Clusters

```ts
view.setData({
  nodeCount, edges,
  clusters: { values: nodes.map((n) => n.team), strength: 0.05 }, // also in setClusters(spec)
});
view.setClusters({ values, positions: { Sales: [-400, 0], Dev: [400, 0] }, labels: { minSize: 30 } });
view.setClusters(null); // remove them
```

- **Values.** One per node. Nodes with equal values (compared as text, so `7` and `"7"` are one cluster) form a cluster; `null`, `undefined` and `NaN` mean no cluster. At most 65,536 clusters.
- **Pull.** While the layout runs, every node is pulled toward the centre of its cluster. `strength` (0 to 1000, default 0.05) sets how hard; 0 changes nothing, and around 0.3 already packs clusters into dense balls. Unclustered nodes are not pulled. A settled layout is warmed so the nodes move.
- **Fixed places.** `positions` pins a cluster's centre to a world position by cluster name (`[x, y]`, or `[x, y, z]` for [three dimensions](#three-dimensions)); other clusters gather where their nodes are. A name no node has is a `RangeError`.
- **Names on screen.** Each cluster is named at its centre in the label layer, larger and bold, ahead of node labels (a node label that would cover one is hidden). `labels: false` turns names off; `labels: { minSize }` hides the name of a cluster whose radius on screen is under `minSize` CSS pixels (default 24). The look comes from the label CSS variables; there is no separate size or colour option yet. Names appear in screenshots too. `getClusterNames()` lists them by cluster number.
- **Changing the graph.** `setData` replaces the clusters with the ones in the new data (none if it has no `clusters`). `updateData` keeps them: added nodes go in the cluster named in `addNodes.clusters` (an existing name, else `RangeError`), or in none.
- **Errors.** Bad input throws `RangeError` and changes nothing.
- **Cost.** Native, 100,000 nodes and 300,000 links on an integrated GPU: 15.2 ms per layout step with no clusters, 15.1 ms with 20 and 15.2 ms with 5,000 (`cargo run --release -p sociogram-gpu --example bench_layout -- 100000 3 64 1 <clusters>`). In headless Chrome the frame rate at that size was unchanged (about 132 frames per second in all three cases, which is the display rate and does not isolate the layout) and `setData` took about 15 ms longer with clusters. In three dimensions a step takes 11.7 ms without clusters, 12.1 ms with 12 and 12.2 ms with 1,000. Not measured: other GPUs, and clusters that cover millions of nodes.

## Search

```ts
view.setData({
  nodeCount, edges, labels,
  nodeData: { team: people.map((p) => p.team), city: people.map((p) => p.city) },
});

const { rows, totalCount } = await view.searchNodes("ada", { limit: 8 }); // [{ index, label, team, city }]
const indices = await view.findNodes("ada", { fields: ["team"] });        // every match
await view.findNodes("Ada Lovelace", { match: "exact", reveal: true });   // and move the camera there
view.setSelection(indices);                                               // search itself selects nothing
```

- **Data.** `nodeData` holds columns about the nodes, each with one entry per node; `labels` is the column `"label"`, so search works with labels alone. `setNodeData(columns)` replaces them, `updateData` keeps them (values for added nodes go in `addNodes.data`; a column left out stays empty), new data replaces them. Columns are not copied: do not change them afterwards, call `setNodeData` again. `label` and `index` cannot be column names.
- **`searchNodes` and `findNodes`.** The first returns rows and `totalCount` (matches before `limit` and `offset`), at most 100 rows unless `limit` says otherwise; `returnFields` chooses the columns. The second returns node indices only, all of them unless `limit` says otherwise.
- **Matching.** `fields` (default all), `match`: `"contains"` (default), `"startsWith"` or `"exact"`, and `caseSensitive` (default `false`). Numbers and booleans are matched as text, a `Date` as its ISO text; `null`, `undefined` and `NaN` never match. A blank query finds nothing.
- **Order.** `orderBy: "relevance"` (default) puts whole values first, then values that start with the query, then ones where a word does, then the rest; equals stay in node order. `"index"` is node order.
- **Camera.** `reveal: true` or `{ zoom, duration }` moves to the result: a single match is zoomed to (zoom 3 unless given), several are all fitted into the view, none leaves the camera alone. All matches count, not only the page returned. The selection is not changed.
- **Giving up.** A search rejects with an `AbortError` when its `signal` aborts, when the data changes under it or when the view is destroyed. While someone types, abort the previous search before starting the next.
- **Errors.** An unknown column or option, or a bad value, rejects with a `RangeError`.
- **Cost.** The scan runs in slices of about 8 ms so the page keeps drawing. Measured with 3 columns in Node.js 24 on a laptop (`node web/search-bench.mjs`): at 100,000 nodes the first query takes about 110 ms and later ones 10 to 40 ms; at 1,000,000 nodes about 760 ms and 90 to 320 ms. The first query also prepares lower-cased text, and is the one that can stall: its longest block was about 40 ms at 100,000 nodes and 120 ms at 1,000,000, against 8 to 25 ms afterwards. The prepared text stays in memory until the data changes.
- For a ready-made box see [Search box](#search-box). There is no fuzzy matching.

## Search box

```ts
import { defineSociogramSearch } from "sociogram/search";
defineSociogramSearch();                      // once, in the browser

const box = document.querySelector("sociogram-search")!;
box.view = view;                              // or in HTML: <sociogram-search for="graph"></sociogram-search>
box.resultFields = { label: "Name", team: "Team" };
box.addEventListener("select", (e) => console.log((e as CustomEvent).detail.index));
```

A Web Component, so it works in every framework; it is bundled only if you import it. `for` names a `<sociogram-view>` element (or any element with a `view` property) by its id.

React and Vue have a component with the same settings as props (safe in Next.js and Nuxt):

```tsx
import { SociogramSearch } from "sociogram/react/search";

const [view, setView] = useState<SociogramView>();
<Sociogram data={data} onReady={setView} />
<SociogramSearch view={view} selectNeighbors onSelect={({ index }) => console.log(index)} />
```

```vue
<script setup lang="ts">
import { SociogramSearch } from "sociogram/vue/search";
const view = shallowRef<SociogramView>(); // a view must not be made reactive
</script>
<template>
  <Sociogram :data="data" @ready="(v) => (view = v)" />
  <SociogramSearch :view="view" select-neighbors @select="onSelect" />
</template>
```

Events are `onResults`, `onSelect`, `onEnter`, `onSelectAll`, `onClear`, `onSearchError` in React and `@results`, `@select`, `@enter`, `@select-all`, `@clear`, `@search-error` in Vue.

| Property | Default | |
|---|---|---|
| `fields` | all | columns to search |
| `resultFields` | the label | columns a result shows; `{ column: title }` adds titles |
| `match`, `caseSensitive` | `"contains"`, `false` | as in [Search](#search) |
| `placeholder`, `disabled` | `"Search..."`, `false` | also attributes |
| `minSearchLength`, `debounceTime` | `2`, `300` ms | when a search starts |
| `limit`, `maxVisibleItems` | `50`, `10` | results listed, and visible before scrolling (fewer when they are higher than `--sociogram-search-max-height`, 420px by default, or than the window has room for) |
| `highlightMatch`, `truncateLength` | `true`, `50` | mark the match; characters shown around it (`0`: all) |
| `zoom`, `duration` | `3`, `250` ms | camera move to a picked node; `zoom: 0` leaves the camera |
| `focusOnSelect` | `true` | give the picked node the focus label |
| `selectNeighbors` | `false` | also select the linked nodes, and show them all (`view.getNeighbors(i)` is the same list) |
| `showFooter` | `false` | number of matches and "Select all results" |
| `noResultsText`, `openUpwards` | `"No results found"`, `false` | `null` shows nothing |
| `renderResult` | | `(row, query) => Node \| string`; a string is shown as text, never as HTML |

Events: `results`, `select` (`{ index, row, neighbors }`), `enter`, `selectall`, `clear`, `searcherror`. Methods: `focus()`, `blur()`, `clear()`, `close()`. Keys: arrows move in the list, Enter picks, Escape closes and then empties.

Style it with `--sociogram-search-color`, `-background`, `-border`, `-radius`, `-accent`, `-hover`, `-match-color`, `-match-background`, `-max-height` (of the list), `-z-index`, or `::part(input)`, `::part(panel)`, `::part(option)`, `::part(footer)`. Colours follow the page's `color-scheme`.

Removing the box from the page gives its search up, and a view that was destroyed is left alone. If the data changes while results are listed, picking one searches again rather than acting on old node numbers.

## Legends

Three legends describe the colours and sizes chosen with [Colours and sizes](#colours-and-sizes), and follow the graph when they change. They are built from the same numbers the engine colours with.

| Element | React and Vue component | Shows |
| --- | --- | --- |
| `<sociogram-type-color-legend>` | `SociogramTypeColorLegend` | categories with their colour and count (`categorical`, `map`, numeric buckets, `linkDirection`) |
| `<sociogram-range-color-legend>` | `SociogramRangeColorLegend` | a gradient and its two ends (`continuous`, `degree`, link `sum`, `average`, `count`) |
| `<sociogram-size-legend>` | `SociogramSizeLegend` | three shapes: smallest, half way, largest (node sizes, link widths) |

```ts
import { defineSociogramLegends } from "sociogram/legend";
defineSociogramLegends();                 // once, in the browser

legend.view = view;                       // or <sociogram-size-legend for="graph">, naming a <sociogram-view id="graph">
```

```tsx
import { SociogramTypeColorLegend } from "sociogram/react/legend"; // Vue: "sociogram/vue/legend"

<SociogramTypeColorLegend view={view} label="Teams" onSelect={({ nodes }) => setPicked(nodes.length)} />
```

A click selects the nodes a part stands for (one category, or everything at one end of the scale); a second click clears. For link legends it selects the nodes at either end of those links, so other links between them light up too.

| Setting | Default | |
| --- | --- | --- |
| `useLinksData` | `false` | describe link colours or widths |
| `selectOnClick`, `enableEvents` | `true` | |
| `preserveSelectionOnUnmount` | `false` | keep the selection when the legend is removed |
| `label`, `labelResolver` | | a title; `labelResolver(channel)` wins |
| `labelFormatter` | | text of a value or category |
| `noDataMessage` | `"No data"` | `null` shows nothing |
| Type: `maxDisplayedItems`, `expanded` | `15`, `false` | "show more" |
| Type: `resetSelectionOnCollapse` | `true` | |
| Type: `sortBy`, `sortOrder` | data order | `"count"` or `"label"`; `"asc"` or `"desc"` |
| Type: `hideUnknown`, `alignRight` | `true`, `false` | |
| Type: `overrideItems` | | your own `{ label, color, key?, count? }` rows |
| Range and size: `extentLabels`, `showSublabels`, `minSubLabel`, `maxSubLabel` | `false`, `"min"`, `"max"` | |
| Range: `useDiscreteColors`, `steps`, `overrideColors` | `false`, `10` | |
| Size: `overrideExtent`, `hideWhenSizeMoreThan` | | numbers shown; hide when the largest shape is wider (px) |

Events: `legendclick`, `legendhover`, `minclick`, `maxclick`, `select` (`{ pick, nodes }`), `showmoreclick`. In React and Vue: `onClick`, `onHover`, `onMinClick`, `onMaxClick`, `onSelect`, `onShowMoreClick`. Each legend is a small card; style it with `--sociogram-legend-background`, `-color`, `-border`, `-radius`, `-shadow`, `-padding`, `-accent`, `-hover`, `-active`, `-shape`, `-bar-height`, or `::part()`. Colours follow the page's `color-scheme`.

A legend of your own can read the same data: `view.getLegend("nodeColor" | "nodeSize" | "linkColor" | "linkWidth")`, `view.getLegendNodes(channel, { category } | { end: "min" | "max" })`, and `view.on("styleChange", ...)`.

- Colours and sizes given directly (`direct`, `fn`, or the `colors` and `sizes` of the data) have no scale, so there is nothing to show unless you pass `overrideItems`.
- The scale of a style with `values` stays as it was applied when nodes are added or removed, because the kept nodes keep their colours. Added nodes are not counted.

## Histogram

`<sociogram-histogram>` shows how a number is spread over the nodes, and picking a range on it selects the nodes in it.

```ts
import { defineSociogramHistogram } from "sociogram/histogram";
defineSociogramHistogram();                  // once, in the browser

histogram.view = view;
histogram.accessor = "followers";            // a column of setNodeData; or metric = "degree"
```

```tsx
import { SociogramHistogram } from "sociogram/react/histogram"; // Vue: "sociogram/vue/histogram"

<SociogramHistogram view={view} accessor="followers" label="Followers" onSelection={({ selection }) => setRange(selection)} />
```

Drag to pick a range, drag it to move it, drag an edge to stretch it, click a bar to take it alone, click the range to drop it. With the chart focused, arrows move the range, Shift+arrows stretch it and Escape drops it.

**Several histograms combine:** the selection is the nodes that are in every range. Selecting in any other way (a node, a legend, empty space, `setSelection`) drops all ranges. The same mechanism is open to filters of your own: `view.setFilter(name, nodes, links?)`, `view.getFilters()` and the `filterChange` event.

| Setting | Default | |
| --- | --- | --- |
| `accessor`, `values`, `metric` | | a node column, the numbers themselves, or `"degree"` |
| `useLinksData` | `false` | `values` has one number per link; a range selects the nodes at their ends and greys the other links |
| `barCount`, `dataStep` | `30` | number of bars, or their width in values |
| `customExtent`, `useQuantiles` | `false` | ends of the axis; with quantiles the end bars hold the outliers, and their ends read `≤` / `≥` |
| `allowSelection`, `stickySelection` | `true` | ranges can be picked; they snap to bar edges |
| `initialSelection` | | `[start, end]` applied once the data is there |
| `preserveSelectionOnUnmount` | `false` | keep the filter when the histogram is removed |
| `highlightSelectedData` | `true` | draw the selected part of every bar |
| `useSymlogScale` | `false` | logarithmic bar heights, so small bars stay visible beside a large one |
| `barPadding`, `barRadius`, `minBarHeight` | `0.1`, `1`, `2` | |
| `formatter`, `label`, `noDataMessage`, `filterId` | | `noDataMessage: null` shows nothing |

Events: `brush` while dragging and `selection` when done (`{ selection, manual }`), and `barhover` (`{ rangeStart, rangeEnd, count }`); `onBrush`, `onSelection`, `onBarHover` in React and Vue. Methods (also on a `ref`): `getCurrentSelection()`, `setSelection([start, end] | undefined)`, both in values. Style it with `--sociogram-histogram-background`, `-color`, `-border`, `-radius`, `-shadow`, `-padding`, `-height`, `-accent`, `-bar`, `-lit`, `-dim`, or `::part()`.

- When there are fewer whole numbers than bars, each whole number gets its own bar.
- A range is kept as values when nodes are added or removed, and dropped if the new numbers no longer reach it.
- Only numbers are binned; for dates there is the [timeline](#timeline), and text is not binned.

## Timeline

`<sociogram-timeline>` shows when nodes or links came about. A range of time picked on it selects what is in it, and the play button moves that range along, so the network can be watched changing.

```ts
import { defineSociogramTimeline } from "sociogram/timeline";
defineSociogramTimeline();                   // once, in the browser

timeline.view = view;
timeline.accessor = "joinedAt";              // a column of setNodeData

// or a time per link, such as when each interaction took place:
timeline.useLinksData = true;
timeline.values = interactionTimes;
```

```tsx
import { SociogramTimeline } from "sociogram/react/timeline"; // Vue: "sociogram/vue/timeline"

<SociogramTimeline view={view} accessor="joinedAt" label="Joined" onSelection={({ selection }) => setPeriod(selection)} />
```

It is used like the [histogram](#histogram), shares its settings, and combines with histograms: the selection is what is in every range. These settings differ or are new:

| Setting | Default | |
| --- | --- | --- |
| `mode` | | `"time"` or `"number"` (years, steps); left out, `Date`s and text are times and numbers are numbers |
| `barCount` | `250` | at most this many bars; for times the bars get a round length (an hour, a day, a week, ...) |
| `dataStep` | | length of a bar, for times in milliseconds |
| `customExtent`, `initialSelection` | | take times too: `["2026-01-01", "2026-03-31"]`, both days included |
| `showAnimationControls` | `true` | the play/pause button |
| `animationSpeed` | `50` | milliseconds per step; a step is one bar |
| `animationMode` | `"window"` | `"window"`: the range moves; `"cumulative"`: its start stays and it grows |

Methods (also on a `ref`): `getCurrentSelection()` and `setSelection([start, end] | undefined)`, in `Date`s for times, and `play()`, `pause()`, `stop()` (back to the range before `play`) and `isPlaying()`. Events: `brush`, `selection` and `barhover` as on the histogram, and `animationplay`, `animationpause`, `animationtick` (`{ selection, playing }`); `onAnimationPlay` and so on in React and Vue. Style it with `--sociogram-timeline-background` and the other variables of the histogram.

- **Times** are `Date`s, milliseconds since 1970 (with `mode="time"`), or ISO 8601 text such as `2026-03-05` or `2026-03-05T14:30Z`, which is also what the Excel loader makes of dates. Text like `01/02/2026` is left out rather than guessed at: is it January or February?
- Everything is in UTC: text without a zone is read as UTC, and labels are shown in UTC, in the language of the browser.
- Without a range, `play()` starts with a tenth of the axis. Picking a range, or selecting anything elsewhere, stops the animation.
- With `useLinksData`, links outside the range are greyed even between two selected nodes; this holds for the histogram as well. For filters of your own: `view.setFilter(name, nodes, links)`.

## Load JSON, CSV, Excel, Parquet and Arrow files

```bash
                               # sociogram/loaders/json needs nothing
npm install papaparse          # for sociogram/loaders (CSV, TSV)
npm install read-excel-file    # for sociogram/loaders/excel (.xlsx), 9.3.21 or later
npm install hyparquet          # for sociogram/loaders/parquet
npm install @uwdata/flechette  # for sociogram/loaders/arrow (Arrow, Feather)
```

```ts
import { loadGraph } from "sociogram/loaders";
import { loadExcelGraph } from "sociogram/loaders/excel";
import { loadJsonGraph } from "sociogram/loaders/json";
import { loadParquetGraph } from "sociogram/loaders/parquet";
import { loadArrowGraph } from "sociogram/loaders/arrow";

const { data, ids, linkData, report } = await loadGraph({
  links: linksFile,                 // a File or Blob, one row per link
  nodes: accountsFile,              // optional, one row per node
  columns: { id: "id", source: "from", target: "to", label: "name" },
});
view.setData(data);                 // nodes, links, labels, searchable columns
view.setLinkWidths({ strategy: "sum", values: linkData.weight as Float64Array });

// One workbook with two sheets:
await loadExcelGraph({ nodes: { file, sheet: "accounts" }, links: { file, sheet: "follows" } });

// JSON: a file, an address, or objects you already have.
await loadJsonGraph("/api/graph", { request: { headers: { authorization: `Bearer ${token}` } } });
await loadJsonGraph({ nodes: [{ id: "a", profile: { city: "Bogor" } }, { id: "b" }], links: [{ source: "a", target: "b" }] });

// Parquet and Arrow: the same input as CSV.
await loadParquetGraph({ nodes: "/accounts.parquet", links: "/follows.parquet" });
await loadArrowGraph({ nodes: accountsFile, links: linksFile });
```

The libraries are optional: nothing of them is installed or bundled unless you import the entry that uses it.

- **JSON.** Takes `{ nodes, links }` (or `edges`), or a list of links alone; `nodes` and `links` may each be a list, a file or an address. Nested objects become columns such as `profile.city`, lists become JSON text, and types stay as the JSON has them. Whole numbers too long for JavaScript (an ID of 19 digits) are kept exactly, as texts. In objects that were already parsed such an ID has been rounded, so it is refused: let the loader read the response, or send IDs as texts. At most 1,000 columns and 50 million cells. Not read: one object per line (`.ndjson`), and lists deeper in the file, such as `{ data: { nodes } }`.
- **Parquet and Arrow.** Tested with files made by pyarrow, DuckDB and Polars. Types stay as the file has them: texts are never turned into numbers, 64-bit IDs are kept exactly, dates become ISO texts, nested columns become `profile.city`, and lists become JSON text. IDs stored as floating point numbers above 2^53 are refused, because they are rounded already. Arrow means IPC files, streams and Feather version 2.
- **Compression.** Snappy (Parquet), LZ4 (Arrow) and uncompressed files need nothing more. For the others, such as the zstd that Polars writes by default, install `hyparquet-compressors`; it serves both loaders. Give it to a worker script of your own, so the page stays responsive:

  ```ts
  // parquet.worker.ts (for Arrow: sociogram/loaders/arrow-worker)
  import { compressors } from "hyparquet-compressors";
  import { useCompressors } from "sociogram/loaders/parquet-worker";
  useCompressors(compressors);

  // where you load
  await loadParquetGraph({ links, worker: () => new Worker(new URL("./parquet.worker.ts", import.meta.url), { type: "module" }) });
  ```

  `loadParquetGraph({ links, compressors })` works too, but reads every file in the page, because functions cannot be sent to a worker. With both, the page uses `compressors` only where the worker cannot start. A Content Security Policy has to allow `'wasm-unsafe-eval'` for that package, as it does for the engine itself.
- **Addresses.** Every loader also takes a URL (text or `URL`) where it takes a file; `request` holds what `fetch` should send with it. Another origin has to allow the page (CORS). An address found inside a JSON file is not followed. To pass content as text, use `new Blob([text])`.
- **Columns.** In CSV and Excel the first row is the header. `columns` defaults to `id`, `source`, `target` and `label` (or the ID where there is no label column). The other columns of the node file become `nodeData` (see [Search](#search)); those of the link file are returned as `linkData`.
- **Types in CSV and Excel.** A column becomes numbers (`Float64Array`, empty is `NaN`) only if every filled value can be one without loss. IDs, values with a leading zero (`00123`, phone numbers) and whole numbers of more than 15 digits stay texts. For CSV written with a decimal comma pass `decimal: ","`; the delimiter (`,` `;` tab, `|`) is found from the header line.
- **What is left out.** Repeated IDs (the first row wins), links to an ID the node file does not have, rows without an ID and rows with more values than the header are counted in `report`, with the row numbers of the first 20. Without a node file the nodes are the IDs found in the links.
- **Untrusted files.** `maxBytes` (100 MB, Excel 20 MB), `maxRows` (2,000,000) and `maxUnzippedBytes` (Excel 200 MB, Parquet and Arrow 500 MB, because a small file can unpack to gigabytes) limit what is read; `signal` gives up. The readers of Parquet and Arrow trust the counts a file gives, so every count is checked before they see it, and a broken file is refused with a `RangeError`. Tested with files made to do harm and with tens of thousands of randomly damaged ones: none froze the page. A file that says it has 2,000,000 rows can still take a few seconds; lower `maxRows` for files from strangers. Not supported, because a small file could stand for endless data: Parquet's VARIANT type and ALP encoding, and Arrow's dense unions and run-end encoding. A CSV file that is not UTF-8 is refused rather than garbled; pass `encoding`.
- **Excel.** Only `.xlsx`, not the old `.xls`. A formula is read as the value saved with it. If Excel already stored `00123` as the number `123`, the zeros are gone from the file: format ID columns as text.
- **Cost.** Measured in Chrome on a laptop (`node web/loaders-bench.mjs`): 10,000 nodes and 30,000 links load in about 0.1 s from CSV and 0.35 s from Excel; 100,000 and 300,000 in about 0.6 s and 2.5 s, and from JSON in about 0.5 s (0.8 s with IDs of 19 digits). CSV is read in pieces and holds the page for under 20 ms at a time. JSON files of 1 MB or more are read in a web worker, which holds the page for about 10 ms at the larger size; in the page itself it would be about 0.15 s (0.33 s with IDs of 19 digits), and the whole load about 0.05 s shorter. Parquet and Arrow files are read in a web worker as well: about 0.7 s each at the larger size, holding the page for about 10 ms at most; in the page itself it would be 0.06 s and 0.12 s, and the whole load 0.05 to 0.2 s shorter. The Parquet file is 3.9 MB where the CSV is 9.8 MB. A workbook is read in a web worker, which holds the page for a few milliseconds (57 ms at most, in the first load at the larger size); in the page itself it would be 0.3 s and 2 s. The worker makes the whole load 0.2 to 0.5 s longer at the larger size, and takes no more memory (a peak of about 360 MB for the tab either way). Prefer CSV for large data.
- **Web workers.** Excel, Parquet and Arrow files, and JSON files of 1 MB or more, are read in a web worker. A small one takes some 15 to 40 ms longer that way, but the size of a Parquet file says little about the work: one of 0.4 MB can hold 100,000 nodes. Smaller JSON files hold the page for less than a frame and would only take longer that way; objects you already have are used in the page, in slices. Vite, Next.js (webpack and Turbopack) and Nuxt find the workers' scripts without any configuration, and they run under a Content Security Policy of `default-src 'self'`. `signal` ends a worker at once. Where one cannot start, the file is read in the page instead, with one warning in the console; `worker: false` chooses that without the warning. Angular bundles only workers that the app starts itself, so give it one there, `excel-worker`, `json-worker`, `parquet-worker` or `arrow-worker`:

  ```ts
  // excel.worker.ts
  import "sociogram/loaders/excel-worker";

  // where you load; the function is called when a worker is needed, and the worker is ended afterwards
  await loadExcelGraph({
    links: file,
    worker: () => new Worker(new URL("./excel.worker", import.meta.url), { type: "module" }),
  });
  ```

## Use it in your framework

One package, `sociogram`, with an entry point per framework. React, Vue and Angular are optional: installing `sociogram` does not install them. Each example below is a complete, tested app in [`examples/`](examples/README.md).

**React and Next.js** (React 18 or 19, StrictMode safe, App Router and Pages Router)

```tsx
"use client"; // Next.js: functions as props need a client component
import { Sociogram } from "sociogram/react";
import type { GraphData } from "sociogram";

export function Graph({ graph }: { graph: GraphData }) {
  return (
    <div style={{ height: 480 }}>
      <Sociogram
        data={graph}
        onNodeClick={(index) => console.log("clicked", index)}
        fallback={(error) => <p>The graph cannot be shown: {error.message}</p>}
      />
    </div>
  );
}
```

**Vue 3 and Nuxt** (no `<ClientOnly>` needed: the view is created in the browser only)

```vue
<script setup lang="ts">
import { shallowRef } from "vue";
import { Sociogram } from "sociogram/vue";

const graph = shallowRef({ nodeCount: 3, edges: [0, 1, 1, 2] }); // shallowRef: it can hold large typed arrays
</script>

<template>
  <div style="height: 480px">
    <Sociogram :data="graph" @node-click="(index) => console.log('clicked', index)">
      <template #fallback="{ error }">The graph cannot be shown: {{ error.message }}</template>
    </Sociogram>
  </div>
</template>
```

**Angular, Svelte, plain HTML: the `<sociogram-view>` Web Component**

```ts
import { defineSociogramElement } from "sociogram/element";
defineSociogramElement(); // once, in the browser
```

```html
<div style="height: 480px"><sociogram-view id="graph"></sociogram-view></div>
<script>
  const el = document.getElementById("graph");
  el.data = { nodeCount: 3, edges: [0, 1, 1, 2] };          // properties, not attributes
  el.addEventListener("nodeclick", (e) => console.log("clicked", e.detail));
</script>
```

In Angular, add `schemas: [CUSTOM_ELEMENTS_SCHEMA]` to the component and write `<sociogram-view [data]="graph" (nodeclick)="onClick($event)">`. Events are typed (`el.addEventListener("nodeclick", (e) => e.detail)` needs no cast). Angular's builder does not copy the engine's WebAssembly file by itself, so add it to the app's assets in `angular.json`:

```json
"assets": [
  { "glob": "sociogram_web_bg.wasm", "input": "node_modules/sociogram/dist/wasm", "output": "/" }
]
```

All three take `data`, `linkFade` and `options`, report `nodeClick`, `nodeHover`, `ready` and `error` (lower case on the Web Component: `nodeclick`, `nodehover`), and offer `fitView(options)`, `reheat()` and `screenshot(options)`. In React and Vue, `onError` and `@error` also receive the phase (`create`, `data`, `render` or `callback`), and the `fallback` is shown when the view cannot be created or the data is [too large without WebGPU](#without-webgpu).

**Bundlers.** Vite, Next.js (webpack and Turbopack) and Nuxt find the engine's WebAssembly file without any configuration. Angular needs the asset above. For any other setup, copy `node_modules/sociogram/dist/wasm/sociogram_web_bg.wasm` somewhere public and pass its URL as the `wasmUrl` option; a failed load throws `WasmLoadError` with that hint.

## Build from source

Requirements: Rust (stable), Node.js, and for the browser tests a current Chrome or Edge with WebGPU.

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked   # must match the crate version

cd packages/sociogram
npm install
npm run build          # builds the wasm engine and the TypeScript package

cd ../../web
npm install
npm run serve          # then open http://127.0.0.1:8765/web/viewer.html
```

The viewer lets you pick the number of nodes (up to 100,000), switch link detail, and take screenshots.

## Tests

```bash
node scripts/verify.mjs      # fmt, clippy, tests (GPU tests required), package build, browser checks
cargo test --workspace       # just the Rust tests; GPU tests skip themselves without a real GPU
(cd packages/sociogram && npm test && npm run typecheck)   # unit, server-rendering and type tests
node web/verify-example.mjs next                           # one example app, built from the packed package, checked in Chrome
```

CI runs formatting, clippy and the tests that need no GPU. The GPU and browser tests need a real GPU, so `scripts/verify.mjs` runs them locally (see [CONTRIBUTING.md](CONTRIBUTING.md)).

A second workflow, `audit.yml`, looks for known vulnerabilities in the Rust and npm dependencies, the example apps included, whenever dependencies change and once a week. It fails at any severity. `node scripts/audit.mjs` and `cargo deny check advisories sources` do the same locally; an exception needs a written reason, in `scripts/audit.mjs` or `deny.toml`.

On Windows the engine defaults to DX12 (the Vulkan backend crashes on some Intel drivers). Set `WGPU_BACKEND=vulkan|dx12|gl|metal` to override. Set `CHROME` to point the browser tests at a specific executable.

## Repository layout

| Path | What |
|------|------|
| `crates/sociogram-core` | Graph storage (CSR), camera, picking index, reference layout. No GPU code, no dependencies. |
| `crates/sociogram-gpu` | wgpu renderer and the GPU layout (compute shaders). |
| `crates/sociogram-web` | Scene logic and the WebAssembly bindings. |
| `packages/sociogram` | The npm package: TypeScript API, the React, Vue and Web Component entry points, and the wasm engine. |
| `examples` | One small app per framework (React, Next.js, Vue, Nuxt, Angular, plain TypeScript). |
| `web` | Demo viewer, example runner, browser tests and benchmarks (not published). |
| `scripts` | `verify.mjs`: everything CI checks, plus the GPU and browser tests. `audit.mjs`: known vulnerabilities in the npm dependencies. |

## Status and limits

Measured on one machine (integrated Intel UHD GPU, Windows 11, Chrome); expect different numbers elsewhere.

- 100,000 nodes and 300,000 links: about 60 frames per second while panning or zooming once the layout has settled, and the layout converges into clear clusters on a community-structured test graph. Rendering long links is the main cost, which is why large graphs (50,000 links or more) fade them out by default. While the picture moves, more of them are left out as needed for 60 frames per second (less while the layout runs); 0.2 seconds after it comes to rest it is drawn once more with all links of the usual range. A screenshot always has them. A range you set yourself never changes, and `setLinkFade("off")` always draws everything.
- Layout speed: about 15 ms per step at 100,000 nodes and 500,000 links natively, without drawing. In the browser, with the graph drawn after each step (1280x800, three links per node), about 29 steps per second at 100,000 nodes, 65 at 30,000 and 126 at 10,000. Dragging a node keeps that speed. Panning or zooming draws extra frames: at 100,000 nodes a running layout then makes about 13 steps per second, at about 52 frames per second, because a camera that is short of time gets the GPU before the layout. At most two frames wait on the GPU, so the picture follows the pointer within about 40 ms.
- Without WebGPU, at the default limit of 3,000 nodes and 9,000 links (1280x800): 55 to 60 frames per second with no GPU at all, while the layout runs and while zooming, also with clusters and collision on; 73 to 130 when the browser draws the 2D canvas on a GPU, depending on the graph. Every look of nodes and links stays above 50 while moving, also all of them at once, because the picture [gets simpler](#without-webgpu); in full detail (`setLinkFade("off")`) arrows come to about 30, gradients to 15 and everything at once to 10 or less. A slower processor needs a lower `cpuLimit`: with the CPU slowed down two times, about 25 frames per second at 3,000 nodes and 52 at 1,000; slowed down four times, single digits at 3,000 and about 20 at 500 (without any GPU).
- A one-time stall of several seconds was seen at startup in an early benchmark and never explained. It did not come back in about 50 later starts at 1,000 to 100,000 nodes (first layout step within 0.2 s); a first start with an empty shader cache was not measured.
- Tested in Chrome, Edge and Firefox 149, on Windows with one GPU. Safari, Firefox on other systems and high-end GPUs are untested.
- In Firefox (same machine and window size) small layouts run slower than in Chrome: about 66 steps per second at 400 nodes (Chrome 143) and 48 at 20,000 (73). At 100,000 nodes both make about 24, and zooming runs at 53 frames per second (58). A Firefox without WebGPU, headless for example, uses the CPU like any other browser.
- The framework examples were checked in headless Chrome on one machine, in development and production mode. Svelte, Solid and other frameworks can use the Web Component or `mountSociogram` (the lifecycle helper the wrappers are built on) but have no example.
- In three dimensions (same machine, 1280x800): 100,000 nodes and 300,000 links make about 28 layout steps per second, in Chrome and in Firefox, against 25 in two dimensions in the same test, and turning the settled graph runs at 54 to 60 frames per second in Chrome. With shapes, pictures, arrows, dashes or gradients on everything it is 46 to 57, with all links curved about 26 to 33, and with all of that at once 18 to 20; Firefox is about the same. What 3D cannot do yet is [listed there](#three-dimensions).

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first, in particular the rule about not copying code from other projects.

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option. Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this project shall be dual licensed as above, without any additional terms or conditions.

sociogram is an independent implementation and is not affiliated with any other graph visualization product.
