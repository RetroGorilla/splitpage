export interface GlideMotion {
  readonly id: string;
  readonly shift: number;
  readonly from: number;
  readonly duration: number;
  readonly delay?: number;
  readonly reducedFrom: number;
  readonly reducedDuration: number;
}

export const GLIDE_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
export const FLOW_STAGE_ID = "flow-stage";
export const ROW_SLIDE_ID = "row-slide";

export function rowsSliding(rows: Element): boolean {
  return typeof rows.getAnimations === "function" &&
    rows.getAnimations({ subtree: true }).some(animation => animation.id === ROW_SLIDE_ID && animation.playState === "running");
}

export function prefersReducedMotion(window: Window): boolean {
  try {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function cancelGlide(target: Element | null | undefined, id: string): void {
  if (!target || typeof target.getAnimations !== "function") return;
  for (const animation of target.getAnimations()) {
    if (animation.id === id) animation.cancel();
  }
}

export function glideIn(window: Window, target: Element | null | undefined, motion: GlideMotion): Animation | null {
  if (!target || typeof target.animate !== "function") return null;
  cancelGlide(target, motion.id);
  const reduced = prefersReducedMotion(window);
  const shift = reduced ? 0 : motion.shift;
  const from: Keyframe = { opacity: reduced ? motion.reducedFrom : motion.from };
  const to: Keyframe = { opacity: 1 };
  if (shift !== 0) {
    from.transform = `translate3d(${shift}px, 0, 0)`;
    to.transform = "translate3d(0, 0, 0)";
  }
  const animation = target.animate([from, to], {
    duration: reduced ? motion.reducedDuration : motion.duration,
    easing: reduced ? "ease-out" : GLIDE_EASING,
    ...(motion.delay && !reduced ? { delay: motion.delay, fill: "backwards" as const } : {})
  });
  animation.id = motion.id;
  return animation;
}
