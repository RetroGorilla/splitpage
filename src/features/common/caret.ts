import { protectedTagAt } from "./dom.ts";
import { domToPos } from "./cell-dom.ts";

export function caretOutOfLinkEnd(cellEl: Element): void {
  const sel = window.getSelection() as Selection;
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  const node = (r.startContainer.nodeType === 3 ? r.startContainer.parentNode : r.startContainer) as Element | null;
  const a = node && node.closest ? node.closest("a") : null;
  if (!a || !cellEl.contains(a)) return;
  const rest = document.createRange();
  rest.selectNodeContents(a);
  rest.setStart(r.startContainer, r.startOffset);
  if (rest.toString().replace(/\u200B/g, "")) return;
  const after = document.createRange();
  after.setStartAfter(a);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);
}

export function placeCaretAtEdge(el: Node, edge: "start" | "end"): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(edge === "start");
  sel.removeAllRanges();
  sel.addRange(range);
}

export function caretTextOffset(el: Element): number {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return 0;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return 0;
  const probe = document.createRange();
  probe.selectNodeContents(el);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString().length;
}

export function placeCaretAtTextOffset(el: Element, offset: number): void {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
  let node: Node | null;
  let seen = 0, target: Node | null = null, targetOffset = 0;
  while ((node = walker.nextNode())) {
    const len = (node.nodeValue as string).length;
    if (seen + len >= offset) { target = node; targetOffset = offset - seen; break; }
    seen += len;
  }
  const range = document.createRange();
  const parent = target ? target.parentNode as Element | null : null;
  const atomic = protectedTagAt(parent);
  if (target && atomic) {
    if (domToPos(el, target, targetOffset) === domToPos(el, atomic, 0)) {
      range.setStartBefore(atomic);
    } else {
      range.setStartAfter(atomic);
    }
  } else if (target) {
    range.setStart(target, Math.min(targetOffset, (target.nodeValue as string).length));
  } else {
    range.selectNodeContents(el);
  }
  range.collapse(true);
  const sel = window.getSelection() as Selection;
  sel.removeAllRanges();
  sel.addRange(range);
}
