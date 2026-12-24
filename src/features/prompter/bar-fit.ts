const PHONE_BAR_QUERY = "(max-width: 760px)";
const SHORT_WINDOW_QUERY = "(max-height: 820px)";
const TIGHTER = ["pp-bar-tight", "pp-bar-tighter"];

export function sizePrompterBar(el: HTMLElement, controlsHidden: boolean): boolean {
  const was = el.className + el.style.cssText;
  size(el);
  holdReadingLine(el, controlsHidden);
  return was !== el.className + el.style.cssText;
}

function heightOf(el: HTMLElement, part: string): number {
  return el.querySelector(part)?.getBoundingClientRect().height ?? 0;
}

// why: hidden controls give their room to the script unevenly, so the script is offset to keep its line on the screen
function holdReadingLine(el: HTMLElement, controlsHidden: boolean): void {
  const foot = el.querySelector<HTMLElement>(".prompter-foot");
  if (foot) foot.inert = controlsHidden;
  const more = controlsHidden ? heightOf(el, ".prompter-top") - heightOf(el, ".prompter-foot") : 0;
  el.style.setProperty("--pp-over-top", Math.max(0, -more) + "px");
  el.style.setProperty("--pp-over-bottom", Math.max(0, more) + "px");
}

function size(el: HTMLElement): void {
  const bar = el.querySelector<HTMLElement>(".prompter-bar");
  const sized = bar && typeof window.matchMedia === "function" && !window.matchMedia(PHONE_BAR_QUERY).matches ? bar : null;
  const short = !!sized && window.matchMedia(SHORT_WINDOW_QUERY).matches;
  el.classList.remove("pp-bar-compact", ...TIGHTER);
  if (!sized || (!short && !barOverflows(el, sized))) return;
  el.classList.add("pp-bar-compact");
  if (!barOverflows(el, sized)) return;
  const fits = TIGHTER.some(name => { el.classList.add(name); return !barOverflows(el, sized); });
  // why: a bar that wraps even at its tightest keeps the compact labels
  if (!fits) el.classList.remove(...TIGHTER);
}

function barOverflows(el: HTMLElement, bar: HTMLElement): boolean {
  bar.classList.add("pp-bar-measure");
  const contentRight = bar.getBoundingClientRect().right - (parseFloat(getComputedStyle(bar).paddingRight) || 0);
  const overflows = bar.scrollWidth > bar.clientWidth + 1 || Array.prototype.some.call(bar.children, function (child: Element) {
    return child.getBoundingClientRect().right > contentRight + 1;
  });
  bar.classList.remove("pp-bar-measure");
  return overflows;
}
