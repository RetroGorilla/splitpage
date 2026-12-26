import { visibleView } from "../../features/common/visible-view.ts";
import { caretScrollAmount } from "../../features/editing/caret-scroll.ts";

const SCRIPT_TEXT = "#rows .cell-editable, .wr-heading, .wr-beat, #writer-doc, .wr-flow-visual-text";
const TYPING = ["beforeinput", "keydown", "paste", "cut", "compositionend"] as const;

function nearestScrollAncestor(el: Element): Element {
  let node = el.parentElement;
  while (node && node !== document.body) {
    const cs = getComputedStyle(node);
    if (/(auto|scroll)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

function pageScroller(): Element {
  return document.scrollingElement || document.documentElement;
}

export function chromeBottom(): number {
  return document.getElementById("root")?.querySelector(":scope > .topbar")?.getBoundingClientRect().bottom ?? 0;
}

function chromeBelow(viewBottom: number): number {
  const bar = document.querySelector(".phone-bar")?.getBoundingClientRect();
  if (!bar) return 0;
  return viewBottom < window.innerHeight ? Math.max(0, Math.min(bar.height, viewBottom - bar.top)) : bar.height;
}

let caretScroll: { readonly scroller: Element; readonly top: number; readonly left: number; readonly frame: number } | null = null;

export function forgetCaretScroll(): void {
  const kept = caretScroll;
  caretScroll = null;
  if (kept) window.cancelAnimationFrame(kept.frame);
}

export function keepCaretInView(cellEl: Element): void {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const caret = sel.getRangeAt(0).getBoundingClientRect();
  if (cellEl.classList.contains("wr-flow-visual-text")) {
    const box = cellEl.getBoundingClientRect();
    if (caret.height && caret.bottom > box.bottom) scrollForCaret(cellEl, Math.ceil(caret.bottom - box.bottom));
    else if (caret.height && caret.top < box.top) scrollForCaret(cellEl, Math.floor(caret.top - box.top));
    return;
  }
  let cellBox: DOMRect | null = null;
  let chrome: number | null = null;
  const cell = (): DOMRect => cellBox ??= cellEl.getBoundingClientRect();
  const view = visibleView(window);
  const height = view.bottom - view.top - chromeBelow(view.bottom);
  const underChrome = caretScrollAmount(caret, cell, height, () => chrome ??= chromeBottom(), view.top);
  const plain = chrome === null ? underChrome : caretScrollAmount(caret, cell, height, () => 0, view.top);
  if (!underChrome && !plain) return;
  const scroller = nearestScrollAncestor(cellEl);
  // why: the top bar sits over the page's top edge; an inner scroller keeps the window's own top margin
  const delta = scroller === pageScroller() ? underChrome : plain;
  if (!delta) return;
  scrollForCaret(scroller, delta);
}

function scrollForCaret(scroller: Element, delta: number): void {
  const before = scroller.scrollTop;
  // why: an instant scroll is done before the typed list is placed and is reported as one scroll event,
  // which scrolledToCaret can tell from a scroll the person makes
  scroller.scrollBy({ top: delta, behavior: "instant" });
  if (scroller.scrollTop !== before) claimAppScroll(scroller);
}

export function claimAppScroll(scroller: Element, untilScrolled = false): void {
  forgetCaretScroll();
  // why: a typing scroll's event comes before the next frame's callbacks, but a repaint's can come frames later
  const frame = untilScrolled ? 0 : window.requestAnimationFrame(() => { if (caretScroll?.frame === frame) caretScroll = null; });
  caretScroll = { scroller, top: scroller.scrollTop, left: scroller.scrollLeft, frame };
}

export function scrolledToCaret(scrolled: EventTarget | null): boolean {
  const kept = caretScroll;
  if (!kept || scrolled !== (kept.scroller === pageScroller() ? document : kept.scroller)) return false;
  const still = kept.scroller.scrollTop === kept.top && kept.scroller.scrollLeft === kept.left;
  // why: more than one list asks about the same scroll event, so only a moved page ends the record early
  if (!still) forgetCaretScroll();
  return still;
}

export function followTypedCaret(win: Window): () => void {
  let frame = 0;

  function follow(): void {
    frame = 0;
    const node = win.document.getSelection()?.focusNode;
    const cell = (node instanceof Element ? node : node?.parentElement)?.closest(SCRIPT_TEXT);
    if (cell) keepCaretInView(cell);
  }

  // why: the native editor writes the typed text itself, after this listener, so the caret is read in the next frame
  function typed(event: Event): void {
    if (event.type === "keydown" && (event as KeyboardEvent).key !== "Enter") return;
    if (!frame && event.target instanceof Element && event.target.closest(SCRIPT_TEXT)) {
      frame = win.requestAnimationFrame(follow);
    }
  }

  // why: only a view that shrinks can newly cover the caret; one that grows leaves a scrolled-away page alone
  // why: height times scale stays put while a person pinches, and only a keyboard or a toolbar changes it
  const full = (): number => win.visualViewport ? win.visualViewport.height * win.visualViewport.scale : win.innerHeight;
  let seen: number | null = null;
  let stopped = false;
  // why: this starts while a script is swapped in, and reading the view there lays the whole script out an extra time
  queueMicrotask(() => { if (!stopped) seen = full(); });
  function resized(): void {
    const height = full();
    const shrunk = seen !== null && height < seen - 1;
    seen = height;
    if (!shrunk || height >= win.innerHeight - 1 || frame) return;
    if (win.document.activeElement?.closest(SCRIPT_TEXT)) frame = win.requestAnimationFrame(follow);
  }

  for (const type of TYPING) win.addEventListener(type, typed, true);
  win.visualViewport?.addEventListener("resize", resized);
  return () => {
    stopped = true;
    win.visualViewport?.removeEventListener("resize", resized);
    for (const type of TYPING) win.removeEventListener(type, typed, true);
    if (frame) win.cancelAnimationFrame(frame);
  };
}
