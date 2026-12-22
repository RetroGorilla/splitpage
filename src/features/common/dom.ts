export function cssAttr(value: unknown): string {
  return String(value == null ? "" : value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function isInsideTagOrLink(el: Element | null | undefined): boolean {
  return !!el?.closest(".tag-anchor, .who-anchor, a");
}

export function isInsideProtectedTagOrLink(el: Element | null | undefined): boolean {
  if (!el?.closest) return false;
  if (el.closest(".who-anchor, a")) return true;
  return !!protectedTagAt(el);
}

export function protectedTagAt(el: Element | null): Element | null {
  let protectedTag: Element | null = null;
  for (let tag = el?.closest(".tag-anchor"); tag; tag = tag.parentElement?.closest(".tag-anchor")) {
    if (tag.hasAttribute("data-tag-editing")) return protectedTag;
    if (tag.getAttribute("contenteditable") !== "true") protectedTag = tag;
  }
  return protectedTag;
}

const CARET_SPOT = "\u200b";

function isLocked(node: Node | null): boolean {
  return node?.nodeType === 1 && (node as Element).getAttribute("contenteditable") === "false";
}

function outermost(container: Node, node: Node, side: "previousSibling" | "nextSibling"): Node {
  let at = node;
  while (!at[side] && at.parentNode && at.parentNode !== container) at = at.parentNode;
  return at;
}

function leafBeside(container: Node, node: Node, side: "previousSibling" | "nextSibling"): Node | null {
  let at = outermost(container, node, side)[side];
  if (!at) return null;
  while (at.firstChild && !isLocked(at)) at = (side === "nextSibling" ? at.firstChild : at.lastChild) as ChildNode;
  return at.nodeType === 3 && !at.nodeValue ? leafBeside(container, at, side) : at;
}

export function isCaretSpot(container: Node, text: Text): boolean {
  if (text.data !== CARET_SPOT) return false;
  const before = leafBeside(container, text, "previousSibling"), after = leafBeside(container, text, "nextSibling");
  return isLocked(after) ? !before || before.nodeName === "BR" : !after && isLocked(before);
}

// why: with no text beside a locked tag or chip, the browser puts the caret on another line or outside the text
export function ensureCaretSpots(container: Element | null | undefined, atStart = false): void {
  if (!container?.firstElementChild) return;
  for (const locked of container.querySelectorAll('[contenteditable="false"]')) {
    const outer = locked.parentElement?.closest('[contenteditable="false"]');
    if (outer && container.contains(outer)) continue;
    const before = leafBeside(container, locked, "previousSibling");
    if (before ? before.nodeName === "BR" : atStart) {
      const first = outermost(container, locked, "previousSibling");
      first.parentNode?.insertBefore(document.createTextNode(CARET_SPOT), first);
    }
    if (!leafBeside(container, locked, "nextSibling")) container.appendChild(document.createTextNode(CARET_SPOT));
  }
}

export function passCaretSpot(selection: Selection | null, forward: boolean, extend: boolean): void {
  if (!selection?.focusNode || !extend && !selection.isCollapsed) return;
  let node = selection.focusNode, at = selection.focusOffset;
  if (node.nodeType === 1) {
    const beside = node.childNodes[forward ? at : at - 1];
    if (beside?.nodeType !== 3) return;
    node = beside;
    at = forward ? 0 : (beside as Text).data.length;
  }
  if (node.nodeType !== 3) return;
  const text = (node as Text).data, from = at;
  while (text[forward ? at : at - 1] === CARET_SPOT) at += forward ? 1 : -1;
  if (at === from) return;
  if (extend) selection.extend(node, at);
  else selection.collapse(node, at);
}
