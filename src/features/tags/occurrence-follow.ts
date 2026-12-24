import { createViewLifetime } from "../common/view-lifetime.ts";
import { occurrenceCellOf, placeOccurrenceButton } from "./occurrence-dom.ts";

type Realm = Window & { readonly ResizeObserver?: typeof ResizeObserver };

function movesWith(animation: Animation, tag: Element): boolean {
  const effect = animation.effect as KeyframeEffect | null;
  const target = effect?.target;
  return animation.playState === "running" && !!target && target !== tag && target.contains(tag) &&
    Number(effect.getComputedTiming().endTime) < Infinity;
}

export function followOccurrence(button: HTMLButtonElement, shown: () => { readonly tag: HTMLElement | null; readonly editing: boolean }) {
  const life = createViewLifetime(window);
  const Observer = (window as Realm).ResizeObserver;
  const resized = Observer ? new Observer(() => { place(); follow(); }) : null;
  let watched: Element | null = null;
  let frame = 0;
  let held = false;

  function watch(from: Element | null): void {
    if (!resized || watched === from) return;
    watched = from;
    resized.disconnect();
    // why: text added above, a panel or a centred page moves the tag while its own cell keeps its size
    for (let node = from; node; node = node.parentElement) resized.observe(node);
  }

  function place(): void {
    // why: a button that moves between press and release gets no click, so it waits for the release
    if (held && !button.hidden) return;
    const { tag, editing } = shown();
    if (!tag?.isConnected || !occurrenceCellOf(tag) || !tag.getClientRects().length) {
      if (!button.hidden) button.hidden = true;
      watch(null);
      return;
    }
    watch(tag.parentElement);
    placeOccurrenceButton(button, tag, editing);
  }

  function follow(): void {
    if (frame || button.hidden || typeof window.requestAnimationFrame !== "function") return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (!life.active() || button.hidden) return;
      place();
      const { tag } = shown();
      if (tag && document.getAnimations?.().some(animation => movesWith(animation, tag))) follow();
    });
  }

  life.listen(window, "scroll", follow, { capture: true, passive: true });
  life.listen(window, "resize", follow);
  life.listen(window, "mousedown", event => { held = event.target === button; }, true);
  life.listen(window, "mouseup", () => { if (held) { held = false; follow(); } }, true);
  life.release(() => {
    resized?.disconnect();
    if (frame) window.cancelAnimationFrame(frame);
  });
  return { place, held: () => held, dispose: life.dispose };
}
