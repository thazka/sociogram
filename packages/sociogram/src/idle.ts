import type { Sociogram } from "./wasm/sociogram_web.js";

/**
 * Wait until the GPU has finished everything submitted so far. `engine`
 * returns `undefined` once the view is destroyed, which rejects.
 */
export async function waitForIdle(engine: () => Sociogram | undefined, timeoutMs: number): Promise<void> {
  engine()?.request_idle();
  const start = performance.now();
  for (;;) {
    const current = engine();
    if (current === undefined) throw new Error("destroyed while waiting for the GPU");
    if (current.poll_idle()) return;
    if (performance.now() - start > timeoutMs) throw new Error("the GPU did not become idle in time");
    await new Promise((r) => setTimeout(r, 4));
  }
}
