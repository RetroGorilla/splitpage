import { holdListPlace } from "../../features/common/keep-place.ts";
import type { Watched } from "../../features/common/keep-place.ts";
import { writerControls } from "./writer.ts";

const WRITER_ITEMS = ".wr-beat, .wr-heading";

function onScreen(scroller: Element, top: number): boolean {
  const view = scroller.getBoundingClientRect();
  return top >= view.top && top < view.bottom;
}

function caretTop(item: Element): number | null {
  const selection = window.getSelection();
  if (!selection?.focusNode || !item.contains(selection.focusNode)) return null;
  const caret = document.createRange();
  caret.setStart(selection.focusNode, selection.focusOffset);
  const rect = caret.getBoundingClientRect();
  return rect.height ? rect.top : null;
}

function writerLine(scroller: HTMLElement): Watched | null {
  const box = document.activeElement?.closest<HTMLElement>(".wr-flow-visual-text");
  if (box?.dataset.id) {
    const beat = scroller.querySelector('.wr-beat[data-id="' + CSS.escape(box.dataset.id) + '"]');
    return beat && onScreen(scroller, beat.getBoundingClientRect().top) ? { item: beat, top: () => null } : null;
  }
  const node = window.getSelection()?.focusNode;
  const item = (node instanceof Element ? node : node?.parentElement)?.closest(WRITER_ITEMS);
  const top = item && scroller.contains(item) ? caretTop(item) : null;
  return item && top !== null && onScreen(scroller, top) ? { item, top: caretTop } : null;
}

function holdWriterPlace(): () => void {
  const scroller = document.getElementById("writer-scroll");
  if (!scroller || document.getElementById("writer")?.hidden !== false) return () => {};
  const restore = holdListPlace(scroller, WRITER_ITEMS, writerLine(scroller));
  return () => {
    restore();
    writerControls()?.writerFlowControl()?.placeVisualAside();
  };
}

function commentLine(list: HTMLElement): Watched | null {
  const active = document.activeElement;
  const typing = active && list.contains(active) ? active.closest(".comment-card") : null;
  if (typing && active && onScreen(list, active.getBoundingClientRect().top)) {
    return { item: typing, top: card => card.contains(active) ? active.getBoundingClientRect().top : null };
  }
  const pointed = list.querySelector(".comment-card:hover");
  return pointed ? { item: pointed, top: card => card.querySelector(".comment-resolve")?.getBoundingClientRect().top ?? null } : null;
}

function holdCommentsPlace(): () => void {
  const list = document.getElementById("comments-list");
  if (!list || document.getElementById("comments-panel")?.hidden !== false) return () => {};
  const hold = () => holdListPlace(list, ".comment-card", commentLine(list));
  if (!list.matches(":active")) return hold();
  // why: the list is redrawn only after the press on it ends, so its place is read then and put back afterwards
  window.addEventListener("pointerup", () => { window.setTimeout(hold(), 0); }, { once: true });
  return () => {};
}

export function holdReadingPlaces(): () => void {
  const restores = [holdWriterPlace(), holdCommentsPlace()];
  return () => { for (const restore of restores) restore(); };
}
