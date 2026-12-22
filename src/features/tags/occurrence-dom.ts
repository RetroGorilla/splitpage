import { isRuledTagCategory } from "../../core/document/tags.ts";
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
