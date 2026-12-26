// Vue 3 wrapper: `import { Sociogram } from "sociogram/vue"`.
//
// Works in Vue 3 and Nuxt (server rendering produces an empty container; the
// view is created in `onMounted`, which only runs in the browser).
//
//   <Sociogram :data="graph" @node-click="onClick" style="height: 400px">
//     <template #fallback="{ error }">The graph cannot be shown: {{ error.message }}</template>
//   </Sociogram>
//
// Keep the graph in a `shallowRef` or `markRaw` it: it can hold large typed
// arrays that Vue does not need to track.

import { defineComponent, getCurrentInstance, h, onBeforeUnmount, onMounted, onUpdated, shallowRef, toRaw, watch } from "vue";
import type { PropType } from "vue";
import { mountSociogram } from "./mount.js";
import type { Mounted, MountErrorPhase } from "./mount.js";
import type { SelectionTool } from "./pointer.js";
import type { FitViewOptions } from "./camera.js";
import type { ScreenshotOptions } from "./screenshot.js";
import type { LayoutSettings } from "./simulation.js";
import type {
  GraphData,
  LinkFadeMode,
  NodeDragEvent,
  SelectionChange,
  SimulationTick,
  SociogramOptions,
  SociogramView,
} from "./view.js";

/** What a template `ref` to the component exposes (type it as `ref<SociogramHandle | null>`). */
export interface SociogramHandle {
  /** The underlying view once ready, otherwise `undefined`. */
  getView(): SociogramView | undefined;
  fitView(options?: FitViewOptions): void;
  reheat(): void;
  /** Rejects when the view is not ready. */
  screenshot(options?: ScreenshotOptions): Promise<Blob>;
}

const fill = { position: "absolute", top: "0", right: "0", bottom: "0", left: "0" } as const;

export const Sociogram = defineComponent({
  name: "Sociogram",
  props: {
    /** The graph. Pass a new object to replace it; the same object is applied once. */
    data: { type: Object as PropType<GraphData>, default: undefined },
    linkFade: { type: [String, Object] as PropType<LinkFadeMode>, default: undefined },
    dragNodes: { type: Boolean, default: undefined },
    /** Keep the array reference stable: a new array re-applies the pins. */
    pinnedNodes: { type: [Array, Object] as PropType<ArrayLike<number>>, default: undefined },
    selectionTool: { type: String as PropType<SelectionTool>, default: undefined },
    paused: { type: Boolean, default: undefined },
    layoutSettings: { type: Object as PropType<Partial<LayoutSettings>>, default: undefined },
    simulationEnabled: { type: Boolean, default: undefined },
    /** Create-time options. Changing `wasmUrl` or `maxPixelRatio` remounts the view. */
    options: { type: Object as PropType<SociogramOptions>, default: undefined },
  },
  emits: {
    ready: (_view: SociogramView) => true,
    error: (_error: Error, _phase: MountErrorPhase) => true,
    nodeHover: (_index: number | null) => true,
    nodeFocus: (_index: number | null) => true,
    nodeClick: (_index: number) => true,
    nodeDragStart: (_e: NodeDragEvent) => true,
    nodeDrag: (_e: NodeDragEvent) => true,
    nodeDragEnd: (_e: NodeDragEvent) => true,
    selectionChange: (_e: SelectionChange) => true,
    simulationStart: () => true,
    simulationPause: () => true,
    simulationResume: () => true,
    simulationEnd: () => true,
    simulationTick: (_e: SimulationTick) => true,
  },
  setup(props, { emit, expose, slots }) {
    const instance = getCurrentInstance();
    const host = shallowRef<HTMLElement | null>(null);
    const failure = shallowRef<Error | undefined>(undefined);
    let mounted: Mounted | undefined;

    const start = (): void => {
      const element = host.value;
      if (element === null) return;
      failure.value = undefined;
      const options: SociogramOptions = {};
      const wasmUrl = props.options?.wasmUrl;
      const maxPixelRatio = props.options?.maxPixelRatio;
      if (wasmUrl !== undefined) options.wasmUrl = wasmUrl;
      if (maxPixelRatio !== undefined) options.maxPixelRatio = maxPixelRatio;
      if (props.options?.renderer !== undefined) options.renderer = props.options.renderer;
      if (props.options?.cpuLimit !== undefined) options.cpuLimit = props.options.cpuLimit;
      // Create-time only: changing these later does not remount the view.
      const given = props.options;
      if (given?.dragHeat !== undefined) options.dragHeat = given.dragHeat;
      if (given?.clickSelection !== undefined) options.clickSelection = given.clickSelection;
      if (given?.selectLinkOnClick !== undefined) options.selectLinkOnClick = given.selectLinkOnClick;
      if (given?.dimUnselected !== undefined) options.dimUnselected = given.dimUnselected;
      if (given?.simulationEnabled !== undefined) options.simulationEnabled = given.simulationEnabled;
      if (given?.layout !== undefined) options.layout = given.layout;
      if (given?.labels !== undefined) options.labels = given.labels;
      if (given?.links !== undefined) options.links = given.links;
      if (given?.keyboard !== undefined) options.keyboard = given.keyboard;
      mounted = mountSociogram(element, {
        options,
        initial: {
          data: raw(props.data),
          linkFade: raw(props.linkFade),
          dragNodes: props.dragNodes,
          pinnedNodes: raw(props.pinnedNodes),
          selectionTool: props.selectionTool,
          paused: props.paused,
          layoutSettings: raw(props.layoutSettings),
          simulationEnabled: props.simulationEnabled,
        },
        callbacks: () => ({
          onReady: (view) => emit("ready", view),
          onNodeHover: (i) => emit("nodeHover", i),
          onNodeFocus: (i) => emit("nodeFocus", i),
          onNodeClick: (i) => emit("nodeClick", i),
          onNodeDragStart: (e) => emit("nodeDragStart", e),
          onNodeDrag: (e) => emit("nodeDrag", e),
          onNodeDragEnd: (e) => emit("nodeDragEnd", e),
          onSelectionChange: (e) => emit("selectionChange", e),
          onSimulationStart: () => emit("simulationStart"),
          onSimulationPause: () => emit("simulationPause"),
          onSimulationResume: () => emit("simulationResume"),
          onSimulationEnd: () => emit("simulationEnd"),
          // Only while the parent listens (`@simulation-tick`), so no payloads are built otherwise.
          onSimulationTick:
            instance?.vnode.props?.["onSimulationTick"] === undefined ? undefined : (e) => emit("simulationTick", e),
          onUnavailable: (error) => void (failure.value = error),
          onError: (error, phase) => emit("error", error, phase),
        }),
      });
    };
    const stop = (): void => {
      mounted?.destroy();
      mounted = undefined;
    };

    onMounted(start);
    onBeforeUnmount(stop);
    // A listener added later takes effect.
    onUpdated(() => mounted?.update({}));

    watch(
      () => props.data,
      (data) => mounted?.update({ data: raw(data) }),
    );
    watch(
      () => props.linkFade,
      (linkFade) => mounted?.update({ linkFade: raw(linkFade) }),
    );
    watch(
      () => props.dragNodes,
      (dragNodes) => mounted?.update({ dragNodes }),
    );
    watch(
      () => props.pinnedNodes,
      (pinnedNodes) => mounted?.update({ pinnedNodes: raw(pinnedNodes) }),
    );
    watch(
      () => props.selectionTool,
      (selectionTool) => mounted?.update({ selectionTool }),
    );
    watch(
      () => props.paused,
      (paused) => mounted?.update({ paused }),
    );
    watch(
      () => props.layoutSettings,
      (layoutSettings) => mounted?.update({ layoutSettings: raw(layoutSettings) }),
    );
    watch(
      () => props.simulationEnabled,
      (simulationEnabled) => mounted?.update({ simulationEnabled }),
    );
    watch(
      () => [props.options?.wasmUrl, props.options?.maxPixelRatio] as const,
      () => {
        stop();
        start();
      },
    );

    expose({
      /** The underlying view once ready, otherwise `undefined`. */
      getView: (): SociogramView | undefined => mounted?.view,
      fitView: (options?: FitViewOptions): void => mounted?.view?.fitView(options),
      reheat: (): void => mounted?.view?.reheat(),
      /** Rejects when the view is not ready. */
      screenshot: (options?: ScreenshotOptions): Promise<Blob> => {
        const view = mounted?.view;
        return view === undefined ? Promise.reject(new Error("Sociogram is not ready yet")) : view.screenshot(options);
      },
    });

    return () =>
      h("div", { style: { position: "relative", width: "100%", height: "100%" } }, [
        h("div", { ref: host, style: fill }),
        failure.value !== undefined && slots["fallback"] !== undefined
          ? h("div", { style: fill }, slots["fallback"]({ error: failure.value }))
          : null,
      ]);
  },
});

/** Props can arrive wrapped in Vue reactivity; the engine wants the plain objects. */
function raw<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : toRaw(value);
}
