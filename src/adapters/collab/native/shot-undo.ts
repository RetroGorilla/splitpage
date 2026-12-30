import * as Y from "yjs";
import { nativeBrollUndoFilter } from "./broll-claims.ts";
import type { NativeRoots } from "./roots.ts";
import { nativeTagEntryUndoFilter } from "./tag-entry-undo.ts";
import { sameNativeValue } from "./values.ts";

type Shots = NativeRoots["shots"];

const keptShots = new WeakSet<object>();

export function nativeShotKeptByUndo(record: Y.Map<unknown>): boolean {
  return keptShots.has(record);
}

function shotItemOf(shots: Shots, item: Y.Item): Y.Item | null {
  let at: Y.Item | null = item;
  while (at && at.parent !== shots) at = at.parent instanceof Y.AbstractType ? at.parent._item : null;
  return at;
}

// why: undoing one's own change writes the earlier value again, so a co-writer's undone detail is not theirs any more
function repeatsOwnValue(item: Y.Item, own: ReadonlySet<number>): boolean {
  let prior = item.left;
  while (prior && !own.has(prior.id.client)) prior = prior.left;
  return !!prior && !(item.content instanceof Y.ContentType) && sameNativeValue(prior.content.getContent(), item.content.getContent());
}

function writtenByAnother(type: Y.AbstractType<unknown>, own: ReadonlySet<number>): boolean {
  for (const item of type._map.values()) {
    if (item.deleted) continue;
    if (!own.has(item.id.client)) {
      if (!repeatsOwnValue(item, own)) return true;
    } else if (item.content instanceof Y.ContentType && writtenByAnother(item.content.type as Y.AbstractType<unknown>, own)) return true;
  }
  return false;
}

export function trackNativeChanges(doc: Y.Doc, shots: Shots, scope: ConstructorParameters<typeof Y.UndoManager>[0], origin: unknown): Y.UndoManager {
  const allowsBrollUndo = nativeBrollUndoFilter(doc), allowsTagUndo = nativeTagEntryUndoFilter(doc);
  let steps: Y.UndoManager["undoStack"] = [];
  const manager = new Y.UndoManager(scope, {
    trackedOrigins: new Set([origin]), captureTimeout: Infinity,
    deleteFilter: item => allowsBrollUndo(item) && allowsTagUndo(item) && !keepsShot(item)
  });
  doc.on("beforeTransaction", transaction => {
    steps = transaction.origin === manager && manager.undoing ? [...manager.undoStack] : [];
  });

  function keepsShot(item: Y.Item): boolean {
    // why: Yjs has taken the step off its stack when it asks, so the stack's length is that step's old place
    const step = steps[manager.undoStack.length], shot = step && shotItemOf(shots, item);
    if (!shot || !Y.isDeleted(step.insertions, shot.id) || !(shot.content instanceof Y.ContentType)) return false;
    const record = shot.content.type as Y.AbstractType<unknown>;
    if (!writtenByAnother(record, new Set([shot.id.client, doc.clientID]))) return false;
    keptShots.add(record);
    return true;
  }
  return manager;
}
