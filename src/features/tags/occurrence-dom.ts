import type { CellRange } from "../../application/editing/cell-editing.ts";
import { isRuledTagCategory } from "../../core/document/tags.ts";
import { domToPos } from "../common/cell-dom.ts";
import { setCellSelection } from "../common/cell-selection.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { ZWSP, ZWSP_RE } from "./plain-tag-text.ts";

export const OCCURRENCE_CELLS = "#rows .cell-editable, .wr-flow-visual-text";

export function caretInsideTag(tag: HTMLElement): void {
  const range = document.createRange();
  const text = tag.lastChild;
  if (text?.nodeType === 3) range.setStart(text, (text as Text).length);
  else range.setStart(tag, tag.childNodes.length);
  range.collapse(true);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}

export function tidyTagDraft(tag: HTMLElement): void {
  const texts: Text[] = [];
  const walker = tag.ownerDocument.createTreeWalker(tag, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  for (const text of texts) if (text.data.includes(ZWSP)) text.data = text.data.replace(ZWSP_RE, "");
  if (!isRuledTagCategory(tag.dataset.tagCat)) return;
  if (!texts.some(text => text.data.trim())) return;
  for (const text of texts) { text.data = text.data.trimStart(); if (text.data) break; }
  for (const text of texts.slice().reverse()) { text.data = text.data.trimEnd(); if (text.data) break; }
}

export function occurrenceCellOf(tag: Element): HTMLElement | null {
  const cell = tag.closest<HTMLElement>(OCCURRENCE_CELLS);
  return cell?.getAttribute("contenteditable") === "true" ? cell : null;
}

export function freshOccurrenceCell(previous: HTMLElement): HTMLElement | null {
  if (previous.isConnected) return previous;
  return [...document.querySelectorAll<HTMLElement>(OCCURRENCE_CELLS)]
    .find(cell => cell.dataset.id === previous.dataset.id && cell.dataset.field === previous.dataset.field &&
      cell.classList.contains("wr-flow-visual-text") === previous.classList.contains("wr-flow-visual-text")) ?? null;
}

export function placeOccurrenceButton(button: HTMLButtonElement, tag: HTMLElement, editing: boolean): void {
  const rect = tag.getBoundingClientRect();
  const width = button.offsetWidth, height = button.offsetHeight;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + "px";
  const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8)) + "px";
  const label = editing ? "Done" : "Edit tag";
  if (button.textContent !== label) button.textContent = label;
  if (button.hidden) button.hidden = false;
  if (!button.classList.contains("is-visible")) button.classList.add("is-visible");
  if (button.style.left !== left) button.style.left = left;
  if (button.style.top !== top) button.style.top = top;
}

export function syncSettledLiveTag(
  cell: HTMLElement, tag: HTMLElement, latest: string | null | undefined,
  beforeLength: number | null, caret: CellRange | null
): { readonly tag: HTMLElement; readonly at: number } | null {
  if (typeof latest !== "string" || beforeLength === null) return null;
  const cellTags = Array.from(cell.querySelectorAll<HTMLElement>(".tag-anchor"));
  const tagIndex = cellTags.indexOf(tag);
  if (tagIndex === -1) return null;
  const holder = cell.ownerDocument.createElement("div");
  holder.innerHTML = latest;
  const afterLength = domToPos(holder, holder, holder.childNodes.length);
  if (afterLength === null || afterLength === beforeLength) return null;
  const holderTags = Array.from(holder.querySelectorAll<HTMLElement>(".tag-anchor"));
  if (holderTags.length !== cellTags.length) return null;
  const next = holderTags[tagIndex];
  if (!next || next.dataset.tagCat !== tag.dataset.tagCat || next.dataset.tagName !== tag.dataset.tagName) return null;
  const nextFrom = domToPos(holder, next, 0);
  if (nextFrom === null) return null;
  cell.replaceChildren(...holder.childNodes);
  ensureCaretSpots(cell);
  next.setAttribute("data-tag-editing", "");
  next.setAttribute("contenteditable", "true");
  if (caret && next.textContent !== ZWSP) setCellSelection(next, caret.from, caret.to);
  else caretInsideTag(next);
  return { tag: next, at: nextFrom };
}

export function holdEmptyTag(tag: HTMLElement): void {
  tag.replaceChildren(document.createTextNode(ZWSP));
  caretInsideTag(tag);
}

export function reopenEmptyTag(cell: HTMLElement, previous: HTMLElement, emptiedHtml: string, at: number): HTMLElement | null {
  const cat = previous.getAttribute("data-tag-cat"), name = previous.getAttribute("data-tag-name");
  const holder = cell.ownerDocument.createElement("div");
  holder.innerHTML = emptiedHtml;
  // why: a mention touching another of its item merges with it in stored text; the cell then stays as it is
  const tag = Array.from(holder.querySelectorAll<HTMLElement>(".tag-anchor")).find(candidate =>
    candidate.getAttribute("data-tag-cat") === cat && candidate.getAttribute("data-tag-name") === name &&
    domToPos(holder, candidate, 0) === at && !(candidate.textContent ?? "").trim());
  if (!tag) return null;
  cell.replaceChildren(...holder.childNodes);
  ensureCaretSpots(cell);
  tag.setAttribute("data-tag-editing", "");
  tag.setAttribute("contenteditable", "true");
  holdEmptyTag(tag);
  return tag;
}
