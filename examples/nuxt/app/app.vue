<script setup lang="ts">
import { ref, shallowRef } from "vue";
import { loadExcelGraph } from "sociogram/loaders/excel";
import { loadJsonGraph } from "sociogram/loaders/json";
import { Sociogram } from "sociogram/vue";
import { SociogramSearch } from "sociogram/vue/search";
import { SociogramTypeColorLegend } from "sociogram/vue/legend";
import { SociogramHistogram } from "sociogram/vue/histogram";
import { SociogramTimeline } from "sociogram/vue/timeline";
import type { SociogramView } from "sociogram";
import type { SociogramHandle } from "sociogram/vue";
import { communityGraph } from "./graph";

// Rendered on the server first: the component renders an empty container there
// and creates the view only in the browser, so no <ClientOnly> wrapper is needed.
const graph = shallowRef(communityGraph());
const handle = ref<SociogramHandle | null>(null);
const shown = ref(true);
const status = ref("loading");
const clicks = ref(0);
const hover = ref<number | null>(null);
// A shallowRef: a view must not be wrapped in Vue's reactivity.
const view = shallowRef<SociogramView>();
const picked = ref<number>();
const inLegend = ref<number>();
const brushed = ref<number>();
const played = ref<number>();
const loaded = ref("none");

// Links with a "source" and a "target" replace the graph. Excel and large JSON files are read in a web worker.
async function open(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const { data } = file.name.endsWith(".json") ? await loadJsonGraph(file) : await loadExcelGraph({ links: file });
    graph.value = data;
    loaded.value = `${data.nodeCount} nodes`;
  } catch (error) {
    loaded.value = String(error);
  }
}

function toggle() {
  status.value = "loading";
  shown.value = !shown.value;
}
</script>

<template>
  <main>
    <h1>sociogram + Nuxt</h1>
    <p>
      <button id="toggle" @click="toggle">{{ shown ? "Unmount" : "Mount" }}</button>
      <button id="fit" @click="handle?.fitView()">Fit</button>
      <button id="reheat" @click="handle?.reheat()">Reheat</button>
      <span id="status" :data-status="shown ? status : 'unmounted'">{{ shown ? status : "unmounted" }}</span>
      clicks: <span id="clicks">{{ clicks }}</span> hover: <span id="hover">{{ hover ?? "none" }}</span> picked: <span id="picked">{{ picked ?? "none" }}</span> legend: <span id="legend">{{ inLegend ?? "none" }}</span> brushed: <span id="brushed">{{ brushed ?? "none" }}</span> played: <span id="played">{{ played ?? "none" }}</span>
    </p>
    <p>
      <label>Open links from Excel or JSON: <input id="file" type="file" accept=".xlsx,.json" @change="open" /></label>
      loaded: <span id="loaded">{{ loaded }}</span>
    </p>
    <SociogramSearch :view="view" style="width: 260px; margin-bottom: 8px" @select="({ index }) => (picked = index)" />
    <div v-if="shown" class="graph">
      <Sociogram
        ref="handle"
        :data="graph"
        @ready="(ready) => { view = ready; status = 'ready'; }"
        @error="(error, phase) => (status = `error (${phase}): ${error.message}`)"
        @node-click="clicks++"
        @node-hover="(i) => (hover = i)"
      >
        <template #fallback="{ error }">
          <p style="padding: 16px">WebGPU is not available: {{ error.message }}</p>
        </template>
      </Sociogram>
    </div>
    <SociogramTypeColorLegend :view="view" label="Communities" style="width: 260px; margin-top: 8px" @select="({ nodes }) => (inLegend = nodes.length)" />
    <SociogramHistogram :view="view" metric="degree" label="Links per node" style="width: 260px; margin-top: 8px" @selection="brushed = view?.getSelection().length" />
    <SociogramTimeline :view="view" accessor="joined" label="Joined" :animation-speed="20" style="margin-top: 8px" @animation-pause="played = view?.getSelection().length" />
  </main>
</template>

<style>
html, body { margin: 0; background: #0b0e13; color: #c9d1d9; font: 14px system-ui, sans-serif; }
main { padding: 12px; }
.graph { height: 480px; border: 1px solid #30363d; border-radius: 8px; overflow: hidden; }
button { margin-right: 8px; }
</style>
