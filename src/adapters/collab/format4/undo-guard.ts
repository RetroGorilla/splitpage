import type { UndoManager } from "yjs";
import { nativeStepKeptRecord } from "../native/shot-undo.ts";
import { takeStep } from "../native/undo-commands.ts";
import type { NativeUndoStop } from "../native/undo-commands.ts";
import { copyBounds, localCopyOffset } from "./runtime.ts";
import type { Format4Text, Format4Doc } from "./runtime.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
interface HistoryOwner {
  doc: Format4Doc;
  undoManager: UndoManager;
}
export const LOCAL = "local",
  ALLOC = "alloc";
export interface CopyGuard {
  undo: ReturnType<typeof sliceGuard>[];
  redo: ReturnType<typeof sliceGuard>[];
}
function fingerprint(text: Format4Text, start: number, end: number) {
  const ops = [];
  let at = 0;
  for (const op of text.toDelta() as NativeDeltaItem[]) {
    const str = typeof op.insert === "string";
    const next = at + (str ? op.insert.length : 1);
    if (next > start && at < end)
      ops.push(str ? { ...op, insert: op.insert.slice(Math.max(0, start - at), end - at) } : op);
    at = next;
    if (at >= end) break;
  }
  return JSON.stringify(ops);
}
export function sliceGuard(text: Format4Text, start: number, end: number) {
  return {
    text,
    ...copyBounds(text, start, end),
    length: end - start,
    content: fingerprint(text, start, end),
  };
}
export function validCopy(s: HistoryOwner, slices: CopyGuard["undo"]) {
  return slices.every(({ text, start, end, length, content }) => {
    const at = localCopyOffset(s.doc, text, { start, end }, length);
    return at !== null && fingerprint(text, at, at + length) === content;
  });
}
export function takeHistory(s: HistoryOwner, action: "undo" | "redo", stop?: NativeUndoStop) {
  const u = s.undoManager,
    key = action === "undo" ? "undoStack" : "redoStack",
    stack = u[key],
    other = action === "undo" ? u.redoStack : u.undoStack;
  u.stopCapturing();
  while (stack.length) {
    const next = stack.at(-1);
    if (!next || stop?.(next)) break;
    stack.pop();
    const guard = next.meta.get("copy") as CopyGuard | undefined;
    if (guard && !validCopy(s, guard[action])) return { kind: "skipped", reason: "peer-modified" } as const;
    // why: Yjs skips empty items internally, which could otherwise execute an unchecked copy underneath.
    const item = takeStep(s.doc, u, action, next) as typeof next | null;
    if (!item && nativeStepKeptRecord(next)) break;
    if (!item) continue;
    if (guard) other.at(-1)?.meta.set("copy", guard);
    return item;
  }
  return null;
}
export function history(s: HistoryOwner, action: "undo" | "redo") {
  const item = takeHistory(s, action);
  if (!item) return { kind: "unchanged" } as const;
  return "kind" in item ? item : { kind: "written" } as const;
}
export function structure(s: HistoryOwner, write: () => void, guard?: CopyGuard) {
  const u = s.undoManager;
  u.stopCapturing();
  s.doc.transact(write, LOCAL);
  u.stopCapturing();
  if (guard?.undo.length) u.undoStack.at(-1)?.meta.set("copy", guard);
  return true;
}
