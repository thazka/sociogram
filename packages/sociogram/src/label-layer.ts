// The labels as DOM elements above the canvas. Styled by CSS variables that the
// page sets on the canvas or any parent (all optional):
//   --sociogram-label-color, --sociogram-label-font (shorthand: size and family),
//   --sociogram-label-background, --sociogram-label-padding,
//   --sociogram-label-radius, --sociogram-label-shadow, --sociogram-label-offset.
// Styles are set through the CSSOM, which a strict `style-src` policy allows.

import { EMPHASIS, opacityOf } from "./label-controller.js";
import type { LabelStyle, LabelSurface, PlacedLabel } from "./label-controller.js";

const BASE =
  "position:absolute;left:0;top:0;margin:0;box-sizing:border-box;white-space:nowrap;pointer-events:none;user-select:none;will-change:transform;";
const LOOK =
  "color:var(--sociogram-label-color,#e6ebf5);font:var(--sociogram-label-font,12px system-ui,sans-serif);" +
  "background:var(--sociogram-label-background,transparent);padding:var(--sociogram-label-padding,1px 4px);" +
  "border-radius:var(--sociogram-label-radius,3px);text-shadow:var(--sociogram-label-shadow,0 0 3px rgba(0,0,0,.85));";
const LINE_HEIGHT = 1.3;
const WIDTH_CACHE_MAX = 5000;

export class DomLabelSurface implements LabelSurface {
  readonly #canvas: HTMLCanvasElement;
  readonly #layer: HTMLDivElement;
  readonly #pool: HTMLDivElement[] = [];
  readonly #texts: string[] = [];
  readonly #strong: boolean[] = [];
  readonly #widths = new Map<string, number>();
  #shown = 0;
  #lineHeight = "";
  #measure: CanvasRenderingContext2D | null | undefined;
  #font = "";

  constructor(canvas: HTMLCanvasElement) {
    this.#canvas = canvas;
    const layer = canvas.ownerDocument.createElement("div");
    layer.style.cssText = "position:absolute;overflow:hidden;pointer-events:none;";
    canvas.insertAdjacentElement("afterend", layer);
    this.#layer = layer;
  }

  style(): LabelStyle {
    const probe = this.#layer.ownerDocument.createElement("div");
    probe.style.cssText = `${BASE}${LOOK}visibility:hidden;margin-top:var(--sociogram-label-offset,2px);`;
    probe.textContent = "M";
    this.#layer.appendChild(probe);
    const css = getComputedStyle(probe);
    const size = parseFloat(css.fontSize) || 12;
    const style: LabelStyle = {
      prefix: `${css.fontStyle} ${css.fontWeight}`,
      family: css.fontFamily,
      size,
      color: css.color,
      background: css.backgroundColor,
      padX: parseFloat(css.paddingLeft) || 0,
      padY: parseFloat(css.paddingTop) || 0,
      offset: parseFloat(css.marginTop) || 0,
      lineHeight: size * LINE_HEIGHT,
    };
    probe.remove();
    return style;
  }

  measure(text: string, style: LabelStyle): number {
    const font = `${style.prefix} ${style.size}px ${style.family}`;
    if (font !== this.#font) {
      this.#font = font;
      this.#widths.clear();
    }
    const known = this.#widths.get(text);
    if (known !== undefined) return known;
    this.#measure ??= this.#layer.ownerDocument.createElement("canvas").getContext("2d");
    let width = text.length * style.size * 0.6; // a rough guess where 2D canvas is missing
    if (this.#measure) {
      this.#measure.font = font;
      width = this.#measure.measureText(text).width;
    }
    if (this.#widths.size >= WIDTH_CACHE_MAX) this.#widths.clear();
    this.#widths.set(text, width);
    return width;
  }

  place(items: readonly PlacedLabel[], style: LabelStyle, dimmedOpacity: number): void {
    // Read the layout once, then write.
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = this.#canvas;
    const box = this.#layer.style;
    box.left = `${offsetLeft}px`;
    box.top = `${offsetTop}px`;
    box.width = `${offsetWidth}px`;
    box.height = `${offsetHeight}px`;
    const lineHeight = `${style.lineHeight}px`;
    const restyle = lineHeight !== this.#lineHeight;
    this.#lineHeight = lineHeight;
    for (const [i, item] of items.entries()) {
      let el = this.#pool[i];
      if (el === undefined) {
        el = this.#layer.ownerDocument.createElement("div");
        el.style.cssText = BASE + LOOK;
        this.#layer.appendChild(el);
        this.#pool.push(el);
        this.#texts.push("");
        this.#strong.push(false);
      } else if (i >= this.#shown) {
        el.style.display = "";
      }
      const strong = item.emphasis === true;
      if (restyle || this.#texts[i] === "" || this.#strong[i] !== strong) {
        el.style.lineHeight = strong ? `${style.lineHeight * EMPHASIS}px` : lineHeight;
        el.style.fontSize = strong ? `${style.size * EMPHASIS}px` : "";
        el.style.fontWeight = strong ? "700" : "";
        this.#strong[i] = strong;
      }
      if (this.#texts[i] !== item.text) {
        el.textContent = item.text;
        this.#texts[i] = item.text;
      }
      el.style.transform = `translate(${item.left}px,${item.top}px)`;
      const opacity = opacityOf(item, dimmedOpacity);
      el.style.opacity = opacity === 1 ? "" : String(opacity);
    }
    for (let i = items.length; i < this.#shown; i++) (this.#pool[i] as HTMLDivElement).style.display = "none";
    this.#shown = items.length;
  }

  destroy(): void {
    this.#layer.remove();
    this.#pool.length = 0;
    this.#strong.length = 0;
  }
}
