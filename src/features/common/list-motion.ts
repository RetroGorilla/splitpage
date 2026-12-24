import { cssDurationMs } from "./css-duration.ts";
import { cancelGlide, prefersReducedMotion } from "./glide.ts";

const LIST_MOTION_ID = "list-motion";

export interface Spot {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface Shift {
  readonly dx: number;
  readonly dy: number;
}

export function listMotionOK(window: Window): boolean {
  return typeof Element !== "undefined" && !!Element.prototype.animate && !window.document.hidden && !prefersReducedMotion(window);
}

export function measureSpots(elements: Iterable<Element>, keyOf: (el: Element) => string): Map<string, Spot> {
  const spots = new Map<string, Spot>();
  for (const el of elements) {
    const { left, top, width, height } = el.getBoundingClientRect();
    spots.set(keyOf(el), { left, top, width, height });
  }
  return spots;
}

export function shiftFrom(before: Spot | undefined, el: Element): Shift | null {
  if (!before?.height) return null;
  const now = el.getBoundingClientRect();
  const dx = before.left - now.left, dy = before.top - now.top;
  return Math.abs(dx) < 1 && Math.abs(dy) < 1 ? null : { dx, dy };
}

export function stopListMotion(el: Element): void {
  cancelGlide(el, LIST_MOTION_ID);
}

export function playListMotion(window: Window, el: Element, frames: Keyframe[], lessMs = 0): Animation {
  const animation = el.animate(frames, {
    duration: cssDurationMs(window, "--dur-move", 180) - lessMs,
    easing: window.getComputedStyle(window.document.documentElement).getPropertyValue("--ease-standard").trim() || "ease"
  });
  animation.id = LIST_MOTION_ID;
  return animation;
}

export function slide(window: Window, el: Element, { dx, dy }: Shift, lessMs = 0): Animation {
  return playListMotion(window, el, [{ transform: "translate(" + dx + "px, " + dy + "px)" }, { transform: "translate(0, 0)" }], lessMs);
}
