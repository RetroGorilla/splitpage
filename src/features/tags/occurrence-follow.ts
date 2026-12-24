import { addListener } from "../common/listeners.ts";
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
  let watching: ReturnType<typeof createViewLifetime> | null = null;
  let resized: ResizeObserver | null = null;
  let watched: Element | null = null;
  let release: (() => void) | null = null;
  let frame = 0;

  function stop(): void {
    watching?.dispose();
    watching = null;
    resized?.disconnect();
    resized = null;
    watched = null;
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
  }

  function hide(): void {
    if (!button.hidden) button.hidden = true;
    stop();
  }

  function watch(from: Element | null): void {
    if (!watching) {
      const Observer = (window as Realm).ResizeObserver;
      resized = Observer ? new Observer(() => { place(); follow(); }) : null;
      watching = createViewLifetime(window);
      watching.listen(window, "scroll", follow, { capture: true, passive: true });
      watching.listen(window, "resize", follow);
    }
    if (!resized || watched === from) return;
    watched = from;
    resized.disconnect();
    // why: text added above, a panel or a centred page moves the tag while its own cell keeps its size
    for (let node = from; node; node = node.parentElement) resized.observe(node);
  }

  function place(): void {
    // why: a button that moves between press and release gets no click, so it waits for the release
    if (release && !button.hidden) return;
    const { tag, editing } = shown();
    if (!tag?.isConnected || !occurrenceCellOf(tag) || !tag.getClientRects().length) {
      hide();
      return;
    }
    watch(tag.parentElement);
    placeOccurrenceButton(button, tag, editing);
  }

  function follow(): void {
    if (button.hidden) { stop(); return; }
    if (frame || typeof window.requestAnimationFrame !== "function") return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (button.hidden) { stop(); return; }
      place();
      const { tag } = shown();
      if (tag && document.getAnimations?.().some(animation => movesWith(animation, tag))) follow();
    });
  }

  function letGo(): void {
    release?.();
    release = null;
  }

  function press(): void {
    letGo();
    release = addListener(window, "mouseup", () => { letGo(); follow(); }, true);
  }

  return { place, hide, press, held: () => release !== null, dispose(): void { letGo(); stop(); } };
}
