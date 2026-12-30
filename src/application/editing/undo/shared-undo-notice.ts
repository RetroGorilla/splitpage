import type { SharedUndoOutcome } from "./shared-undo.ts";
import type { UndoDirection } from "./undo.ts";

const SKIPPED: Readonly<Record<UndoDirection, string>> = Object.freeze({
  undo: "This step cannot be undone in a shared session yet.",
  redo: "This step cannot be redone in a shared session yet."
});
const USED_UP: Readonly<Record<UndoDirection, string>> = Object.freeze({
  undo: "That step could not be undone because someone else changed it.",
  redo: "That step could not be redone because someone else changed it."
});
const USED_UP_ALONE: Readonly<Record<UndoDirection, string>> = Object.freeze({
  undo: "That step could not be undone.",
  redo: "That step could not be redone."
});

// why: rules 71 and 90 on #1414: a skipped step and a step someone else used up each say so once; every other outcome
// is silent, as before.
export function sharedUndoNotice(outcome: SharedUndoOutcome, direction: UndoDirection, alone = false): string | null {
  if (outcome.ok) {
    return outcome.effective && !("passedUsedUp" in outcome && outcome.passedUsedUp) ? null : (alone ? USED_UP_ALONE : USED_UP)[direction];
  }
  if (!("skipped" in outcome && outcome.skipped)) return null;
  return outcome.reason === "peer-modified"
    ? (direction === "undo" ? "Undo" : "Redo") + " skipped because a co-writer edited the copied beat."
    : SKIPPED[direction];
}
