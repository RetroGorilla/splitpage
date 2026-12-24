import { holdListPlace } from "../../features/common/keep-place.ts";
import type { Watched } from "../../features/common/keep-place.ts";
import { stopListMotion } from "../../features/common/list-motion.ts";
import { PLACE_KEPT } from "../../features/writer/flow-beat-menu.ts";
import { tagGhost, updateTagGhost } from "../../features/tags/production-tags.ts";
import { claimAppScroll } from "./follow-typed-caret.ts";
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
  const view = scroller?.ownerDocument.defaultView;
  if (!scroller || !view || document.getElementById("writer")?.hidden !== false) return () => {};
  const top = scroller.scrollTop;
  const restore = holdListPlace(scroller, WRITER_ITEMS, writerLine(scroller));
  return () => {
    restore();
    writerControls()?.writerFlowControl()?.placeVisualAside();
    // why: the browser's own anchoring moves the page too, so any move during this paint counts as the app's
    if (scroller.scrollTop === top) return;
    claimAppScroll(scroller);
    if (tagGhost) updateTagGhost(tagGhost.cellEl);
    scroller.dispatchEvent(new view.Event(PLACE_KEPT));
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

let waitingForRelease = false;

function holdCommentsPlace(): () => void {
  const list = document.getElementById("comments-list");
  if (!list || document.getElementById("comments-panel")?.hidden !== false) return () => {};
  const hold = () => {
    // why: a card still sliding would be measured where it is drawn and not where it comes to rest
    for (const card of list.querySelectorAll(".comment-card")) stopListMotion(card);
    return holdListPlace(list, ".comment-card", commentLine(list));
  };
  if (!list.matches(":active")) return hold();
  if (waitingForRelease) return () => {};
  waitingForRelease = true;
  // why: the list is redrawn only after the press on it ends, so its place is read then and put back afterwards
  const released = () => {
    waitingForRelease = false;
    for (const ending of ["pointerup", "pointercancel", "blur"]) window.removeEventListener(ending, released);
    window.setTimeout(hold(), 0);
  };
  for (const ending of ["pointerup", "pointercancel", "blur"]) window.addEventListener(ending, released);
  return () => {};
}

export function holdReadingPlaces(): () => void {
  const restores = [holdWriterPlace(), holdCommentsPlace()];
  return () => { for (const restore of restores) restore(); };
}
