// The label methods of `SociogramView`, in their own base class so the view
// file stays small. The label layer is created the first time labels or
// annotations are set, so a view that never uses labels pays nothing.

import { SpaceMethods } from "./space-methods.js";
import type { ZoomToNodeOptions } from "./camera.js";
import { LabelController } from "./label-controller.js";
import type { ClusterNames } from "./label-controller.js";
import { DomLabelSurface } from "./label-layer.js";
import { checkAnnotations } from "./labels.js";
import type { LabelAnnotation, LabelOptions, ResolvedLabelOptions } from "./labels.js";
import type { Sociogram } from "./wasm/sociogram_web.js";

/** While labels are drawn, node positions are read this often (in frames) instead of the default. */
const LABEL_SNAPSHOT_EVERY = 2;

export abstract class LabelMethods extends SpaceMethods {
  #labels: LabelController | undefined;

  protected abstract labelCanvas(): HTMLCanvasElement;

  /** Change label options; throws `RangeError`, changing nothing, for a bad value or unknown key. */
  setLabels(options: LabelOptions): void {
    this.#controller().setOptions(options);
  }

  getLabelOptions(): Readonly<ResolvedLabelOptions> {
    return this.#controller().options;
  }

  /** Texts at fixed world positions. Replaces the previous ones. */
  setAnnotations(annotations: readonly LabelAnnotation[]): void {
    const checked = checkAnnotations(annotations);
    this.#controller().setAnnotations(checked);
  }

  /** The node whose label is always shown (see `showFocused`); `null` for none. `zoomToNode` sets it. */
  setFocusedNode(index: number | null): void {
    if (index !== null && (!Number.isInteger(index) || index < 0)) throw new RangeError("index must be a node index or null");
    this.#controller().setFocused(index ?? -1);
  }

  override zoomToNode(index: number, options?: ZoomToNodeOptions): void {
    super.zoomToNode(index, options);
    this.#labels?.setFocused(index);
  }

  /** Frames between position snapshots: more often while labels follow moving nodes. */
  protected get snapshotEvery(): number {
    return this.#labels?.active === true ? LABEL_SNAPSHOT_EVERY : 6;
  }

  protected get labelsActive(): boolean {
    return this.#labels?.active === true;
  }

  /** New data: its texts (or none) replace the old ones, and the focus is dropped. */
  protected labelsData(texts: readonly string[] | undefined): void {
    if (texts === undefined && this.#labels === undefined) return;
    const labels = this.#controller();
    labels.setTexts(texts);
    labels.setFocused(-1);
  }

  /** The graph changed (see `LabelController.remap`). */
  protected labelsRemap(nodeMap: Int32Array, count: number, added: readonly string[] | undefined): void {
    if (this.#labels === undefined && added === undefined) return;
    this.#controller().remap(nodeMap, count, added);
  }

  /** Name the clusters on screen (see `LabelController.setClusters`). */
  protected labelsClusters(clusters: ClusterNames | undefined): void {
    if (clusters === undefined && this.#labels === undefined) return;
    this.#controller().setClusters(clusters);
  }

  /** The texts of the nodes as they are now. */
  protected labelTexts(): readonly string[] | undefined {
    return this.#labels?.texts;
  }

  protected labelsHover(index: number): void {
    this.#labels?.setHovered(index);
  }

  protected labelsInvalidate(): void {
    this.#labels?.invalidate();
  }

  protected updateLabels(engine: Sociogram, snapshotUpdated: boolean): void {
    this.#labels?.update(engine, this.cameraRatio(), snapshotUpdated);
  }

  /** Up to date labels for a picture, drawn on `ctx` at `scale` times the canvas size. */
  protected drawLabels(ctx: CanvasRenderingContext2D, scale: number): void {
    const labels = this.#labels;
    if (labels !== undefined && labels.active) labels.drawOnto(ctx, this.cameraRatio() * scale);
  }

  /** Bring the labels up to date now, before a screenshot. */
  protected refreshLabels(engine: Sociogram): void {
    this.#labels?.restyle();
    this.#labels?.settle();
    this.#labels?.update(engine, this.cameraRatio(), false);
  }

  protected destroyLabels(): void {
    this.#labels?.destroy();
    this.#labels = undefined;
  }

  #controller(): LabelController {
    return (this.#labels ??= new LabelController(new DomLabelSurface(this.labelCanvas())));
  }
}
