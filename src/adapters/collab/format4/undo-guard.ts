import { copyBounds, localCopyOffset } from "./runtime.ts";
import type { Format4Text, Format4Doc, trackFormat4Changes } from "./runtime.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
interface HistoryOwner {
  doc: Format4Doc;
  undoManager: ReturnType<typeof trackFormat4Changes>;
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
export function takeHistory(s: HistoryOwner, action: "undo" | "redo") {
  const u = s.undoManager,
    key = action === "undo" ? "undoStack" : "redoStack",
    stack = u[key],
    other = action === "undo" ? u.redoStack : u.undoStack;
  u.stopCapturing();
  while (stack.length) {
    const top = stack.pop();
    if (!top) break;
    const guard = top.meta.get("copy") as CopyGuard | undefined;
    if (guard && !validCopy(s, guard[action])) return { kind: "skipped", reason: "peer-modified" } as const;
    // why: Yjs skips empty items internally, which could otherwise execute an unchecked copy underneath.
    u[key] = [top];
    const restore = () => {
      u[key] = stack;
    };
    s.doc.on("beforeObserverCalls", restore);
    let item;
    try {
      item = u[action]();
    } finally {
      s.doc.off("beforeObserverCalls", restore);
      restore();
      u.stopCapturing();
    }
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
