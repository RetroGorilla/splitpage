import { visibleView } from "../common/visible-view.ts";

export function placeFlowVisualBox(win: Window, box: HTMLElement, beat: DOMRect): void {
  const view = visibleView(win);
  const width = Math.min(360, win.innerWidth - 24);
  box.style.width = width + "px";
  box.style.left = Math.max(12, Math.min(beat.left, win.innerWidth - width - 12)) + "px";
  box.style.maxHeight = view.bottom - view.top < win.innerHeight ? view.bottom - view.top - 24 + "px" : "";
  const height = box.getBoundingClientRect().height;
  box.style.top = Math.max(view.top + 12, Math.min(beat.bottom + 8, view.bottom - height - 12)) + "px";
}