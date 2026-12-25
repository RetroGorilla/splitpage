export function cssAttr(value: unknown): string {
  return String(value == null ? "" : value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function targetOf(realm: Pick<typeof globalThis, "Element">, e: Event): Element | null {
  return e.target instanceof realm.Element ? e.target : null;
}

export function closestTarget(realm: Pick<typeof globalThis, "Element">, e: Event, selector: string): Element | null {
  return targetOf(realm, e)?.closest(selector) ?? null;
}

export function idOf(el: Element): string {
  return el.getAttribute("data-id") || "";
}

export function isFileDrag(e: DragEvent): boolean {
  const types = e.dataTransfer && e.dataTransfer.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) if (types[i] === "Files") return true;
  return false;
}

export function isTag<K extends keyof HTMLElementTagNameMap>(el: Element, tag: K): el is HTMLElementTagNameMap[K] {
  return el.tagName.toLowerCase() === tag;
}

export function highlightsSupported(): boolean {
  return !!(window.CSS && CSS.highlights && window.Highlight);
}

export function setTextIfChanged(el: Element | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

export function isInsideTagOrLink(el: Element | null | undefined): boolean {
  return !!el?.closest(".tag-anchor, .who-anchor, a");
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

export function htmlWithoutSpots(cell: Element): string {
  return cell.innerHTML.replaceAll(CARET_SPOT, "");
}

export function isCaretSpot(container: Node, text: Text): boolean {
  if (text.data !== CARET_SPOT) return false;
  const before = leafBeside(container, text, "previousSibling"), after = leafBeside(container, text, "nextSibling");
  return isLocked(after) ? !before || before.nodeName === "BR" : !after && (isLocked(before) || before?.nodeName === "BR");
}

function endsInBreak(container: Node): boolean {
  let at = container.lastChild;
  while (at && (at.nodeType === 3 && !at.nodeValue || at.lastChild && !isLocked(at))) {
    at = at.nodeType === 3 ? at.previousSibling : at.lastChild;
  }
  return at?.nodeName === "BR";
}

// why: with no text beside a locked tag or chip, the browser puts the caret on another line or outside the text
export function ensureCaretSpots(container: Element | null | undefined, atStart = false): void {
  if (!container?.firstElementChild) return;
  // why: a closing break has no line of its own until something follows it
  if (endsInBreak(container)) container.appendChild(document.createTextNode(CARET_SPOT));
  for (const locked of container.querySelectorAll('[contenteditable="false"]')) {
    const outer = locked.parentElement?.closest('[contenteditable="false"]');
    if (outer && container.contains(outer)) continue;
    const before = leafBeside(container, locked, "previousSibling");
    if (before ? before.nodeName === "BR" : atStart || locked.matches(".broll-key")) {
      const first = outermost(container, locked, "previousSibling");
      first.parentNode?.insertBefore(document.createTextNode(CARET_SPOT), first);
    }
    if (!leafBeside(container, locked, "nextSibling")) container.appendChild(document.createTextNode(CARET_SPOT));
  }
}

export function passCaretSpot(selection: Selection | null, forward: boolean, extend: boolean): void {
  const focus = selection?.focusNode;
  if (!selection || !focus) return;
  const parent = focus.nodeType === 1 ? focus as Element : focus.parentElement;
  const cell = parent?.closest(".wr-beat, .cell-editable") ?? parent;
  if (!cell) return;
  if (!extend && !selection.isCollapsed && (!cell.contains(selection.anchorNode) || selection.toString() !== CARET_SPOT)) return;
  let node: Node | null = focus, at = selection.focusOffset;
  if (node.nodeType === 1) {
    node = node.childNodes[forward ? at : at - 1] ?? null;
    at = forward ? 0 : node?.nodeValue?.length ?? 0;
  }
  if (node?.nodeType === 3 && at === (forward ? node.nodeValue?.length : 0)) {
    node = leafBeside(cell, node, forward ? "nextSibling" : "previousSibling");
    at = forward ? 0 : node?.nodeValue?.length ?? 0;
  }
  if (node?.nodeType !== 3) return;
  const text = (node as Text).data, from = at;
  while (text[forward ? at : at - 1] === CARET_SPOT) at += forward ? 1 : -1;
  if (at === from) return;
  // why: the browser already steps across the word break at the start of a run-on beat
  if (!forward && at === 0 && node === cell.firstChild && cell.matches(".wr-beat:not(.no-gap)")) return;
  if (extend) selection.extend(node, at);
  else selection.collapse(node, at);
}
