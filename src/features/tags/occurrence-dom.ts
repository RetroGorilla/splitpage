import type { CellRange } from "../../application/editing/cell-editing.ts";
import { isRuledTagCategory } from "../../core/document/tags.ts";
import { domToPos } from "../common/cell-dom.ts";
import { cellSelection, setCellSelection } from "../common/cell-selection.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { ZWSP, ZWSP_RE } from "./plain-tag-text.ts";

const AUDIO_BEAT = "#writer-doc .wr-beat";
export const OCCURRENCE_CELLS = "#rows .cell-editable, .wr-flow-visual-text, " + AUDIO_BEAT;

export function isAudioBeat(cell: Element): boolean {
  return cell.classList.contains("wr-beat");
}

// why: the Writer's Audio text is one editor around all its beats, so the browser reports the focus and every key there
export function editableHost(cell: HTMLElement): HTMLElement {
  if (isAudioBeat(cell)) return document.getElementById("writer-doc") ?? cell;
  return cell.getAttribute("contenteditable") === "true" ? cell : cell.closest<HTMLElement>('[contenteditable="true"]') ?? cell;
}

export function fillOccurrenceCell(cell: HTMLElement, html: string | HTMLElement): void {
  const beat = isAudioBeat(cell), first = cell.firstChild;
  // why: a run-on beat starts with a zero-width space that keeps its first word apart from the beat before
  const lead = beat && first?.nodeType === 3 && (first as Text).data.startsWith(ZWSP);
  if (typeof html === "string") cell.innerHTML = html;
  else cell.replaceChildren(...html.childNodes);
  if (lead) cell.prepend(document.createTextNode(ZWSP));
  ensureCaretSpots(cell, beat);
}

function beatOccurrence(beat: HTMLElement, pressed: HTMLElement | null): HTMLElement | null {
  const shown = cellSelection(beat);
  if (!shown || shown.from === shown.to) return null;
  const tag = [...beat.querySelectorAll<HTMLElement>(".tag-anchor")].find(candidate =>
    domToPos(beat, candidate, 0) === shown.from && domToPos(beat, candidate, candidate.childNodes.length) === shown.to);
  return tag && pressed && tag.contains(pressed) ? pressed : tag ?? null;
}

export function selectedOccurrence(pressed: HTMLElement | null): HTMLElement | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const node = range.startContainer;
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  const beat = element?.closest<HTMLElement>(AUDIO_BEAT);
  // why: text is selected freely across beats there, so only a selection of exactly one tag offers to edit it
  const child = beat ? null : node.childNodes[range.startOffset];
  const tag = beat ? range.collapsed ? null : beatOccurrence(beat, pressed)
    : child?.nodeType === 1 && (child as HTMLElement).matches(".tag-anchor") ? child as HTMLElement : element?.closest<HTMLElement>(".tag-anchor");
  return tag && occurrenceCellOf(tag) ? tag : null;
}

export function selectOccurrence(tag: HTMLElement, inside: boolean): void {
  const range = document.createRange();
  if (inside) range.selectNodeContents(tag);
  else range.selectNode(tag);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}

export function occurrenceInHtml(cell: HTMLElement, latest: string, previous: HTMLElement, at: CellRange): { holder: HTMLElement; tag: HTMLElement } | null {
  const holder = cell.ownerDocument.createElement("div");
  holder.innerHTML = latest;
  const tag = Array.from(holder.querySelectorAll<HTMLElement>(".tag-anchor")).find(candidate =>
    candidate.dataset.tagCat === previous.dataset.tagCat && candidate.dataset.tagName === previous.dataset.tagName &&
    domToPos(holder, candidate, 0) === at.from && domToPos(holder, candidate, candidate.childNodes.length) === at.to);
  return tag ? { holder, tag } : null;
}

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
  return cell && editableHost(cell).getAttribute("contenteditable") === "true" ? cell : null;
}

export function freshOccurrenceCell(previous: HTMLElement): HTMLElement | null {
  if (previous.isConnected) return previous;
  return [...document.querySelectorAll<HTMLElement>(OCCURRENCE_CELLS)]
    .find(cell => cell.dataset.id === previous.dataset.id && cell.dataset.field === previous.dataset.field && isAudioBeat(cell) === isAudioBeat(previous) &&
      cell.classList.contains("wr-flow-visual-text") === previous.classList.contains("wr-flow-visual-text")) ?? null;
}

export function positionAfterTag(cell: HTMLElement, index: number, previous: HTMLElement): number | null {
  const tag = cell.querySelectorAll<HTMLElement>(".tag-anchor")[index];
  return tag && tag.dataset.tagCat === previous.dataset.tagCat ? domToPos(cell, tag, tag.childNodes.length) : null;
}

export function createOccurrenceButton(): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "tag-edit-action";
  button.className = "tag-suggest tag-edit-action";
  button.textContent = "Edit tag";
  button.hidden = true;
  document.body.append(button);
  return button;
}

export function placeOccurrenceButton(button: HTMLButtonElement, tag: HTMLElement, editing: boolean): void {
  const rect = tag.getBoundingClientRect();
  const width = button.offsetWidth, height = button.offsetHeight;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + "px";
  const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8)) + "px";
  const label = editing ? "Done" : "Edit tag";
  const roof = Math.max(document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0,
    tag.closest(".writer-scroll")?.getBoundingClientRect().top ?? 0);
  const away = rect.bottom < roof || rect.top > window.innerHeight;
  if (button.hasAttribute("data-tag-away") !== away) button.toggleAttribute("data-tag-away", away);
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
  fillOccurrenceCell(cell, holder);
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

export function reopenEmptyDraft(edit: {
  cell: HTMLElement; tag: HTMLElement; draft: { readonly emptied: (cell: HTMLElement, at: number) => string } | null;
}, at: number): boolean {
  if (!edit.draft || !edit.cell.isConnected) return false;
  const tag = reopenEmptyTag(edit.cell, edit.tag, edit.draft.emptied(edit.cell, at), at);
  if (!tag) return false;
  edit.tag = tag;
  return true;
}

function reopenEmptyTag(cell: HTMLElement, previous: HTMLElement, emptiedHtml: string, at: number): HTMLElement | null {
  const cat = previous.getAttribute("data-tag-cat"), name = previous.getAttribute("data-tag-name");
  const holder = cell.ownerDocument.createElement("div");
  holder.innerHTML = emptiedHtml;
  // why: a mention touching another of its item merges with it in stored text; the cell then stays as it is
  const tag = Array.from(holder.querySelectorAll<HTMLElement>(".tag-anchor")).find(candidate =>
    candidate.getAttribute("data-tag-cat") === cat && candidate.getAttribute("data-tag-name") === name &&
    domToPos(holder, candidate, 0) === at && !(candidate.textContent ?? "").trim());
  if (!tag) return null;
  fillOccurrenceCell(cell, holder);
  tag.setAttribute("data-tag-editing", "");
  tag.setAttribute("contenteditable", "true");
  holdEmptyTag(tag);
  return tag;
}
