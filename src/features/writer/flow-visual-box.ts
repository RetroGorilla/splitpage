import { beatPos, caretAt, isCollapsed, withinOneBeat } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowRange, FlowRow } from "../../core/flow/flow.ts";
import { hasSetLength } from "../../core/document/timing.ts";
import { formatDuration } from "../../core/production/timing.ts";
import { mapThroughCell } from "../../core/text/selection.ts";
import { domKeys, placeSelection, posToDom, readSelection } from "../common/cell-dom.ts";
import { onFileConflictChoice } from "../common/dialog-focus.ts";
import { ensureCaretSpots } from "../common/dom.ts";
import { placeFlowVisualBox } from "./flow-visual-place.ts";

import type { CellRange } from "../../application/editing/cell-editing.ts";

export interface FlowVisualBoxPorts {
  readonly root: HTMLElement;
  readonly doc: () => FlowDoc;
  readonly selection: () => FlowRange | null;
  readonly prepare: (range: FlowRange) => FlowRange | null;
  readonly place: (range: FlowRange) => void;
  readonly current: () => boolean;
  readonly blocked: () => boolean;
  readonly plainVisual: (row: FlowRow) => string;
  readonly thumbnails: (row: FlowRow) => string;
  readonly save: (range: FlowRange, html: string, first: boolean) => FlowRange | null;
  readonly captureSelection?: (range: FlowRange) => ((html: string) => FlowRange | null) | null;
  readonly input: (event: InputEvent, cell: HTMLElement) => void;
  readonly beforeWrite?: (cell: Element) => ((selection?: CellRange | null) => void) | null;
  readonly drafting?: (cell: Element) => boolean;
  readonly leave: (cell: HTMLElement, reason: "close" | "history") => void;
  readonly keydown: (event: KeyboardEvent, cell: HTMLElement) => boolean;
  readonly notice: (text: string) => void;
  readonly undo: (dir: "undo" | "redo") => void;
  readonly breakTyping: () => void;
  readonly copy?: (event: ClipboardEvent, cell: HTMLElement, cut: boolean) => boolean;
  readonly paste: (cell: HTMLElement, data: Pick<DataTransfer, "getData">, first?: boolean) => boolean | (() => void);
}

export function createFlowVisualBox(ports: FlowVisualBoxPorts) {
  const root = ports.root;
  const doc = root.ownerDocument;
  const parent = root.parentElement;
  const note = doc.createElement("button");
  note.type = "button";
  note.className = "wr-visual-note";
  note.hidden = true;
  note.title = "Edit visual";
  const noteText = doc.createTextNode("");
  note.append(noteText);
  const box = doc.createElement("div");
  box.className = "wr-flow-visual-box";
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Visual");
  box.innerHTML = '<div class="wr-flow-visual-heading"><strong>Visual</strong><div class="mini-toolbar"><button type="button" class="tb-tag wr-flow-visual-tag">Tag</button></div><button type="button" class="modal-close wr-flow-visual-close" aria-label="Close visual"><svg aria-hidden="true" focusable="false"><use href="#i-close"/></svg></button></div>' +
    '<div class="wr-flow-visual-text cell-editable" contenteditable="true" role="textbox" aria-label="Visual text" aria-multiline="true" spellcheck="true" data-field="visualText" data-undo-owner="document"></div>' +
    '<div class="wr-flow-visual-pictures"></div><div class="wr-flow-visual-hint">Add pictures in the split view.</div>';
  const cell = box.querySelector<HTMLElement>(".wr-flow-visual-text") as HTMLElement;
  const pictures = box.querySelector<HTMLElement>(".wr-flow-visual-pictures") as HTMLElement;
  const closeButton = box.querySelector<HTMLButtonElement>(".wr-flow-visual-close") as HTMLButtonElement;
  const toolbar = doc.querySelector(".writer-bar");
  const button = doc.createElement("button");
  button.type = "button";
  button.id = "wr-visual";
  button.textContent = "Visual";
  button.title = "Edit this beat's visual";
  toolbar?.append(button);
  parent?.append(note);
  // why: The Writer scroll area's entry glide changes the containing block of fixed descendants.
  (root.closest("#writer") ?? parent)?.append(box);
  let target: FlowRange | null = null;
  let first = false;
  let saveSelection: ((html: string) => FlowRange | null) | null = null;
  let composing = false;
  let dirty = false;
  let noteRow: string | null = null;
  let shownHtml = "";
  let saving = false;

  function rowOf(id: string): FlowRow | undefined { return ports.doc().rows.find(row => row.id === id); }

  function save(): boolean {
    if (!target || !dirty || !ports.current() || composing || ports.blocked()) return false;
    dirty = false;
    if (ports.drafting?.(cell)) return false;
    let next: FlowRange | null;
    saving = true;
    try { next = first && saveSelection ? saveSelection(cell.innerHTML) : ports.save(target, cell.innerHTML, first); }
    finally { saving = false; }
    if (!next || next.head.kind !== "beat") {
      if (saveSelection) close(false);
      return false;
    }
    target = next;
    first = false;
    saveSelection = null;
    cell.removeAttribute("data-visual-selection");
    cell.dataset.id = next.head.rowId;
    shownHtml = rowOf(next.head.rowId)?.visualText ?? "";
    return true;
  }

  function rejected(): boolean {
    if (!ports.blocked()) return false;
    dirty = false;
    cell.innerHTML = first ? "" : shownHtml;
    ensureCaretSpots(cell);
    const at = posToDom(cell, Number.MAX_SAFE_INTEGER);
    window.getSelection()?.setBaseAndExtent(at.node, at.offset, at.node, at.offset);
    return true;
  }

  function close(restore = true, reason: "close" | "history" = "close"): void {
    if (box.hidden) return;
    composing = false;
    save();
    if (!first && ports.current() && !ports.blocked()) ports.leave(cell, reason);
    const range = target;
    target = null;
    saveSelection = null;
    cell.removeAttribute("data-visual-selection");
    box.hidden = true;
    if (doc.activeElement === cell) cell.blur();
    if (restore && range && ports.current()) ports.place(range);
  }

  function position(): void {
    if (!target || target.head.kind !== "beat") return;
    const beat = root.querySelector<HTMLElement>('.wr-beat[data-id="' + CSS.escape(target.head.rowId) + '"]');
    const rect = beat?.getClientRects()[0];
    if (rect) placeFlowVisualBox(window, box, rect);
  }

  function open(range: FlowRange | null, highlight?: { from: number; to: number }): void {
    close(false);
    if (!box.hidden) return;
    if (!ports.current() || !range) return;
    if (range.anchor.kind === "heading" && range.head.kind === "heading" && range.anchor.sceneId === range.head.sceneId) {
      ports.notice("Put the caret in a beat to edit its visual.");
      return;
    }
    if (!withinOneBeat(range)) { ports.notice("Visuals must stay within one beat."); return; }
    if (range.head.kind !== "beat") { ports.notice("Put the caret in a beat to edit its visual."); return; }
    range = ports.prepare(range);
    if (!range || range.head.kind !== "beat") { ports.notice("Put the caret in a beat to edit its visual."); return; }
    const row = rowOf(range.head.rowId);
    if (!row) return;
    target = range;
    first = !isCollapsed(range);
    saveSelection = first ? ports.captureSelection?.(range) ?? null : null;
    if (first && ports.captureSelection && !saveSelection) { target = null; return; }
    cell.toggleAttribute("data-visual-selection", !!saveSelection);
    dirty = false;
    cell.contentEditable = root.contentEditable === "false" ? "false" : "true";
    if (cell.contentEditable === "false") cell.tabIndex = 0;
    else cell.removeAttribute("tabindex");
    cell.dataset.id = row.id;
    cell.innerHTML = first ? "" : row.visualText ?? "";
    ensureCaretSpots(cell);
    shownHtml = row.visualText ?? "";
    pictures.innerHTML = first ? "" : ports.thumbnails(row);
    box.hidden = false;
    position();
    cell.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (highlight) {
      const points: { node: Node; offset: number }[] = [];
      function walk(parent: Node): void {
        Array.from(parent.childNodes).forEach((node, index) => {
          if (node.nodeType === 3) {
            const text = node as Text;
            for (let offset = 0; offset < text.length; offset++) {
              if (text.data[offset] !== "\u200b") points.push({ node: text, offset });
            }
          } else if (node instanceof HTMLElement && node.tagName === "BR") points.push({ node: parent, offset: index });
          else if (node instanceof HTMLElement && !node.matches("img, .video-embed-card")) walk(node);
        });
      }
      walk(cell);
      const point = (offset: number) => points[Math.max(0, offset)] ?? { node: cell, offset: cell.childNodes.length };
      const a = point(highlight.from), h = point(highlight.to);
      selection?.setBaseAndExtent(a.node, a.offset, h.node, h.offset);
    } else {
      const at = posToDom(cell, Number.MAX_SAFE_INTEGER);
      selection?.setBaseAndExtent(at.node, at.offset, at.node, at.offset);
    }
  }

  function refresh(restore = false): void {
    if (!ports.current()) { close(false); note.hidden = true; return; }
    if (target?.head.kind === "beat" && !rowOf(target.head.rowId)) close(false);
    if (target?.head.kind === "beat" && !first && !composing && !dirty && !saving) {
      const row = rowOf(target.head.rowId);
      if (row && ((row.visualText ?? "") !== shownHtml || (restore && !ports.drafting?.(cell)))) {
        shownHtml = row.visualText ?? "";
        const kept = cell.contains(doc.activeElement) ? readSelection(cell, window.getSelection()) : null;
        const keys = kept ? domKeys(cell) : [];
        const restore = ports.beforeWrite?.(cell);
        // why: an open tag edit has already put the new text around its unsaved letters, and a repaint would drop them
        if (!ports.drafting?.(cell)) {
          cell.innerHTML = shownHtml;
          ensureCaretSpots(cell);
          let placed: CellRange | null = null;
          if (kept) {
            if (!cell.contains(doc.activeElement)) cell.focus({ preventScroll: true });
            const { anchor, head, affinity } = mapThroughCell(kept, keys, domKeys(cell));
            placeSelection(cell, window.getSelection(), { anchor, head, affinity });
            placed = { from: Math.min(anchor, head), to: Math.max(anchor, head) };
          }
          restore?.(placed);
        }
        pictures.innerHTML = ports.thumbnails(row);
      }
    }
    const range = ports.selection();
    const head = range?.head;
    const row = head?.kind === "beat" ? rowOf(head.rowId) : undefined;
    const label = row ? ports.plainVisual(row) : "";
    noteRow = row?.id ?? null;
    note.hidden = !label || !range || !isCollapsed(range);
    if (row && !note.hidden) {
      const caption = label + (hasSetLength(row) ? " · " + formatDuration(row.lengthSeconds) : "");
      if (noteText.data !== caption) noteText.data = caption;
      const beat = root.querySelector<HTMLElement>('.wr-beat[data-id="' + CSS.escape(row.id) + '"]');
      const rect = beat?.getClientRects()[0];
      const holder = parent?.getBoundingClientRect();
      if (rect && holder && parent) {
        note.style.top = rect.top - holder.top + parent.scrollTop + "px";
        const left = root.offsetLeft + root.offsetWidth + 16;
        note.style.left = left + "px";
        note.style.maxWidth = Math.max(0, parent.clientWidth - left - 16) + "px";
      }
    }
    position();
  }

  const refreshOnEvent = (): void => { refresh(); };

  function onInput(event: Event): void {
    if (rejected()) return;
    dirty = true;
    if (composing || (event as InputEvent).isComposing) return;
    const correction = (event as InputEvent).inputType === "insertReplacementText";
    if (correction) ports.breakTyping();
    save();
    if (correction) ports.breakTyping();
    if (!target) return;
    saving = true;
    try { ports.input(event as InputEvent, cell); }
    finally {
      if (target?.head.kind === "beat") shownHtml = rowOf(target.head.rowId)?.visualText ?? "";
      saving = false;
    }
    refresh();
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.isComposing || composing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && ["z", "y"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      event.stopPropagation();
      const redo = event.key.toLowerCase() === "y" || event.shiftKey;
      close(true, "history");
      ports.undo(redo ? "redo" : "undo");
      return;
    }
    if (!ports.blocked() && ports.keydown(event, cell)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Enter") {
      event.preventDefault();
      if (rejected()) return;
      ports.paste(cell, { getData: type => type === "text/plain" ? "\n" : "" });
      dirty = true;
      save();
    }
  }

  function onBeforeInput(event: Event): void {
    const input = event as InputEvent;
    if (input.inputType === "historyUndo" || input.inputType === "historyRedo") {
      event.preventDefault();
      event.stopPropagation();
      close(true, "history");
      ports.undo(input.inputType === "historyUndo" ? "undo" : "redo");
    }
    if (input.inputType === "insertParagraph" || input.inputType === "insertLineBreak") {
      event.preventDefault();
      if (rejected()) return;
      ports.paste(cell, { getData: type => type === "text/plain" ? "\n" : "" });
      dirty = true;
      save();
    }
  }

  function onCompositionStart(): void { composing = true; }
  function onCompositionEnd(): void { composing = false; save(); refresh(); }
  function onCopy(event: ClipboardEvent): void {
    if (!ports.copy || event.defaultPrevented || !target || first || !cell.querySelector(".cmt-anchor")) return;
    const cut = event.type === "cut";
    if (cut && (composing || !ports.current() || ports.blocked() || ports.drafting?.(cell))) { event.preventDefault(); return; }
    let copied: boolean;
    try { copied = ports.copy(event, cell, cut); }
    catch (error) {
      if (event.defaultPrevented) throw error;
      event.preventDefault();
      ports.notice("Could not copy the selected text.");
      return;
    }
    if (copied && cut && target?.head.kind === "beat") {
      shownHtml = rowOf(target.head.rowId)?.visualText ?? "";
      refresh();
    }
  }
  function onPaste(event: ClipboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (rejected()) return;
    if (!event.clipboardData) return;
    const pasted = ports.paste(cell, event.clipboardData, first);
    if (!pasted) return;
    dirty = true;
    if (save() && typeof pasted === "function") pasted();
  }
  function onDrop(event: Event): void { event.preventDefault(); event.stopPropagation(); }
  function keepSelection(event: Event): void { event.preventDefault(); }
  function onButton(): void { open(ports.selection()); }
  function onNote(): void {
    if (!noteRow) return;
    const range = ports.selection();
    open(range?.head.kind === "beat" && range.head.rowId === noteRow ? range : caretAt(beatPos(noteRow, 0)));
  }
  function onClose(): void { close(); }
  function outside(event: Event): void {
    const element = event.target as Node;
    if ((element as Element).closest?.("#file-conflict-modal, #tag-edit-action, .tag-field, #tag-open-hint, #tag-ghost, .who-option, #find-replace, #find-replace-all, .writer-bar .wr-fmt, .writer-bar .link-popover")) return;
    if (!box.hidden && !box.contains(element) && !button.contains(element) && !note.contains(element)) close(false);
  }
  const listeners: [EventTarget, string, EventListener][] = [
    [cell, "input", onInput], [cell, "keydown", onKeydown as EventListener], [cell, "beforeinput", onBeforeInput],
    [cell, "compositionstart", onCompositionStart], [cell, "compositionend", onCompositionEnd],
    [cell, "copy", onCopy as EventListener], [cell, "cut", onCopy as EventListener],
    [cell, "paste", onPaste as EventListener], [cell, "drop", onDrop],
    [button, "mousedown", keepSelection], [button, "click", onButton], [note, "mousedown", keepSelection], [note, "click", onNote],
    [closeButton, "click", onClose], [doc, "mousedown", outside], [window.visualViewport ?? window, "resize", refreshOnEvent]
  ];
  if (parent) listeners.push([parent, "scroll", refreshOnEvent]);
  listeners.forEach(([element, event, handler]) => element.addEventListener(event, handler));
  const stopConflictChoice = onFileConflictChoice(box, () => { close(false); });
  return {
    element: box,
    open,
    refresh,
    close,
    dispose(discard = false): void {
      stopConflictChoice();
      if (!discard) close(false);
      listeners.forEach(([element, event, handler]) => element.removeEventListener(event, handler));
      button.remove(); note.remove(); box.remove();
    }
  };
}
