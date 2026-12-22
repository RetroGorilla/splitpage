import { domToPos } from "../common/cell-dom.ts";
import { cellSelection, setCellSelection } from "../common/cell-selection.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { isRuledTagCategory } from "../../core/document/tags.ts";
import type { openOccurrenceDraft } from "./occurrence-draft.ts";
import { ZWSP, ZWSP_RE } from "./plain-tag-text.ts";

type OccurrenceDraft = NonNullable<ReturnType<typeof openOccurrenceDraft>>;
type DraftClipboard = (cell: HTMLElement, data: DataTransfer, cut: boolean) => void;

const OCCURRENCE_CELLS = "#rows .cell-editable, .wr-flow-visual-text";

export function createTagOccurrenceEditor(ports: {
  readonly choose: (cell: HTMLElement) => void;
  readonly settle: (cell?: Element) => void;
  readonly prepare?: () => void;
  readonly shared?: () => boolean;
  readonly draft?: (cell: HTMLElement, tag: HTMLElement) => OccurrenceDraft | null;
  readonly clipboard?: DraftClipboard;
  readonly composed?: () => void;
}) {
  const life = createViewLifetime(window);
  const button = document.createElement("button");
  button.type = "button";
  button.id = "tag-edit-action";
  button.className = "tag-suggest tag-edit-action";
  button.textContent = "Edit tag";
  button.hidden = true;
  document.body.append(button);
  let selected: HTMLElement | null = null;
  type Editing = { cell: HTMLElement; tag: HTMLElement; draft: OccurrenceDraft | null; initial: string; removed: boolean; at: number | null; caret: CellRange | null };
  let editing: Editing | null = null;
  let draftLife: ReturnType<typeof createViewLifetime> | null = null;
  let composing = false;
  let committing = false;

  function caretInside(tag: HTMLElement): void {
    const range = document.createRange();
    const text = tag.lastChild;
    if (text?.nodeType === 3) range.setStart(text, (text as Text).length);
    else range.setStart(tag, tag.childNodes.length);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  }

  function holdEmpty(current: Editing): void {
    current.tag.replaceChildren(document.createTextNode(ZWSP));
    caretInside(current.tag);
  }

  function reopenEmpty(current: Editing, at: number): boolean {
    if (!current.draft || !current.cell.isConnected) return false;
    const cat = current.tag.getAttribute("data-tag-cat"), name = current.tag.getAttribute("data-tag-name");
    const holder = current.cell.ownerDocument.createElement("div");
    holder.innerHTML = current.draft.emptied(current.cell, at);
    // why: a mention touching another of its item merges with it in stored text; the cell then stays as it is
    const tag = Array.from(holder.querySelectorAll<HTMLElement>(".tag-anchor")).find(candidate =>
      candidate.getAttribute("data-tag-cat") === cat && candidate.getAttribute("data-tag-name") === name &&
      domToPos(holder, candidate, 0) === at && !(candidate.textContent ?? "").trim());
    if (!tag) return false;
    current.cell.replaceChildren(...holder.childNodes);
    ensureCaretSpots(current.cell);
    current.tag = tag;
    tag.setAttribute("data-tag-editing", "");
    tag.setAttribute("contenteditable", "true");
    holdEmpty(current);
    return true;
  }

  function tidyDraft(tag: HTMLElement): void {
    const texts: Text[] = [];
    const walker = tag.ownerDocument.createTreeWalker(tag, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
    for (const text of texts) if (text.data.includes(ZWSP)) text.data = text.data.replace(ZWSP_RE, "");
    if (!isRuledTagCategory(tag.dataset.tagCat)) return;
    if (!texts.some(text => text.data.trim())) return;
    for (const text of texts) { text.data = text.data.trimStart(); if (text.data) break; }
    for (const text of texts.slice().reverse()) { text.data = text.data.trimEnd(); if (text.data) break; }
  }

  function cellOf(tag: Element): HTMLElement | null {
    const cell = tag.closest<HTMLElement>(OCCURRENCE_CELLS);
    return cell?.getAttribute("contenteditable") === "true" ? cell : null;
  }

  function freshCell(previous: HTMLElement): HTMLElement | null {
    if (previous.isConnected) return previous;
    return [...document.querySelectorAll<HTMLElement>(OCCURRENCE_CELLS)]
      .find(cell => cell.dataset.id === previous.dataset.id && cell.dataset.field === previous.dataset.field &&
        cell.classList.contains("wr-flow-visual-text") === previous.classList.contains("wr-flow-visual-text")) ?? null;
  }

  function refresh(): void {
    if (editing && (!editing.cell.isConnected || !editing.tag.isConnected)) {
      discardChanged();
      if (editing && (!editing.cell.isConnected || !editing.tag.isConnected)) finish();
    }
    const tag = editing?.tag ?? selected;
    if (!tag?.isConnected || !cellOf(tag) || !tag.getClientRects().length) {
      if (!button.hidden) button.hidden = true;
      return;
    }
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

  function close(current: NonNullable<typeof editing>): void {
    editing = null;
    composing = false;
    draftLife?.dispose();
    draftLife = null;
    current.tag.removeAttribute("data-tag-editing");
    current.tag.setAttribute("contenteditable", "false");
    selected = null;
    button.hidden = true;
  }

  function noteCaret(): void {
    const caret = editing && cellSelection(editing.tag);
    if (editing && caret) editing.caret = caret;
  }

  function endComposing(): void {
    if (!composing) return;
    noteCaret();
    composing = false;
    ports.composed?.();
  }

  function followChange(current: Editing, latest: string): boolean {
    const at = current.draft?.wordsNow(), cell = freshCell(current.cell);
    if (!at || !cell) return false;
    const holder = cell.ownerDocument.createElement("div");
    holder.innerHTML = latest;
    const tag = Array.from(holder.querySelectorAll<HTMLElement>(".tag-anchor")).find(candidate =>
      candidate.dataset.tagCat === current.tag.dataset.tagCat && candidate.dataset.tagName === current.tag.dataset.tagName &&
      domToPos(holder, candidate, 0) === at.from && domToPos(holder, candidate, candidate.childNodes.length) === at.to);
    if (!tag) return false;
    noteCaret();
    const active = document.activeElement;
    const typing = active === document.body || active === button || current.cell.contains(active) || cell.contains(active);
    cell.replaceChildren(...holder.childNodes);
    ensureCaretSpots(cell);
    const draft = ports.draft?.(cell, tag);
    if (!draft) return false;
    current.initial = cell.innerHTML;
    tag.replaceChildren(...current.tag.childNodes);
    Object.assign(current, { cell, tag, draft, at: at.from });
    tag.setAttribute("data-tag-editing", "");
    tag.setAttribute("contenteditable", "true");
    if (typing) {
      cell.focus({ preventScroll: true });
      // why: the browser takes no letters before the invisible character that holds an emptied tag open
      if (current.caret && tag.textContent !== ZWSP) setCellSelection(tag, current.caret.from, current.caret.to);
      else caretInside(tag);
    }
    return true;
  }

  function discardChanged(): boolean {
    const current = editing;
    if (!current?.draft) return false;
    const latest = current.draft.changedHtml();
    if (latest === undefined) return false;
    if (latest !== null && followChange(current, latest)) return false;
    close(current);
    if (current.cell.isConnected && current.cell.contains(current.tag)) {
      current.cell.innerHTML = latest ?? "";
      ensureCaretSpots(current.cell);
    }
    current.draft.noticeChanged();
    return true;
  }

  function finish(cancel = false): boolean {
    if (!editing) return false;
    endComposing();
    if (!editing || discardChanged()) return true;
    const current = editing;
    const returnFocus = document.activeElement === button || (!!current.draft && current.cell.contains(document.activeElement));
    if (!cancel && (current.cell.isConnected || !current.draft)) ports.settle(current.draft ? current.cell : undefined);
    if (editing !== current || discardChanged()) return true;
    close(current);
    if (current.draft && current.tag.isConnected) tidyDraft(current.tag);
    const after = current.tag.isConnected && !cancel
      ? domToPos(current.cell, current.tag, current.tag.childNodes.length)
      : cellSelection(current.cell)?.from;
    const beforeLength = current.cell.isConnected ? domToPos(current.cell, current.cell, current.cell.childNodes.length) : null;
    const tail = after != null && beforeLength != null ? beforeLength - after : null;
    const index = current.removed ? -1 : [...current.cell.querySelectorAll(".tag-anchor")].indexOf(current.tag);
    const count = current.cell.querySelectorAll(".tag-anchor").length;
    if (current.draft) {
      const html = current.cell.innerHTML;
      if (html !== current.initial) {
        const tag = !current.removed && current.cell.contains(current.tag) ? current.tag : null;
        const commit = cancel ? null : current.draft.prepare(tag, html);
        if (current.cell.isConnected) current.cell.innerHTML = current.initial;
        commit?.();
      }
      if (current.draft.live && current.cell.isConnected) {
        current.cell.innerHTML = current.draft.storedHtml() ?? current.initial;
        ensureCaretSpots(current.cell);
        // why: letters of a live edit are stored without a repaint, and a cell not painted since takes no typing
        current.draft.repaint();
      }
    }
    const active = document.activeElement;
    const cell = freshCell(current.cell);
    const mayFocus = current.draft ? active === document.body || active === button || !!cell?.contains(active) : current.tag.isConnected;
    if (returnFocus && mayFocus && cell) {
      cell.focus({ preventScroll: true });
      // why: a rename changes the item's other mentions too, so the tag is found by its place among the tags
      const tags = cell.querySelectorAll<HTMLElement>(".tag-anchor"), tag = tags.length === count ? tags[index] : undefined;
      const afterLength = domToPos(cell, cell, cell.childNodes.length);
      // why: settling a pending B-roll line before removing a tag shortens the cell ahead of the caret
      const at = tag ? domToPos(cell, tag, tag.childNodes.length)
        : afterLength != null && tail != null && afterLength >= tail ? afterLength - tail : after;
      if (at != null) setCellSelection(cell, at);
    }
    return true;
  }

  function activate(): void {
    if (editing) { finish(); return; }
    const tag = selected;
    const cell = tag && cellOf(tag);
    if (!tag?.isConnected || !cell) return;
    const needsDraft = isRuledTagCategory(tag.dataset.tagCat) || ports.shared?.();
    const draft = needsDraft ? ports.draft?.(cell, tag) ?? null : null;
    if (needsDraft && ports.draft && !draft) return;
    ports.prepare?.();
    editing = { cell, tag, draft, initial: draft ? cell.innerHTML : "", removed: false, at: domToPos(cell, tag, 0), caret: null };
    if (draft) {
      listenWhileDrafting();
      draftLife?.release(draft.onChange(discardChanged));
    }
    tag.setAttribute("data-tag-editing", "");
    tag.setAttribute("contenteditable", "true");
    cell.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(tag);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    noteCaret();
    refresh();
  }

  life.listen(document, "mousedown", event => {
    if (event.target.closest("#tag-edit-action, .wr-flow-visual-tag")) { event.preventDefault(); return; }
    const tag = event.target.closest<HTMLElement>(".tag-anchor");
    const targetCell = tag && cellOf(tag);
    if (tag && targetCell) {
      if (editing?.tag.contains(tag)) { event.stopPropagation(); return; }
      const index = editing?.draft ? [...targetCell.querySelectorAll(".tag-anchor")].indexOf(tag) : -1;
      finish();
      const picked = tag.isConnected ? tag : freshCell(targetCell)?.querySelectorAll<HTMLElement>(".tag-anchor")[index];
      if (!picked) return;
      selected = picked;
      event.preventDefault();
      cellOf(picked)?.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNode(picked);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      refresh();
      return;
    }
    if (!event.target.closest(".mini-toolbar, .tag-field, #tag-open-hint, #tag-ghost") &&
      (!editing?.cell.contains(event.target) || (editing.draft && !editing.tag.contains(event.target)))) {
      finish(); selected = null; refresh();
    }
  }, true);
  life.listen(document, "click", event => {
    if (event.target.closest("#tag-edit-action")) { event.preventDefault(); activate(); }
    if (event.target.closest(".wr-flow-visual-tag")) {
      const cell = event.target.closest(".wr-flow-visual-box")?.querySelector<HTMLElement>(".wr-flow-visual-text");
      if (cell) ports.choose(cell);
    }
  });
  life.listen(document, "selectionchange", () => {
    if (editing) {
      noteCaret();
      const selection = window.getSelection();
      if (editing.draft && editing.cell.contains(selection?.anchorNode ?? null) &&
        (!editing.tag.contains(selection?.anchorNode ?? null) || !editing.tag.contains(selection?.focusNode ?? null))) finish();
      refresh();
      return;
    }
    const selection = window.getSelection();
    if (selection?.rangeCount) {
      const range = selection.getRangeAt(0);
      const node = range.startContainer;
      const element = node.nodeType === 1 ? node as Element : node.parentElement;
      const child = node.childNodes[range.startOffset];
      const tag = child?.nodeType === 1 && (child as HTMLElement).matches(".tag-anchor") ? child as HTMLElement : element?.closest<HTMLElement>(".tag-anchor");
      selected = tag && cellOf(tag) ? tag : null;
    } else selected = null;
    refresh();
  });

  function listenWhileDrafting(): void {
    const active = createViewLifetime(window);
    draftLife = active;
    active.listen(document, "focusout", event => {
      if (!editing?.draft || !editing.cell.contains(event.target)) return;
      const next = (event as FocusEvent).relatedTarget;
      if (next instanceof Element && !editing.cell.contains(next) &&
        !next.closest("#tag-edit-action, .mini-toolbar, .tag-field, #tag-open-hint, #tag-ghost")) finish();
    }, true);
    active.listen(window, "compositionstart", event => {
      if (editing?.draft && editing.cell.contains(event.target)) composing = true;
    }, true);
    active.listen(window, "compositionend", endComposing, true);
    active.listen(window, "beforeinput", event => {
      if (!editing?.draft || !editing.cell.contains(event.target) || event.isComposing) return;
      if (editing.tag.isConnected) editing.at = domToPos(editing.cell, editing.tag, 0);
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") { finish(); return; }
      if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish();
        return;
      }
      const range = event.getTargetRanges?.()[0];
      if (range && (!editing.tag.contains(range.startContainer) || !editing.tag.contains(range.endContainer))) event.preventDefault();
    }, true);
    active.listen(window, "input", event => {
      const current = editing;
      if (!current?.draft || !current.cell.contains(event.target as Node) || (event as InputEvent).isComposing) return;
      // why: an emptied mention stays open for a replacement name, even where the browser dropped its empty element
      if (!current.tag.isConnected) { if (current.at !== null) reopenEmpty(current, current.at); refresh(); }
      else if (!current.tag.textContent) holdEmpty(current);
      else if (current.draft.live) {
        const commit = current.draft.prepare(current.tag, current.cell.innerHTML);
        current.draft = null;
        // why: keep the cell marked as drafting while its live letter repaints, or a shifted B-roll line closes Edit tag
        committing = true;
        try { commit(); }
        finally { committing = false; }
        if (editing === current) current.draft = ports.draft?.(current.cell, current.tag) ?? null;
      }
      noteCaret();
    }, true);

    for (const type of ["cut", "paste"] as const) {
      active.listen(window, type, event => {
        if (!editing?.draft || !editing.cell.contains(event.target)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const selection = window.getSelection();
        if (!event.clipboardData || !editing.tag.contains(selection?.anchorNode ?? null) ||
          !editing.tag.contains(selection?.focusNode ?? null)) return;
        ports.clipboard?.(editing.cell, event.clipboardData, type === "cut");
      }, true);
    }
    active.listen(window, "drop", event => {
      if (editing?.draft && editing.cell.contains(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }

  return {
    finish,
    finishDraft: () => { if (editing?.draft) finish(); },
    refresh,
    drafting: (cell: Element) => editing?.cell === cell && (!!editing.draft || committing),
    composing: () => composing,
    beforeWrite(cell: Element): (() => void) | null {
      const saved = editing;
      if (!saved || saved.cell !== cell || !saved.tag.isConnected) return null;
      if (discardChanged() || saved.cell !== cell) return null;
      const from = domToPos(cell, saved.tag, 0);
      const cat = saved.tag.getAttribute("data-tag-cat"), name = saved.tag.getAttribute("data-tag-name");
      return () => {
        if (editing !== saved) return;
        const selection = cellSelection(cell);
        const tag = Array.from(cell.querySelectorAll<HTMLElement>(".tag-anchor")).find(candidate =>
          candidate.getAttribute("data-tag-cat") === cat && candidate.getAttribute("data-tag-name") === name &&
          domToPos(cell, candidate, 0) === from);
        if (!tag) {
          if (saved.draft && from !== null && reopenEmpty(saved, from)) { refresh(); return; }
          if (saved.draft) { saved.removed = true; finish(); }
          else { editing = null; selected = null; refresh(); }
          return;
        }
        saved.tag = tag;
        tag.setAttribute("data-tag-editing", "");
        tag.setAttribute("contenteditable", "true");
        if (selection) {
          if (saved.draft && from !== null) setCellSelection(tag, Math.max(0, selection.from - from), Math.max(0, selection.to - from));
          else setCellSelection(cell, selection.from, selection.to);
        }
        refresh();
      };
    },
    dispose(): void {
      discardChanged();
      if (editing) {
        const current = editing;
        close(current);
        if (current.draft && current.cell.isConnected) current.cell.innerHTML = (current.draft.live && current.draft.storedHtml()) || current.initial;
      }
      selected = null;
      life.dispose();
      button.remove();
    }
  };
}
