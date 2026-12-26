/**
 * Thrown by `SociogramView.create` when WebGPU was asked for (`renderer: "webgpu"`)
 * and is missing, or when it is there but could not be started.
 */
export class WebGpuUnsupportedError extends Error {
  override name = "WebGpuUnsupportedError";
}

/**
 * Thrown by `setData` and `updateData` when a view without WebGPU is given a
 * larger graph than its `cpuLimit`. The graph on screen stays.
 */
export class CpuLimitError extends Error {
  override name = "CpuLimitError";

  constructor(
    /** The size of the graph that was refused. */
    readonly size: { nodes: number; links: number },
    readonly limit: { nodes: number; links: number },
  ) {
    super(
      `This graph has ${size.nodes} nodes and ${size.links} links. Without WebGPU the limit is ` +
        `${limit.nodes} nodes and ${limit.links} links, so that it stays smooth; the \`cpuLimit\` option changes it.`,
    );
  }
}

/**
 * Thrown by `SociogramView.create` when the engine's WebAssembly file cannot be
 * loaded. The original error is in `cause`.
 */
export class WasmLoadError extends Error {
  override name = "WasmLoadError";

  constructor(cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `Could not load the sociogram engine (sociogram_web_bg.wasm): ${reason}. ` +
        "Most bundlers copy this file for you. If yours does not (Angular's builder, for example), " +
        "copy node_modules/sociogram/dist/wasm/sociogram_web_bg.wasm to your public assets, " +
        "or pass its URL in the `wasmUrl` option.",
      { cause },
    );
  }
}
