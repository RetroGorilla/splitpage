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

export function settleBeforeCapture(): string | null {
  if (projectedSession()) {
    const backend = activeBackend();
    return backend?.flushForCapture ? backend.flushForCapture() : backend?.settle(false) ?? null;
  }
  const refused = writerControls()?.writerFlowControl()?.settle?.() === false;
  undoOwner().flush();
  return refused ? "writer-unsettled" : null;
}

export function settleBeforeHandoff(): void {
  if (projectedSession()) {
    const backend = activeBackend();
    const refused = backend?.flushForCapture ? backend.flushForCapture() : backend?.settle(false) ?? null;
    if (refused) throw new Error(refused);
    return;
  }
  if (writerControls()?.writerFlowControl()?.settle?.() === false) throw new Error("The Writer could not settle");
  undoOwner().flush();
}
