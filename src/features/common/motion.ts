import { prefersReducedMotion } from "./glide.ts";

export function setShown(target: HTMLElement, shown: boolean): void {
  target.hidden = !shown;
  // why: a layer still fading out is drawn after it is hidden, so only inert keeps keys, focus and clicks out of it
  target.inert = !shown;
}

export function whenFaded(target: Element, done: () => void): void {
  const running = typeof target.getAnimations === "function" ? target.getAnimations() : [];
  if (running.length === 0) { done(); return; }
  void Promise.allSettled(running.map((animation) => animation.finished)).then(done);
}

export function restartAnimation(el: HTMLElement, name: string): void {
  el.classList.remove(name);
  void el.offsetWidth;
  el.classList.add(name);
}

export function jumpBehavior(window: Window): ScrollBehavior {
  return prefersReducedMotion(window) ? "instant" : "smooth";
}
