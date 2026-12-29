<script setup lang="ts">
import { ref, shallowRef } from "vue";
import { Sociogram } from "sociogram/vue";
import { SociogramSearch } from "sociogram/vue/search";
import { SociogramTypeColorLegend } from "sociogram/vue/legend";
import { SociogramHistogram } from "sociogram/vue/histogram";
import { SociogramTimeline } from "sociogram/vue/timeline";
import type { SociogramView } from "sociogram";
import type { SociogramHandle } from "sociogram/vue";
import { communityGraph } from "./graph";
import { FILE_TYPES, loadFile } from "./load-file";

// A shallowRef: the graph holds large typed arrays that Vue does not need to track.
const graph = shallowRef(communityGraph());
const handle = ref<SociogramHandle | null>(null);
const shown = ref(true);
const inSpace = ref(false);
// Options are read when the graph is created.
const options = { space: { depthFade: 0.5 } };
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

// Links with a "source" and a "target" replace the graph.
async function open(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const { data } = await loadFile(file);
    graph.value = data;
    loaded.value = `${data.nodeCount} nodes`;
  } catch (error) {
    loaded.value = String(error);
  }
}

function toggle() {
  status.value = "loading"; // a new mount starts from scratch
  shown.value = !shown.value;
}
</script>

<template>
  <p>
    <button id="toggle" @click="toggle">{{ shown ? "Unmount" : "Mount" }}</button>
    <button id="fit" @click="handle?.fitView()">Fit</button>
    <button id="reheat" @click="handle?.reheat()">Reheat</button>
    <button id="space" @click="inSpace = !inSpace">{{ inSpace ? "2D" : "3D" }}</button>
    <span id="status" :data-status="shown ? status : 'unmounted'">{{ shown ? status : "unmounted" }}</span>
    clicks: <span id="clicks">{{ clicks }}</span> hover: <span id="hover">{{ hover ?? "none" }}</span> picked: <span id="picked">{{ picked ?? "none" }}</span> legend: <span id="legend">{{ inLegend ?? "none" }}</span> brushed: <span id="brushed">{{ brushed ?? "none" }}</span> played: <span id="played">{{ played ?? "none" }}</span>
  </p>
  <p>
    <label>Open links from a file: <input id="file" type="file" :accept="FILE_TYPES" @change="open" /></label>
    loaded: <span id="loaded">{{ loaded }}</span>
  </p>
  <SociogramSearch :view="view" style="width: 260px; margin-bottom: 8px" @select="({ index }) => (picked = index)" />
  <div v-if="shown" class="graph">
    <Sociogram
      ref="handle"
      :data="graph"
      :dimensions="inSpace ? 3 : 2"
      :options="options"
      @ready="(ready) => { view = ready; status = 'ready'; }"
      @error="(error, phase) => (status = `error (${phase}): ${error.message}`)"
      @node-click="clicks++"
      @node-hover="(i) => (hover = i)"
    >
      <template #fallback="{ error }">
        <p style="padding: 16px">The graph cannot be shown: {{ error.message }}</p>
      </template>
    </Sociogram>
  </div>
  <SociogramTypeColorLegend :view="view" label="Communities" style="width: 260px; margin-top: 8px" @select="({ nodes }) => (inLegend = nodes.length)" />
  <SociogramHistogram :view="view" metric="degree" label="Links per node" style="width: 260px; margin-top: 8px" @selection="brushed = view?.getSelection().length" />
  <SociogramTimeline :view="view" accessor="joined" label="Joined" :animation-speed="20" style="margin-top: 8px" @animation-pause="played = view?.getSelection().length" />
</template>
