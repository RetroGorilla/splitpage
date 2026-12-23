import { domKeys, domToPos, readSelection } from "../common/cell-dom.ts";
import { protectedTagAt } from "../common/dom.ts";
import type { UndoControl } from "../../application/editing/undo-control.ts";
import { beginInsertion } from "../common/insertion.ts";
import type { InsertionSession, PendingInsertion } from "../common/insertion.ts";
import type { TextInsertion } from "../../application/session/ports.ts";

type Files = FileList | readonly File[] | null | undefined;

export interface RowsEditorPorts {
  readonly click: (e: MouseEvent) => void;
  readonly mousedown: (e: MouseEvent) => void;
  readonly insertionSession?: InsertionSession;
  readonly undo: Pick<UndoControl, "breakCoalescing" | "flush">;
  readonly input: (e: Event, insertion?: TextInsertion) => void;
  readonly keydown: (e: KeyboardEvent) => void;
  readonly rowDragging: () => boolean;
  readonly rowDragOver: (e: DragEvent) => boolean;
  readonly rowDrop: (e: DragEvent) => boolean;
  readonly scriptCell: (cell: Element) => boolean;
  readonly hasMedia: (files: Files) => boolean;
  readonly insert: (cell: Element, html: string, text: string, files: Files) => void;
  readonly notMedia: (files: Files) => void;
}

interface RowsEditorMount {
  readonly window: Window;
  readonly rows: Element;
  readonly addBar: Element | null;
  readonly ports: RowsEditorPorts;
}

export interface RowsEditor {
  readonly dispose: () => void;
}

type Realm = Window & typeof globalThis;

// why: words dropped inside a tag, a name or a B-roll label would cut it in two
function leaveHeldWords(cell: Element, point: Range): void {
  const node = point.startContainer;
  const el = node.nodeType === 1 ? node as Element : node.parentElement;
  const held = protectedTagAt(el) ?? el?.closest(".who-anchor, .broll-key");
  if (!held || !cell.contains(held)) return;
  const before = cell.ownerDocument.createRange();
  before.setStart(held, 0);
  before.setEnd(node, point.startOffset);
  if (before.toString().length * 2 < (held.textContent ?? "").length) point.setStartBefore(held);
  else point.setStartAfter(held);
  point.collapse(true);
}

export function placeDropCaret(cell: Element, event: DragEvent): boolean {
  try {
    const doc = cell.ownerDocument;
    const point = doc.caretRangeFromPoint?.(event.clientX, event.clientY);
    const selection = doc.getSelection();
    if (!point || !cell.contains(point.startContainer) || !selection) return false;
    leaveHeldWords(cell, point);
    selection.removeAllRanges();
    selection.addRange(point);
    return true;
  } catch { return false; }
}

export function mountRowsEditor(mount: RowsEditorMount): RowsEditor {
  const ports = mount.ports;
  const realm = mount.window as Realm;
  const rows = mount.rows;
  const addBar = mount.addBar;
  let open = true;

  function targetOf(e: Event): Element | null {
    return e.target instanceof realm.Element ? e.target : null;
  }

  function isFileDrag(e: DragEvent): boolean {
    const types = e.dataTransfer && e.dataTransfer.types;
    if (!types) return false;
    for (let i = 0; i < types.length; i++) if (types[i] === "Files") return true;
    return false;
  }

  function imageDropTarget(e: DragEvent): Element | null {
    if (ports.rowDragging() || !isFileDrag(e)) return null;
    const target = targetOf(e);
    const cell = target ? target.closest(".visual-cell") : null;
    return cell ? cell.querySelector(".visual-media") : null;
  }

  function copyEffect(e: DragEvent): void {
    try {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    } catch {
      return;
    }
  }

  function onClick(e: Event): void {
    if (!open) return;
    const click = e as MouseEvent;
    const trigger = click.detail > 0 ? targetOf(click)?.closest<HTMLButtonElement>("button.row-more") : null;
    ports.click(click);
    if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
  }

  function onMouseDown(e: Event): void {
    if (!open) return;
    if (previous) previous.at = -1;
    const press = e as MouseEvent;
    ports.mousedown(press);
    if (press.defaultPrevented || press.button !== 0) return;
    const trigger = targetOf(press)?.closest<HTMLButtonElement>("button.row-more");
    if (!trigger || trigger.disabled) return;
    // why: Leaving the cell can shift the menu trigger before the pointer is released.
    press.preventDefault();
  }

  let pending: PendingInsertion | undefined;
  let deletion: { event: InputEvent; epoch: number; generation: number; start: number; selected: boolean; text: string } | undefined;
  let previous: { epoch: number; generation: number; type: string; at: number } | undefined;

  function onBeforeInput(e: Event): void {
    const cell = targetOf(e)?.closest(".cell-editable");
    pending = undefined;
    deletion = undefined;
    if (!cell || !ports.scriptCell(cell)) return;
    const input = e as InputEvent;
    pending = beginInsertion(input, cell, cell.getAttribute("data-field") ?? "", ports.insertionSession);
    if (input.defaultPrevented || input.isComposing ||
        input.inputType !== "deleteContentBackward" && input.inputType !== "deleteContentForward") return;
    const owner = ports.insertionSession?.();
    const range = owner && readSelection(cell, realm.getSelection());
    if (!owner || !range) return;
    const selected = range.anchor !== range.head;
    const text = selected ? "" : deletedText(input, cell, range.head);
    const capture = { event: input, epoch: owner.epoch(), generation: owner.generation(), start: range.head, selected, text };
    deletion = capture;
    setTimeout(() => { if (deletion === capture) deletion = undefined; }, 0);
  }

  function deletedText(input: InputEvent, cell: Element, caret: number): string {
    const targets = input.getTargetRanges?.(), target = targets?.[0];
    if (!target || targets?.length !== 1 || !cell.contains(target.startContainer) || !cell.contains(target.endContainer)) return "";
    const at = input.inputType === "deleteContentForward"
      ? domToPos(cell, target.startContainer, target.startOffset) : domToPos(cell, target.endContainer, target.endOffset);
    if (at !== caret) return "";
    const removed = cell.ownerDocument.createRange();
    removed.setStart(target.startContainer, target.startOffset);
    removed.setEnd(target.endContainer, target.endOffset);
    const text = removed.toString();
    if (text) return text;
    const start = domToPos(cell, target.startContainer, target.startOffset);
    const end = domToPos(cell, target.endContainer, target.endOffset);
    return start !== null && end === start + 1 && domKeys(cell)[start] === "\n" ? "\n" : "";
  }

  function onInput(e: Event): void {
    const take = pending, before = deletion, last = previous;
    pending = undefined;
    deletion = undefined;
    previous = undefined;
    if (!open || e.defaultPrevented) return;
    const input = e as InputEvent;
    const correction = input.inputType === "insertReplacementText" && !input.isComposing;
    const cell = (take || before || last || correction) && targetOf(e)?.closest(".cell-editable");
    if (correction && cell && ports.scriptCell(cell) && ports.insertionSession?.()) {
      ports.undo.breakCoalescing();
      ports.input(e);
      ports.undo.breakCoalescing();
      return;
    }
    const owner = cell && (before || last) && !input.isComposing && ports.insertionSession?.();
    if (owner && cell) {
      const type = input.inputType;
      const follows = last && last.epoch === owner.epoch() && last.generation === owner.generation();
      if (before && !before.event.defaultPrevented && before.event.target === input.target && before.event.inputType === type &&
          before.epoch === owner.epoch() && before.generation === owner.generation()) {
        const continues = !before.selected && follows && last.type === type && before.start === last.at;
        // why: Backspacing a letter just typed can cancel that insertion without leaving an Undo step.
        if (continues) ports.undo.flush();
        else if (before.selected || follows || type === "deleteContentForward") ports.undo.breakCoalescing();
        const end = !before.selected && readSelection(cell, realm.getSelection());
        const at = end && end.anchor === end.head ? end.head : null;
        const rowId = cell.getAttribute("data-id"), field = cell.getAttribute("data-field");
        const expected = type === "deleteContentForward" ? before.start : before.start - before.text.length;
        ports.input(e, rowId && field && before.text && at === expected
          ? { rowId, field, inverse: true, data: before.text, before: before.start, after: at } : undefined);
        if (before.selected) ports.undo.breakCoalescing();
        else if (at !== null) previous = { type, at, epoch: owner.epoch(), generation: owner.generation() };
        return;
      }
      if (follows && type === "insertText" && ports.scriptCell(cell)) ports.undo.breakCoalescing();
    }
    ports.input(e, cell && take ? take(input, cell) : undefined);
  }

  function onKeyDown(e: Event): void {
    if (!open || e.defaultPrevented) return;
    const key = e as KeyboardEvent;
    if (previous && /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(key.key)) previous.at = -1;
    ports.keydown(key);
  }

  function onDragOver(ev: Event): void {
    if (!open) return;
    const e = ev as DragEvent;
    const drop = imageDropTarget(e);
    if (drop) {
      e.preventDefault();
      copyEffect(e);
      rows.querySelectorAll(".visual-cell.drag-over").forEach(function (c) {
        c.classList.remove("drag-over");
      });
      const cell = drop.closest(".visual-cell");
      if (cell) cell.classList.add("drag-over");
      return;
    }
    if (ports.rowDragOver(e)) return;
    const target = targetOf(e);
    if (target && target.closest(".cell-editable")) {
      e.preventDefault();
      copyEffect(e);
    }
  }

  function onDragLeave(ev: Event): void {
    if (!open) return;
    const e = ev as DragEvent;
    const target = targetOf(e);
    const cell = target ? target.closest(".visual-cell") : null;
    const related = e.relatedTarget instanceof realm.Node ? e.relatedTarget : null;
    if (cell && !cell.contains(related)) cell.classList.remove("drag-over");
  }

  function onDrop(ev: Event): void {
    if (!open || ev.defaultPrevented) return;
    const e = ev as DragEvent;
    const drop = imageDropTarget(e);
    const files = e.dataTransfer ? e.dataTransfer.files : null;
    const mediaDrop = !!drop && ports.hasMedia(files);
    const visual = drop ? drop.closest(".visual-cell") : null;
    if (visual) visual.classList.remove("drag-over");
    const target = targetOf(e);
    const cell = target ? target.closest(".cell-editable") : null;
    if (drop && !mediaDrop) {
      e.preventDefault();
      if (files && files.length) ports.notMedia(files);
      return;
    }
    if (mediaDrop && !cell) {
      e.preventDefault();
      const visualCell = visual ? visual.querySelector(".cell-editable") : null;
      if (visualCell) ports.insert(visualCell, "", "", files);
      return;
    }
    if (ports.rowDrop(e)) return;
    if (!cell) return;
    e.preventDefault();
    const data = e.dataTransfer;
    const html = data ? data.getData("text/html") : "";
    const text = data ? data.getData("text/plain") : "";
    if (!html && !text && !ports.hasMedia(files)) return;
    const script = ports.scriptCell(cell);
    if (cell instanceof realm.HTMLElement) cell.focus();
    placeDropCaret(cell, e);
    if (script) ports.insert(cell, html, text, files);
  }

  rows.addEventListener("click", onClick);
  rows.addEventListener("mousedown", onMouseDown);
  rows.addEventListener("beforeinput", onBeforeInput);
  rows.addEventListener("input", onInput);
  rows.addEventListener("keydown", onKeyDown);
  rows.addEventListener("dragover", onDragOver);
  rows.addEventListener("dragleave", onDragLeave);
  rows.addEventListener("drop", onDrop);
  if (addBar) addBar.addEventListener("click", onClick);

  return {
    dispose(): void {
      if (!open) return;
      open = false;
      pending = deletion = previous = undefined;
      rows.removeEventListener("click", onClick);
      rows.removeEventListener("mousedown", onMouseDown);
      rows.removeEventListener("beforeinput", onBeforeInput);
      rows.removeEventListener("input", onInput);
      rows.removeEventListener("keydown", onKeyDown);
      rows.removeEventListener("dragover", onDragOver);
      rows.removeEventListener("dragleave", onDragLeave);
      rows.removeEventListener("drop", onDrop);
      if (addBar) addBar.removeEventListener("click", onClick);
    }
  };
}
