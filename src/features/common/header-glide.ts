import { cssDurationMs } from "./css-duration.ts";
import { cancelGlide } from "./glide.ts";

export interface PartMeasurement {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
}

const HEADER_GLIDE_ID = "header-glide";

export function headerMotionOK(window: Window): boolean {
  try {
    if (typeof Element === "undefined" || !Element.prototype.animate) return false;
    if (window.document.hidden) return false;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  } catch (e) { return false; }
  return true;
}

export function headerParts(topbar: Element): Element[] {
  const out: Element[] = [];
  const strip = topbar.querySelector<HTMLElement>(".rundown");
  if (strip && !strip.hidden) {
    const ruler = strip.querySelector(".rundown-ruler");
    const track = strip.querySelector(".rundown-track");
    if (ruler) out.push(ruler);
    if (track) out.push(track);
  }
  for (const child of Array.from(topbar.children)) if (!child.matches(".topbar-row, .rundown")) out.push(child);
  let sib = topbar.nextElementSibling;
  while (sib) { out.push(sib); sib = sib.nextElementSibling; }
  return out;
}

export function measureParts(window: Window, parts: readonly Element[]): PartMeasurement[] {
  return parts.map(function (el) {
    const r = el.getBoundingClientRect();
    let opacity = 1;
    try { opacity = parseFloat(window.getComputedStyle(el).opacity); } catch (e) {}
    return { top: r.top, left: r.left, width: r.width, height: r.height,
             opacity: isFinite(opacity) ? opacity : 1 };
  });
}

export function stopHeaderGlide(parts: readonly Element[]): void {
  for (const part of parts) cancelGlide(part, HEADER_GLIDE_ID);
}

export function playParts(window: Window, parts: readonly Element[], before: readonly PartMeasurement[]): Animation[] {
  const after = measureParts(window, parts);
  const moveMs = cssDurationMs(window, "--dur-move", 180);
  const enterMs = cssDurationMs(window, "--dur-enter", 180);
  const easeStandard = "cubic-bezier(0.2, 0, 0, 1)";
  const easeEnter = "cubic-bezier(0.05, 0.7, 0.1, 1)";
  const playing: Animation[] = [];
  function start(el: Element, frames: Keyframe[], duration: number, easing: string): void {
    const animation = el.animate(frames, { duration, easing });
    animation.id = HEADER_GLIDE_ID;
    playing.push(animation);
  }

  for (let i = 0; i < parts.length; i++) {
    const el = parts[i];
    const b = before[i];
    const a = after[i];
    if (!el || !a || !b) continue;
    if (!a.width && !a.height) continue;
    if (!b.width && !b.height) {
      start(el, [{ opacity: 0 }, { opacity: 1 }], enterMs, easeEnter);
      continue;
    }
    const dx = b.left - a.left;
    const dy = b.top - a.top;
    const scale = (el.id === "doc-title" && a.height) ? b.height / a.height : 1;
    const fades = Math.abs(b.opacity - a.opacity) >= 0.01;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(scale - 1) < 0.01 && !fades) continue;
    const from: Keyframe = {
      transformOrigin: "left top",
      transform: "translate(" + dx + "px, " + dy + "px) scale(" + scale + ")"
    };
    const to: Keyframe = { transformOrigin: "left top", transform: "none" };
    if (fades) { from.opacity = b.opacity; to.opacity = a.opacity; }
    start(el, [from, to], moveMs, easeStandard);
  }
  return playing;
}

export function glideHeader(topbar: Element | null | undefined, change: () => void): void {
  const window = topbar?.ownerDocument.defaultView;
  if (!topbar || !window || !headerMotionOK(window)) { change(); return; }
  const parts = headerParts(topbar);
  const before = measureParts(window, parts);
  stopHeaderGlide(parts);
  change();
  playParts(window, parts, before);
}
