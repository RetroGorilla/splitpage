import type { CommonDocumentSession } from "../../application/session/document-session.ts";
import type { TextInsertion } from "../../application/session/ports.ts";
import { domToPos } from "./cell-dom.ts";

export type InsertionSession = () => Pick<CommonDocumentSession, "epoch" | "generation"> | null;
export type PendingInsertion = (input: InputEvent, cell: Element, offset?: number) => TextInsertion | undefined;

function caret(cell: Element): number | null {
  const sel = cell.ownerDocument.getSelection();
  return sel?.isCollapsed && sel.focusNode && cell.contains(sel.focusNode) ? domToPos(cell, sel.focusNode, sel.focusOffset) : null;
}

export function beginInsertion(event: InputEvent, cell: Element, field: string, session?: InsertionSession, offset?: number): PendingInsertion | undefined {
  if (!session || event.defaultPrevented || event.inputType !== "insertText" || event.isComposing || !event.data) return;
  const owner = session();
  if (!owner) return;
  const targets = event.getTargetRanges?.();
  const target = targets?.[0], sel = cell.ownerDocument.getSelection();
  if (!target || targets.length !== 1 || !target.collapsed || !sel?.isCollapsed ||
      target.startContainer !== sel.focusNode || target.startOffset !== sel.focusOffset || !cell.contains(sel.focusNode)) return;
  const rowId = cell.getAttribute("data-id"), before = offset ?? caret(cell);
  if (!rowId || before === null) return;
  const data = event.data;
  const epoch = owner.epoch(), generation = owner.generation();
  let match: PendingInsertion | undefined = (input, current, position) => {
    const now = session();
    if (!now || now.epoch() !== epoch || now.generation() !== generation ||
        event.defaultPrevented || current !== cell || input.target !== event.target ||
        input.inputType !== "insertText" || input.isComposing || input.data !== data || !cell.isConnected ||
        cell.getAttribute("data-id") !== rowId || !cell.ownerDocument.getSelection()?.isCollapsed) return;
    const after = position ?? caret(cell);
    if (after !== before + data.length) return;
    return { rowId, field, before, after, data };
  };
  // why: beforeinput and input share a task, but browser microtasks may run between them.
  setTimeout(() => { match = undefined; }, 0);
  return (input, current, position) => {
    const take = match;
    match = undefined;
    return take?.(input, current, position);
  };
}
