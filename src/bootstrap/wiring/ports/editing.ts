import type { EditorSelection } from "../../../application/editing/selection.ts";
import type { ProductionSelection } from "../../../application/editing/production-selection.ts";
import { productionSelection as productionSelectionOwner } from "../production-editing-owners.ts";
import type { UndoControl } from "../../../application/editing/undo-control.ts";
import type { DocumentEdits } from "../../../application/session/document-edits.ts";
import { createWholeFieldTextCommit } from "../../../application/editing/whole-field-text.ts";
import { breakUndoGroup, sharedUndoRoute, undoOwner } from "../undo.ts";
import type { WriterUndoMarks } from "../undo.ts";
import type { CellEditing } from "../../../application/editing/cell-editing.ts";
import { cellEditing, editorSelection, focusMemory } from "../editor-owners.ts";
import { editAllowed, runCommand, runDocumentEdit, sessionStamps, sessionTextPorts } from "../session-owner.ts";
import { paintGuard, undoGuard } from "../editor-owners.ts";
import { appendDraftMedia, draftModel, editDraft } from "../../../features/editing/draft-edit.ts";
import { isDraftBox, isScriptCell } from "../../../features/editing/cell-page.ts";

export const renderEditing = { cells: cellEditing, selection: editorSelection, paint: paintGuard, undo: undoGuard };
export const renderDraft = { appendMedia: appendDraftMedia, model: draftModel, edit: editDraft, isDraft: isDraftBox, isScript: isScriptCell };
export const renderUndo = { track: (): void => { if (!sharedUndoRoute()) undoOwner().track(); } };

export const edits: DocumentEdits = {
  run: runCommand,
  edit: runDocumentEdit,
  allowed: editAllowed,
  stamps: sessionStamps,
  text: sessionTextPorts
};

export const wholeFieldText = createWholeFieldTextCommit(edits);

export const undoControl: UndoControl = {
  breakCoalescing: breakUndoGroup,
  flush: () => { if (!sharedUndoRoute()) undoOwner().flush(); },
  undo: () => undoOwner().undo(),
  redo: () => undoOwner().redo(),
  last: () => undoOwner().last()
};

// why: while shared, the standalone owner refuses its held document, so a notice offers the shared owner's latest
// step and its Undo presses that step as Ctrl+Z does
export const notifiedUndo: Pick<UndoControl, "breakCoalescing" | "flush" | "last" | "undo"> = {
  breakCoalescing: breakUndoGroup,
  flush: () => { if (!sharedUndoRoute()) undoOwner().flush(); },
  last: () => {
    const shared = sharedUndoRoute();
    return shared ? shared.latest?.() ?? null : undoOwner().last();
  },
  undo: () => {
    const shared = sharedUndoRoute();
    if (!shared) return undoOwner().undo();
    shared.replay?.("undo");
    return undefined;
  }
};

export const cells: Pick<CellEditing<Element>, "edit" | "open"> = {
  edit: (cell, change) => cellEditing().edit(cell, change),
  open: (cell, separate) => cellEditing().open(cell, separate)
};

export const selection: Pick<EditorSelection<Element, Range, Element>, "holdLink" | "heldLink" | "dropLink" | "remember" | "forget" | "paintedEpoch" | "resolve"> = {
  remember: (taken) => editorSelection().remember(taken),
  resolve: () => editorSelection().resolve(),
  forget: () => { editorSelection().forget(); },
  paintedEpoch: (root) => editorSelection().paintedEpoch(root),
  holdLink: (range, cell) => { editorSelection().holdLink(range, cell); },
  heldLink: () => editorSelection().heldLink(),
  dropLink: () => { editorSelection().dropLink(); }
};

export const productionSelection: ProductionSelection = {
  selectedKeys: () => productionSelectionOwner().selectedKeys(),
  selected: (key) => productionSelectionOwner().selected(key),
  anchorKey: () => productionSelectionOwner().anchorKey(),
  toggle: (key) => { productionSelectionOwner().toggle(key); },
  select: (key, order, shift) => productionSelectionOwner().select(key, order, shift),
  prune: (entries) => { productionSelectionOwner().prune(entries); },
  clear: () => { productionSelectionOwner().clear(); },
  armed: () => productionSelectionOwner().armed(),
  arm: (expired) => { productionSelectionOwner().arm(expired); },
  disarm: () => { productionSelectionOwner().disarm(); }
};

export const focus = { lastRow: () => focusMemory().lastRow() };

export const tagEditing = { cells: cellEditing, focus: focusMemory };

export const writerEditing = { cells: cellEditing, selection: editorSelection, focus: focusMemory, paint: paintGuard };
const NEUTRAL_MARKS: Omit<WriterUndoMarks, "ready"> = { last: () => null, nextRedo: () => null, lifetime: () => 0, mark: () => 0, serial: () => 0 };

// why: opening the Writer is an undo step only in a script of one's own, so a shared script's marks stay neutral
function writerMarks(): Omit<WriterUndoMarks, "ready"> {
  const route = sharedUndoRoute();
  return route ? route.writerMarks ?? NEUTRAL_MARKS : undoOwner();
}

export const writerUndo = {
  breakCoalescing: breakUndoGroup, last: () => writerMarks().last(), nextRedo: () => writerMarks().nextRedo(),
  lifetime: () => writerMarks().lifetime(), mark: () => writerMarks().mark(), serial: () => writerMarks().serial()
};
