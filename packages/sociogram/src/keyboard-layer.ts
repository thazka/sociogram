// What the keyboard needs on the page: a ring around the current node and a
// text that screen readers read out. The page can set the colour of the ring:
//   --sociogram-focus-color
// Styles are set through the CSSOM, which a strict `style-src` policy allows.

const BOX = "position:absolute;overflow:hidden;pointer-events:none;";
const RING =
  "position:absolute;left:0;top:0;box-sizing:border-box;border-radius:50%;display:none;will-change:transform;" +
  "border:2px solid var(--sociogram-focus-color,#fff);box-shadow:0 0 0 2px rgba(0,0,0,.75),inset 0 0 0 1px rgba(0,0,0,.75);";
/** On the page for screen readers only. */
const SPOKEN = "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;";
/** CSS pixels between a node and its ring, and the least radius of the ring. */
const GAP = 5;
const MIN_RADIUS = 9;

export class KeyboardLayer {
  readonly #canvas: HTMLCanvasElement;
  readonly #box: HTMLDivElement;
  readonly #ring: HTMLDivElement;
  readonly #spoken: HTMLDivElement;
  readonly #added: string[] = [];
  #at = "";

  constructor(canvas: HTMLCanvasElement, label: string) {
    this.#canvas = canvas;
    const make = (css: string): HTMLDivElement => {
      const el = canvas.ownerDocument.createElement("div");
      el.style.cssText = css;
      return el;
    };
    this.#box = make(BOX);
    this.#ring = make(RING);
    this.#spoken = make(SPOKEN);
    this.#box.append(this.#ring);
    this.#spoken.setAttribute("aria-live", "polite");
    canvas.after(this.#box, this.#spoken);
    // What the page says itself stays. As an "application" the canvas gets the
    // arrow keys, which a screen reader otherwise keeps to itself.
    const named = canvas.hasAttribute("aria-label") || canvas.hasAttribute("aria-labelledby");
    for (const [name, value] of Object.entries({ tabindex: "0", role: "application", ...(named ? {} : { "aria-label": label }) })) {
      if (canvas.hasAttribute(name)) continue;
      canvas.setAttribute(name, value);
      this.#added.push(name);
    }
  }

  /** Ring a node at this place in the canvas, in CSS pixels. */
  ring(x: number, y: number, radius: number): void {
    const r = Math.max(radius + GAP, MIN_RADIUS);
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = this.#canvas;
    const at = [x, y, r, offsetLeft, offsetTop, offsetWidth, offsetHeight].map((v) => v.toFixed(1)).join();
    if (at === this.#at) return;
    this.#at = at;
    const box = this.#box.style;
    box.left = `${offsetLeft}px`;
    box.top = `${offsetTop}px`;
    box.width = `${offsetWidth}px`;
    box.height = `${offsetHeight}px`;
    const ring = this.#ring.style;
    ring.width = ring.height = `${2 * r}px`;
    ring.transform = `translate(${x - r}px,${y - r}px)`;
    ring.display = "block";
  }

  hide(): void {
    this.#at = "";
    this.#ring.style.display = "none";
    this.#spoken.textContent = "";
  }

  say(text: string): void {
    this.#spoken.textContent = text;
  }

  destroy(): void {
    this.#box.remove();
    this.#spoken.remove();
    for (const name of this.#added) this.#canvas.removeAttribute(name);
  }
}
