// Node labels of a graph in space, where nodes pass behind each other while it
// turns. A label goes when its node has been hidden for a while, not at once,
// and comes and goes softly; otherwise turning a large graph would make them
// flicker. The plane has none of this.

/** How long a node has to be hidden until its label goes. */
export const HIDDEN_MS = 300;
/** How long a label takes to come or go. */
export const FADE_MS = 150;
/** A slow frame does not skip the fade. */
const LONGEST_FRAME_MS = 50;

interface Fade {
  /** 0 to 1. */
  shown: number;
  hiddenSince: number | undefined;
}

export class LabelFades {
  /** The nodes whose labels are on screen, wholly or in part. */
  readonly #fades = new Map<number, Fade>();
  #now = 0;
  #step = 0;
  #whole = true;
  #pending = false;

  /** Labels are still changing by themselves: look again in the next frame. */
  get pending(): boolean {
    return this.#pending;
  }

  /** Forget all labels. The next ones are there at once. */
  reset(): void {
    this.#fades.clear();
    this.#pending = false;
    this.#whole = true;
  }

  /** The next labels are placed as they will be in the end, for a picture. */
  settle(): void {
    this.#whole = true;
  }

  /** A new frame. */
  begin(now: number): void {
    this.#step = this.#pending ? Math.min(now - this.#now, LONGEST_FRAME_MS) / FADE_MS : 0;
    this.#now = now;
    this.#pending = false;
  }

  /** The nodes of labels on screen that `chosen` does not have. */
  others(chosen: ReadonlySet<number>): number[] {
    return [...this.#fades.keys()].filter((node) => !chosen.has(node));
  }

  /** Whether a node that was chosen for a label gets one. */
  wants(node: number, hidden: boolean): boolean {
    const fade = this.#fades.get(node);
    if (!hidden) {
      if (fade !== undefined) fade.hiddenSince = undefined;
      return true;
    }
    if (fade === undefined || this.#whole) return false;
    fade.hiddenSince ??= this.#now;
    if (this.#now - fade.hiddenSince >= HIDDEN_MS) return false;
    this.#pending = true;
    return true;
  }

  /** How strong the label of a node is that is to be on screen. */
  come(node: number): number {
    let fade = this.#fades.get(node);
    if (fade === undefined) {
      fade = { shown: 0, hiddenSince: undefined };
      this.#fades.set(node, fade);
    }
    return this.#move(fade, 1);
  }

  /** The same for one that is not to be there any more; at 0 it is gone. */
  go(node: number): number {
    const fade = this.#fades.get(node);
    if (fade === undefined) return 0;
    const shown = this.#move(fade, 0);
    if (shown === 0) this.#fades.delete(node);
    return shown;
  }

  /** All labels of this frame are known. */
  end(): void {
    this.#whole = false;
  }

  #move(fade: Fade, to: 0 | 1): number {
    const by = to === 1 ? this.#step : -this.#step;
    fade.shown = this.#whole ? to : Math.min(Math.max(fade.shown + by, 0), 1);
    if (fade.shown !== to) this.#pending = true;
    return fade.shown;
  }
}
