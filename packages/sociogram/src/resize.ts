// Keeps a canvas drawing buffer at device resolution (HiDPI aware).

/** Largest drawing-buffer side, matching the engine's limit. */
const MAX_SIDE = 8192;

export function clampSide(n: number): number {
  return Math.min(MAX_SIDE, Math.max(1, Math.round(n)));
}

/**
 * Watch the canvas size and the device pixel ratio. `resize` is called with the
 * new buffer size after the canvas was updated, and with how many times denser
 * the pixels became; nothing happens once `alive` returns false. Every observer
 * is undone through `onCleanup`.
 */
export function observeCanvasSize(
  canvas: HTMLCanvasElement,
  maxPixelRatio: number,
  alive: () => boolean,
  resize: (width: number, height: number, denser: number) => void,
  onCleanup: (undo: () => void) => void,
): void {
  const ratioNow = (): number => Math.min(maxPixelRatio, window.devicePixelRatio || 1);
  let ratio = ratioNow();
  const apply = (w: number, h: number): void => {
    if (!alive()) return;
    const width = clampSide(w);
    const height = clampSide(h);
    const denser = ratioNow() / ratio;
    if (width === canvas.width && height === canvas.height && denser === 1) return;
    ratio = ratioNow();
    // Also the same size again would empty the canvas.
    if (width !== canvas.width) canvas.width = width;
    if (height !== canvas.height) canvas.height = height;
    resize(width, height, denser);
  };
  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    const css = entry?.contentBoxSize[0];
    if (entry === undefined || css === undefined) return;
    let w = css.inlineSize * ratioNow();
    let h = css.blockSize * ratioNow();
    // The browser's own device-pixel size is snapped to whole pixels, which
    // keeps edges crisp at fractional ratios (125%, 150%). Only trust it when
    // it agrees with CSS size x ratio: some environments (device emulation)
    // report CSS pixels there, which would leave the canvas blurry.
    const device = entry.devicePixelContentBoxSize?.[0];
    if (
      device !== undefined &&
      Math.abs(device.inlineSize - w) <= 2 &&
      Math.abs(device.blockSize - h) <= 2
    ) {
      w = device.inlineSize;
      h = device.blockSize;
    }
    apply(w, h);
  });
  // Observing again reports the size again, also when it is the same.
  const observe = (): void => {
    try {
      observer.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
      observer.observe(canvas);
    }
  };
  observe();
  onCleanup(() => observer.disconnect());

  // Moving the window to another monitor, or browser zoom, changes the ratio
  // without necessarily changing the size. Only the browser knows how it snaps
  // the canvas to whole pixels then: a size worked out here can be one off,
  // which blurs the picture.
  let query: MediaQueryList | undefined;
  const onChange = (): void => {
    observer.unobserve(canvas);
    observe();
    watchRatio();
  };
  const watchRatio = (): void => {
    query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", onChange, { once: true });
  };
  watchRatio();
  onCleanup(() => query?.removeEventListener("change", onChange));
}

/** Canvas pixel coordinates of a pointer event (physical pixels). */
export function canvasPoint(canvas: HTMLCanvasElement, e: { clientX: number; clientY: number }): { x: number; y: number } {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) * canvas.width) / Math.max(r.width, 1),
    y: ((e.clientY - r.top) * canvas.height) / Math.max(r.height, 1),
  };
}
