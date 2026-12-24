const PHONE_BAR_QUERY = "(max-width: 760px)";
const SHORT_WINDOW_QUERY = "(max-height: 820px)";
const TIGHTER = ["pp-bar-tight", "pp-bar-tighter"];

export function sizePrompterBar(el: HTMLElement, controlsHidden: boolean): boolean {
  const was = el.className;
  size(el, controlsHidden);
  return was !== el.className;
}

function size(el: HTMLElement, controlsHidden: boolean): void {
  const bar = el.querySelector<HTMLElement>(".prompter-bar");
  const sized = bar && typeof window.matchMedia === "function" && !window.matchMedia(PHONE_BAR_QUERY).matches ? bar : null;
  const short = !!sized && window.matchMedia(SHORT_WINDOW_QUERY).matches;
  if (sized && controlsHidden) {
    if (short) el.classList.add("pp-bar-compact");
    return;
  }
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
