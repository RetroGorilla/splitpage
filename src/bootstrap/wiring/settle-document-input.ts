import { projectedSession } from "./session-owner.ts";
import { activeBackend } from "./shared-session.ts";
import { undoOwner } from "./undo.ts";
import { writerControls } from "./writer.ts";

export function settleDocumentInput(explicitLeave = false): string | null {
  if (projectedSession()) return activeBackend()?.settle(explicitLeave) ?? null;
  if (writerControls()?.writerFlowControl()?.settle?.() === false) return "writer-unsettled";
  undoOwner().flush();
  return null;
}

export function settleBeforeCapture(): void {
  const reason = settleDocumentInput();
  if (reason) throw new Error(reason);
}
