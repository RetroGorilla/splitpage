import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { breakUndoGroup, sharedUndoRoute } from "../bootstrap/wiring/undo.ts";

export const soloUndo = {
  flush: settleBeforeCapture,
  breakCoalescing: breakUndoGroup,
  sizes: () => ({ undo: sharedUndoRoute().depth(), redo: sharedUndoRoute().redoDepth() }),
  undo: () => sharedUndoRoute().actions.undo(),
  redo: () => sharedUndoRoute().actions.redo()
};
