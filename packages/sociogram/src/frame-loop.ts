// The render loop: one `requestAnimationFrame` callback that asks the engine for
// a frame, keeps the position snapshot (used for picking) fresh and tells the
// view what to do next. The engine draws only when the picture changes, so a
// still graph costs next to nothing.

import type { Sociogram } from "./wasm/sociogram_web.js";

/**
 * Firefox (as of 149) looks only every 100 ms whether the GPU is done, unless it
 * gets more work. All other browsers say "like Gecko", without a version.
 */
const looksRarely = (): boolean => typeof navigator !== "undefined" && /\bGecko\/\d/.test(navigator.userAgent);

export interface FrameLoopHost {
  /** The engine, or `undefined` once the view is destroyed. */
  engine(): Sociogram | undefined;
  /** The engine has a new picture: show it. Left out when the engine draws by itself. */
  paint?: ((engine: Sociogram) => void) | undefined;
  /** After the engine's frame: deliver simulation events. May destroy the view. */
  afterFrame(): void;
  /** While drawing, a position snapshot is requested every this many frames. */
  snapshotEvery(): number;
  /** After the snapshot step: update the hovered node. `updated`: new positions arrived. */
  afterSnapshot(engine: Sociogram, updated: boolean): void;
  /** The loop stopped because of an error. */
  failed(error: Error): void;
}

/** Starts the loop. The returned function stops it. */
export function startFrameLoop(host: FrameLoopHost): () => void {
  const nudges = looksRarely();
  let raf = 0;
  let frames = 0;
  let lastDrawAt: number | undefined;
  let snapshotDue = false;
  const loop = (now: number): void => {
    const engine = host.engine();
    if (engine === undefined) return;
    try {
      const drew = engine.frame(now);
      if (drew) {
        host.paint?.(engine);
        // Frame pacing feeds the adaptive link detail: slow frames on a large
        // graph make long links fade sooner, fast frames bring them back. Only
        // the gap between two frames in a row says anything about speed; the
        // first frame after a still period must not count as a slow one.
        if (lastDrawAt !== undefined) engine.report_frame_time(now - lastDrawAt);
        lastDrawAt = now;
        snapshotDue = true;
      }
      if (nudges && !drew) engine.nudge_gpu();
      // Skipped until the GPU is done with earlier work: neither drawn nor still.
      const waiting = !drew && engine.awaits_gpu();
      if (!drew && !waiting) lastDrawAt = undefined;
      host.afterFrame();
      if (host.engine() === undefined) return;
      // While drawing, a snapshot every few frames; once the picture is still,
      // one more after the last change (a copy already in flight may predate it,
      // so keep asking until one starts).
      if (!waiting && (drew ? frames % host.snapshotEvery() === 0 : snapshotDue)) {
        if (engine.request_snapshot() && !drew) snapshotDue = false;
      }
      const updated = engine.poll_snapshot();
      if (drew) frames++;
      host.afterSnapshot(engine, updated);
    } catch (e) {
      // A broken render loop must not keep spinning; tell the owner once.
      host.failed(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => cancelAnimationFrame(raf);
}
