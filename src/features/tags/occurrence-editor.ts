import { domToPos } from "../common/cell-dom.ts";
import { cellSelection, setCellSelection } from "../common/cell-selection.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { isRuledTagCategory } from "../../core/document/tags.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import {
  caretInsideTag, createOccurrenceButton, editableHost, fillOccurrenceCell, freshOccurrenceCell, holdEmptyTag, isAudioBeat, occurrenceCellOf, occurrenceInHtml,
  positionAfterTag, reopenEmptyTag, selectedOccurrence, selectOccurrence, syncSettledLiveTag, tidyTagDraft
} from "./occurrence-dom.ts";
import { followOccurrence } from "./occurrence-follow.ts";
import { listenForDraftClipboard } from "./occurrence-clipboard.ts";
import type { OccurrenceClipboard } from "./occurrence-clipboard.ts";
import type { openOccurrenceDraft } from "./occurrence-draft.ts";
import { ZWSP, ZWSP_RE } from "./plain-tag-text.ts";

type OccurrenceDraft = NonNullable<ReturnType<typeof openOccurrenceDraft>>;

export function createTagOccurrenceEditor(ports: {
  readonly choose: (cell: HTMLElement) => void;
  readonly settle: (cell?: Element) => void;
  readonly prepare?: () => void;
  readonly shared?: () => boolean;
  readonly draft?: (cell: HTMLElement, tag: HTMLElement) => OccurrenceDraft | null;
  readonly clipboard?: OccurrenceClipboard;
  readonly composed?: () => void;
}) {
  const life = createViewLifetime(window);
  const button = createOccurrenceButton();
  let selected: HTMLElement | null = null;
  let pressed: HTMLElement | null = null;
  type Editing = { cell: HTMLElement; tag: HTMLElement; draft: OccurrenceDraft | null; initial: string; removed: boolean; at: number | null; caret: CellRange | null; was: string };
  let editing: Editing | null = null;
  let draftLife: ReturnType<typeof createViewLifetime> | null = null;
  let composing = false;
  let committing = false;
  const follow = followOccurrence(button, () => ({ tag: editing?.tag ?? selected, editing: !!editing }));

  function reopenEmpty(current: Editing, at: number): boolean {
    if (!current.draft || !current.cell.isConnected) return false;
    const tag = reopenEmptyTag(current.cell, current.tag, current.draft.emptied(current.cell, at), at);
    if (!tag) return false;
    current.tag = tag;
    return true;
  }

  function refresh(): void {
    if (editing && (!editing.cell.isConnected || !editing.tag.isConnected)) {
      discardChanged();
      if (editing && (!editing.cell.isConnected || !editing.tag.isConnected)) finish();
    }
    follow.place();
  }

  function close(current: NonNullable<typeof editing>): void {
    editing = null;
    composing = false;
    draftLife?.dispose();
    draftLife = null;
    current.tag.removeAttribute("data-tag-editing");
    current.tag.setAttribute("contenteditable", "false");
    selected = null;
    follow.hide();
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
    const at = current.draft?.wordsNow(), cell = freshOccurrenceCell(current.cell);
    if (!at || !cell) return false;
    const found = occurrenceInHtml(cell, latest, current.tag, at);
    if (!found) return false;
    const { holder, tag } = found;
    noteCaret();
    const active = document.activeElement;
    const typing = active === document.body || active === button || editableHost(current.cell).contains(active) || editableHost(cell).contains(active);
    fillOccurrenceCell(cell, holder);
    const draft = ports.draft?.(cell, tag);
    if (!draft) return false;
    current.initial = cell.innerHTML;
    tag.replaceChildren(...current.tag.childNodes);
    Object.assign(current, { cell, tag, draft, at: at.from });
    tag.setAttribute("data-tag-editing", "");
    tag.setAttribute("contenteditable", "true");
    if (typing) {
      editableHost(cell).focus({ preventScroll: true });
      // why: the browser takes no letters before the invisible character that holds an emptied tag open
      if (current.caret && tag.textContent !== ZWSP) setCellSelection(tag, current.caret.from, current.caret.to);
      else caretInsideTag(tag);
    }
    return true;
  }

  function discardChanged(): boolean {
    const current = editing;
    if (!current?.draft) return false;
    const latest = current.draft.changedHtml();
    if (latest === undefined) return false;
    if (latest !== null && followChange(current, latest)) return false;
    const typing = isAudioBeat(current.cell) && draftHolds(document.activeElement);
    const index = [...current.cell.querySelectorAll(".tag-anchor")].indexOf(current.tag);
    close(current);
    if (current.cell.isConnected && current.cell.contains(current.tag)) {
      fillOccurrenceCell(current.cell, latest ?? "");
      if (typing) setCellSelection(current.cell, positionAfterTag(current.cell, index, current.tag) ?? current.at ?? 0);
    }
    current.draft.noticeChanged();
    return true;
  }

  function finish(cancel = false): boolean {
    if (!editing) return false;
    endComposing();
    if (!editing || discardChanged()) return true;
    const current = editing;
    const returnFocus = document.activeElement === button || (!!current.draft && editableHost(current.cell).contains(document.activeElement));
    if (!cancel && (current.cell.isConnected || !current.draft)) ports.settle(current.draft ? current.cell : undefined);
    if (editing !== current || discardChanged()) return true;
    close(current);
    if (current.draft && current.tag.isConnected) tidyTagDraft(current.tag);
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
        fillOccurrenceCell(current.cell, current.draft.storedHtml() ?? current.initial);
        // why: letters of a live edit are stored without a repaint, and a cell not painted since takes no typing
        current.draft.repaint();
      }
    }
    const active = document.activeElement;
    const cell = freshOccurrenceCell(current.cell);
    const mayFocus = current.draft ? active === document.body || active === button || !!cell && editableHost(cell).contains(active) : current.tag.isConnected;
    if (returnFocus && mayFocus && cell) {
      editableHost(cell).focus({ preventScroll: true });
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

  function whilePainting(paint: () => void): boolean {
    if (committing) return true;
    if (!editing?.draft || !isAudioBeat(editing.cell)) return false;
    const current = editing;
    if (!occurrenceCellOf(current.tag)) finish(true);
    if (!composing) discardChanged();
    if (editing !== current) return false;
    noteCaret();
    const typing = draftHolds(document.activeElement);
    paint();
    // why: a beat added or removed before this one can move it on the page, and the browser then drops the caret
    if (typing && editing === current && current.tag.isConnected && !cellSelection(current.tag)) {
      editableHost(current.cell).focus({ preventScroll: true });
      if (current.caret && current.tag.textContent !== ZWSP) setCellSelection(current.tag, current.caret.from, current.caret.to);
      else caretInsideTag(current.tag);
    }
    return true;
  }

  function activate(): void {
    if (editing) { finish(); return; }
    const tag = selected;
    const cell = tag && occurrenceCellOf(tag);
    if (!tag?.isConnected || !cell) return;
    const needsDraft = isRuledTagCategory(tag.dataset.tagCat) || isAudioBeat(cell) || ports.shared?.();
    const draft = needsDraft ? ports.draft?.(cell, tag) ?? null : null;
    if (needsDraft && ports.draft && !draft) return;
    ports.prepare?.();
    editing = { cell, tag, draft, initial: draft ? cell.innerHTML : "", removed: false, at: domToPos(cell, tag, 0), caret: null, was: tag.textContent ?? "" };
    if (draft) {
      listenWhileDrafting();
      draftLife?.release(draft.onChange(discardChanged));
    }
    tag.setAttribute("data-tag-editing", "");
    tag.setAttribute("contenteditable", "true");
    editableHost(cell).focus({ preventScroll: true });
    selectOccurrence(tag, true);
    noteCaret();
    refresh();
  }

  life.listen(document, "mousedown", event => {
    if (button.contains(event.target)) follow.press();
    if (event.target.closest("#tag-edit-action, .wr-flow-visual-tag")) { event.preventDefault(); return; }
    const tag = event.target.closest<HTMLElement>(".tag-anchor");
    const targetCell = tag && occurrenceCellOf(tag);
    pressed = tag;
    if (tag && targetCell) {
      if (editing?.tag.contains(tag)) { event.stopPropagation(); return; }
      // why: a press in the Writer's Audio text can start a selection across beats, so the Writer selects the tag on release
      if (isAudioBeat(targetCell) && !(editing && isAudioBeat(editing.cell))) {
        finish();
        if (!selected?.contains(tag)) selected = null;
        refresh();
        return;
      }
      const index = editing?.draft ? [...targetCell.querySelectorAll(".tag-anchor")].indexOf(tag) : -1;
      finish();
      const picked = tag.isConnected ? tag : freshOccurrenceCell(targetCell)?.querySelectorAll<HTMLElement>(".tag-anchor")[index];
      if (!picked) return;
      selected = picked;
      event.preventDefault();
      const cell = occurrenceCellOf(picked);
      if (cell) editableHost(cell).focus({ preventScroll: true });
      selectOccurrence(picked, false);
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
      if (editing.draft && editableHost(editing.cell).contains(selection?.anchorNode ?? null) &&
        (!editing.tag.contains(selection?.anchorNode ?? null) || !editing.tag.contains(selection?.focusNode ?? null))) finish();
      refresh();
      return;
    }
    const now = selectedOccurrence(pressed);
    if (now || !follow.held()) selected = now;
    refresh();
  });

  function draftHolds(node: EventTarget | null): boolean {
    return !!editing?.draft && editableHost(editing.cell).contains(node as Node | null);
  }

  function listenWhileDrafting(): void {
    const active = createViewLifetime(window);
    draftLife = active;
    active.listen(document, "focusout", event => {
      if (!draftHolds(event.target)) return;
      const next = (event as FocusEvent).relatedTarget;
      if (next instanceof Element && !draftHolds(next) &&
        !next.closest("#tag-edit-action, .mini-toolbar, .tag-field, #tag-open-hint, #tag-ghost")) finish();
    }, true);
    active.listen(window, "keydown", event => {
      // why: Done can be the next stop for the focus, and there the edit would stay open with its words not stored
      if (event.key === "Tab" && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && draftHolds(event.target)) finish();
    }, true);
    active.listen(window, "compositionstart", event => {
      if (draftHolds(event.target)) composing = true;
    }, true);
    active.listen(window, "compositionend", endComposing, true);
    active.listen(window, "beforeinput", event => {
      if (!editing || !draftHolds(event.target) || event.isComposing) return;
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
      if (!current?.draft || !draftHolds(event.target) || (event as InputEvent).isComposing) return;
      // why: an emptied mention stays open for a replacement name, even where the browser dropped its empty element
      if (!current.tag.isConnected) { if (current.at !== null) reopenEmpty(current, current.at); refresh(); }
      else if (!current.tag.textContent) holdEmptyTag(current.tag);
      else if (current.draft.live) {
        const prior = current.draft;
        const commit = prior.prepare(current.tag, current.cell.innerHTML);
        const beforeLength = domToPos(current.cell, current.cell, current.cell.childNodes.length);
        current.draft = null;
        // why: keep the cell marked as drafting while its live letter repaints, or a shifted B-roll line closes Edit tag
        committing = true;
        try { commit(); }
        finally { committing = false; }
        if (editing === current) {
          noteCaret();
          const synced = syncSettledLiveTag(current.cell, current.tag, prior.storedHtml(), beforeLength, current.caret);
          if (synced) { current.tag = synced.tag; current.at = synced.at; }
          current.draft = ports.draft?.(current.cell, current.tag) ?? null;
        }
      }
      noteCaret();
      if (isAudioBeat(current.cell)) refresh();
    }, true);
    listenForDraftClipboard(active, target => draftHolds(target) ? editing : null, ports.clipboard);
  }

  return {
    finish,
    finishDraft: () => { if (editing?.draft) finish(); },
    current: () => editing,
    refresh,
    drafting: (cell: Element) => !!editing && (!!editing.draft || committing) && (editing.cell === cell || editableHost(editing.cell) === cell),
    heldBeat: () => editing && (editing.draft || committing) && isAudioBeat(editing.cell) ? editing.cell : null,
    whilePainting,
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
      follow.dispose();
      button.remove();
    }
  };
}

export function occurrenceBoxes(editor: () => ReturnType<typeof createTagOccurrenceEditor> | null): OpenBoxGroup {
  const words = (text: string | null) => (text ?? "").replace(ZWSP_RE, "").replace(/\xa0/g, " ").trim();
  const draft = () => {
    const edit = editor()?.current();
    return edit?.draft ? edit : null;
  };
  const unwritten = () => {
    const edit = draft(), typed = words(edit?.tag.textContent ?? null);
    return edit && typed && !edit.draft?.live && typed !== words(edit.was) ? edit.tag.getAttribute("data-tag-name") : null;
  };
  return {
    open: () => unwritten() !== null,
    names: () => {
      const name = unwritten();
      return name === null ? [] : ["the " + name + " tag"];
    },
    pending: () => draft() !== null,
    commit: () => {
      if (words(draft()?.tag.textContent ?? null) && !editor()?.composing()) editor()?.finishDraft();
    }
  };
}
