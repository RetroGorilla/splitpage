import * as Y from "yjs";
import { nativeBrollUndoFilter } from "./broll-claims.ts";
import { nativeTagEntryUndoFilter } from "./registry-commands.ts";
import { observeNativePress, withNativeCommand } from "./script.ts";
import type { NativeScript, NativeEditingScript } from "./script.ts";
import { nativeAvailability, resolveNativeUndoSelection, snapshotNativeUndoAnchor } from "./text-commands.ts";
import type { NativeRefusal, NativeUndoAnchor, NativeUndoSelection, NativeUndoSelectionInput } from "./text-commands.ts";

type NativeUndoItem = NonNullable<ReturnType<Y.UndoManager["undo"]>>;
interface RecordedSelection {
  readonly before: NativeUndoAnchor | null;
  after: NativeUndoAnchor | null;
}
interface SelectionCapture {
  before: NativeUndoAnchor | null;
  typedCaret: NativeUndoAnchor | null;
  readonly recordTypedCaret: (anchor: NativeUndoAnchor) => void;
}

export type NativeUndoOutcome =
  | { readonly kind: "skipped"; readonly reason: "peer-modified" }
  | {
    readonly kind: "written";
    readonly entry: number | null;
    readonly selection?: NativeUndoSelection;
    readonly narrationPlacementLost?: true;
    readonly spent?: true;
  }
  | { readonly kind: "unchanged"; readonly narrationPlacementLost?: true; readonly spent?: true }
  | { readonly kind: "refused"; readonly reason: NativeRefusal };

const UNCHANGED: NativeUndoOutcome = Object.freeze({ kind: "unchanged" });
const UNCHANGED_UNPLACED: NativeUndoOutcome = Object.freeze({ kind: "unchanged", narrationPlacementLost: true });
const SPENT = Object.freeze({ spent: true as const });
// why: entry numbers never repeat across histories, so a notice from an earlier shared session or script can never
// name a step in the current one
let nextEntry = 0;

export function openNativeUndo(script: NativeScript) {
  const { meta, order, segments, beats, visuals, headings, names, comments, replies, people, tags, shots, packaging } = script.roots;
  const allowsBrollUndo = nativeBrollUndoFilter(script.doc), allowsTagUndo = nativeTagEntryUndoFilter(script.doc);
  const manager = new Y.UndoManager([meta, order, segments, beats, visuals, headings, names, comments, replies, people, tags, shots, packaging], {
    trackedOrigins: new Set([script.origin]),
    captureTimeout: Infinity,
    deleteFilter: item => allowsBrollUndo(item) && allowsTagUndo(item)
  });
  return openEditingUndo(script, manager, direction => manager[direction]());
}

export function openEditingUndo(
  script: NativeEditingScript, manager: Y.UndoManager, take: (direction: "undo" | "redo") => NativeUndoItem | null | Extract<NativeUndoOutcome, { kind: "skipped" }>
) {
  const entries = new WeakMap<NativeUndoItem, number>();
  const selectionKey = Symbol();
  let disposed = false;
  let lifetime = ++nextEntry;
  let capture: SelectionCapture | null = null;
  let pending: { readonly capture: SelectionCapture; readonly selection: RecordedSelection } | null = null;

  function selectionOf(item: NativeUndoItem): RecordedSelection | undefined {
    return item.meta.get(selectionKey) as RecordedSelection | undefined;
  }

  function endpointOf(recorded: RecordedSelection | undefined, direction: "undo" | "redo"): NativeUndoAnchor | null | undefined {
    return direction === "undo" ? recorded?.before : recorded?.after;
  }

  function record(item: NativeUndoItem, before: NativeUndoAnchor | null, prior?: RecordedSelection): void {
    pending = null;
    if (!capture && !prior) return;
    const selection = prior ?? { before, after: null };
    selection.after = null;
    if (!prior) item.meta.set(selectionKey, selection);
    if (capture) pending = { capture, selection };
  }

  manager.on("stack-item-added", ({ stackItem, origin }) => {
    if (origin !== manager) record(stackItem, capture?.before ?? null);
  });
  manager.on("stack-item-updated", ({ stackItem }) => {
    const prior = selectionOf(stackItem);
    record(stackItem, null, prior);
  });

  function captureSelection<T>(before: NativeUndoSelectionInput | null, write: (prepareWrite: () => boolean) => T, strict = false) {
    const ticket: SelectionCapture = {
      before: null, typedCaret: null,
      recordTypedCaret(anchor) { ticket.typedCaret = anchor; }
    };
    capture = ticket;
    try {
      const result = write(() => {
        ticket.before = before ? snapshotNativeUndoAnchor(script, before, strict) : null;
        return before === null || ticket.before !== null;
      });
      return {
        result,
        recordAfter(after?: NativeUndoSelectionInput | null): void {
          if (pending?.capture !== ticket) return;
          const { selection } = pending;
          pending = null;
          selection.after = after === undefined ? ticket.typedCaret
            : after && withNativeCommand(script, () => snapshotNativeUndoAnchor(script, after, strict));
        }
      };
    } finally { capture = null; }
  }

  function entryOf(item: NativeUndoItem): number {
    const entry = entries.get(item) ?? ++nextEntry;
    entries.set(item, entry);
    return entry;
  }

  function press(direction: "undo" | "redo"): NativeUndoOutcome {
    const unavailable = nativeAvailability(script) ?? (disposed ? "closed" : script.sizeRefusal?.());
    if (unavailable) return Object.freeze({ kind: "refused", reason: unavailable });
    pending = null;
    manager.stopCapturing();
    const steps = direction === "undo" ? manager.undoStack : manager.redoStack;
    const top = steps.at(-1), waiting = steps.length;
    const intended = top && endpointOf(selectionOf(top), direction);
    const inverses = direction === "undo" ? manager.redoStack : manager.undoStack;
    const depth = inverses.length;
    // why: Yjs must finish the transaction while its undoing or redoing flag is still set
    const { result: item, changed } = observeNativePress(script, manager, () => take(direction));
    if (item && "kind" in item) return item;
    // why: Yjs pops a step that no longer changes anything and moves on without saying so; the steps it took off
    // beyond the one it returns are those spent steps
    const spent = !disposed && waiting - steps.length > (item ? 1 : 0) ? SPENT : null;
    if (!changed) {
      const unchanged = intended?.head.target.cell === "narration" && !resolveNativeUndoSelection(script, intended, true)
        ? UNCHANGED_UNPLACED : UNCHANGED;
      return spent ? Object.freeze({ ...unchanged, ...spent }) : unchanged;
    }
    const recorded = item ? selectionOf(item) : undefined, inverse = inverses[depth];
    if (recorded) inverse?.meta.set(selectionKey, recorded);
    // why: a step keeps its entry number through undo and redo, as a standalone entry moves between its stacks
    if (item && inverse) entries.set(inverse, entryOf(item));
    const replay = endpointOf(recorded, direction);
    const selection = replay && resolveNativeUndoSelection(script, replay, true);
    const placement = selection ? { selection } : replay?.head.target.cell === "narration" ? { narrationPlacementLost: true as const } : {};
    return Object.freeze({ kind: "written", entry: item ? entryOf(item) : null, ...placement, ...spent });
  }

  return Object.freeze({
    undo: () => press("undo"),
    redo: () => press("redo"),
    captureSelection,
    get typingRecorder() { return capture?.recordTypedCaret; },
    stopCapturing: () => manager.stopCapturing(),
    clear() {
      pending = null;
      manager.stopCapturing();
      manager.clear();
      lifetime = ++nextEntry;
    },
    latest(): number | null {
      const top = manager.undoStack.at(-1);
      return top ? entryOf(top) : null;
    },
    nextRedo(): number | null {
      const top = manager.redoStack.at(-1);
      return top ? entryOf(top) : null;
    },
    // why: numbers are given on first reading, so every waiting step needs one before later steps can compare higher
    mark(): number {
      for (const item of [...manager.undoStack, ...manager.redoStack]) entryOf(item);
      return nextEntry;
    },
    lifetime: () => lifetime,
    get undoStack() { return Object.freeze(manager.undoStack.map(entryOf)); },
    get redoStack() { return Object.freeze(manager.redoStack.map(entryOf)); },
    destroy() {
      disposed = true;
      pending = null;
      manager.destroy();
    }
  });
}
