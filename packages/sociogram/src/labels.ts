// Label options and input checks. Bad input throws `RangeError` and changes nothing.

/** Largest number a label count may be (the engine enforces the same limit). */
export const MAX_LABEL_COUNT = 10_000;
/** Most annotations a view holds. */
export const MAX_ANNOTATIONS = 500;

export interface LabelOptions {
  /** Draw labels at all. Default `true` (nothing is drawn until the data has `labels`). */
  show?: boolean;
  /** Label this many of the heaviest nodes on screen. Default `100`. */
  maxLabels?: number;
  /** Also label this many nodes spread evenly over the screen. Default `0`. */
  dynamic?: number;
  /** Nodes that are labelled whenever they are on screen. Unknown indices are ignored. */
  ids?: ArrayLike<number>;
  /** Label the node under the pointer. Default `true`. */
  showHovered?: boolean;
  /** Label the focused node (see `setFocusedNode`, `zoomToNode`). Default `true`. */
  showFocused?: boolean;
  /** While a selection is active, label selected nodes. Default `true`. */
  showSelected?: boolean;
  /** While a selection is active, label at most this many selected nodes. Default `100`. */
  maxSelected?: number;
  /** While a selection is active, also label nodes outside it, dimmed. Default `true`. */
  showUnselected?: boolean;
  /** Opacity of labels outside an active selection, 0 to 1. Default `0.2`. */
  unselectedOpacity?: number;
}

/** A text at a fixed place in the world. */
export interface LabelAnnotation {
  x: number;
  y: number;
  text: string;
}

export interface ResolvedLabelOptions {
  show: boolean;
  maxLabels: number;
  dynamic: number;
  ids: Uint32Array;
  showHovered: boolean;
  showFocused: boolean;
  showSelected: boolean;
  maxSelected: number;
  showUnselected: boolean;
  unselectedOpacity: number;
}

export const DEFAULT_LABEL_OPTIONS: ResolvedLabelOptions = {
  show: true,
  maxLabels: 100,
  dynamic: 0,
  ids: new Uint32Array(0),
  showHovered: true,
  showFocused: true,
  showSelected: true,
  maxSelected: 100,
  showUnselected: true,
  unselectedOpacity: 0.2,
};

function count(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_LABEL_COUNT) {
    throw new RangeError(`${what} must be a whole number from 0 to ${MAX_LABEL_COUNT}`);
  }
  return value;
}

function flag(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") throw new RangeError(`${what} must be true or false`);
  return value;
}

/** `patch` laid over `base`; throws without changing `base` for a bad value or unknown key. */
export function resolveLabelOptions(base: ResolvedLabelOptions, patch: LabelOptions | undefined): ResolvedLabelOptions {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) continue;
    switch (key) {
      case "show":
      case "showHovered":
      case "showFocused":
      case "showSelected":
      case "showUnselected":
        out[key] = flag(value, key);
        break;
      case "maxLabels":
      case "dynamic":
      case "maxSelected":
        out[key] = count(value as number, key);
        break;
      case "unselectedOpacity": {
        const v = value as number;
        if (!Number.isFinite(v) || v < 0 || v > 1) throw new RangeError("unselectedOpacity must be between 0 and 1");
        out.unselectedOpacity = v;
        break;
      }
      case "ids": {
        const list = value as ArrayLike<number>;
        const ids = new Uint32Array(list.length);
        for (let i = 0; i < list.length; i++) {
          const v = list[i] as number;
          if (!Number.isInteger(v) || v < 0 || v > 0xffff_ffff) throw new RangeError(`ids[${i}] is not a node index: ${String(v)}`);
          ids[i] = v;
        }
        out.ids = ids;
        break;
      }
      default:
        throw new RangeError(`unknown label option "${key}"`);
    }
  }
  return out;
}

/** One text per node. Returns the list itself (not a copy): do not change it afterwards. */
export function checkLabels(labels: readonly string[], nodeCount: number): readonly string[] {
  if (labels.length !== nodeCount) {
    throw new RangeError(`labels must have one text per node (${nodeCount} expected, got ${labels.length})`);
  }
  for (let i = 0; i < labels.length; i++) {
    if (typeof labels[i] !== "string") throw new RangeError(`labels[${i}] is not a string`);
  }
  return labels;
}

/** One finite number per node, as the engine wants them. */
export function checkWeights(weights: ArrayLike<number>, nodeCount: number): Float32Array {
  if (weights.length !== nodeCount) {
    throw new RangeError(`labelWeights must have one number per node (${nodeCount} expected, got ${weights.length})`);
  }
  const out = Float32Array.from(weights);
  for (let i = 0; i < out.length; i++) {
    if (!Number.isFinite(out[i])) throw new RangeError(`labelWeights[${i}] is not a finite number`);
  }
  return out;
}

export function checkAnnotations(list: readonly LabelAnnotation[]): readonly LabelAnnotation[] {
  if (list.length > MAX_ANNOTATIONS) throw new RangeError(`at most ${MAX_ANNOTATIONS} annotations`);
  const copy: LabelAnnotation[] = [];
  for (const [i, a] of list.entries()) {
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) throw new RangeError(`annotation ${i}: x and y must be finite numbers`);
    if (typeof a.text !== "string") throw new RangeError(`annotation ${i}: text must be a string`);
    copy.push({ x: a.x, y: a.y, text: a.text });
  }
  return copy;
}
