import { defineSociogramElement } from "sociogram/element";
import type { SociogramElement } from "sociogram/element";
import { communityGraph } from "./graph";
import { loadFile } from "./load-file";

defineSociogramElement(); // registers <sociogram-view>, once

let graph = communityGraph();
const host = document.getElementById("host")!;
const toggle = document.getElementById("toggle")!;
const space = document.getElementById("space")!;
const status = document.getElementById("status")!;
const clicks = document.getElementById("clicks")!;
const hover = document.getElementById("hover")!;
const input = document.getElementById("file") as HTMLInputElement;
const loaded = document.getElementById("loaded")!;

let element: SociogramElement | undefined;
let clickCount = 0;
let inSpace = false;

function setStatus(text: string): void {
  status.textContent = text;
  status.dataset["status"] = text.startsWith("error") ? "error" : text;
}

function mount(): void {
  setStatus("loading");
  // The tag name is known to TypeScript, and so are the event types: no casts.
  const el = document.createElement("sociogram-view");
  el.data = graph; // properties, not attributes: the graph holds large typed arrays
  el.dimensions = inSpace ? 3 : 2;
  el.space = { depthFade: 0.5 };
  el.addEventListener("ready", () => setStatus("ready"));
  el.addEventListener("nodeclick", () => {
    clickCount += 1;
    clicks.textContent = String(clickCount);
  });
  el.addEventListener("nodehover", (e) => {
    hover.textContent = e.detail === null ? "none" : String(e.detail);
  });
  el.addEventListener("error", (e) => {
    setStatus(`error (${e.detail.phase}): ${e.detail.error.message}`);
  });
  host.append(el);
  element = el;
  toggle.textContent = "Unmount";
}

function unmount(): void {
  element?.remove(); // disconnecting the element releases the GPU
  element = undefined;
  setStatus("unmounted");
  toggle.textContent = "Mount";
}

// Links with a "source" and a "target" replace the graph.
input.addEventListener("change", async () => {
  const file = input.files?.[0];
  if (!file) return;
  try {
    graph = (await loadFile(file)).data;
    if (element) element.data = graph;
    loaded.textContent = `${graph.nodeCount} nodes`;
  } catch (error) {
    loaded.textContent = String(error);
  }
});

space.addEventListener("click", () => {
  inSpace = !inSpace;
  space.textContent = inSpace ? "2D" : "3D";
  if (element) element.dimensions = inSpace ? 3 : 2;
});

toggle.addEventListener("click", () => (element ? unmount() : mount()));
mount();
