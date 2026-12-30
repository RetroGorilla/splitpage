import * as Y from "yjs";
import { nativeBrollClaims, nativeBrollUndoFilter } from "./broll-claims.ts";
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

// why: when two people turned one line into a shot, the other's record carries on for the line
function hasOtherShot(shots: Shots, id: string | null): boolean {
  const claims = nativeBrollClaims(shots), source = claims.get(id ?? "")?.source;
  return !!source && [...claims].some(([other, claim]) => other !== id && claim.source === source && claim.state === "named");
}

export function trackNativeChanges(doc: Y.Doc, shots: Shots, scope: ConstructorParameters<typeof Y.UndoManager>[0], origin: unknown): Y.UndoManager {
  const allowsBrollUndo = nativeBrollUndoFilter(doc), allowsTagUndo = nativeTagEntryUndoFilter(doc);
  const answers = new Map<Y.Item, boolean>();
  let steps: Y.UndoManager["undoStack"] = [];
  const manager = new Y.UndoManager(scope, {
    trackedOrigins: new Set([origin]), captureTimeout: Infinity,
    deleteFilter: item => allowsBrollUndo(item) && allowsTagUndo(item) && !keepsShot(item)
  });
  doc.on("beforeTransaction", transaction => {
    steps = transaction.origin === manager && manager.undoing ? [...manager.undoStack] : [];
    if (steps.length) answers.clear();
  });

  function keepsShot(item: Y.Item): boolean {
    // why: Yjs has taken the step off its stack when it asks, so the stack's length is that step's old place
    const step = steps[manager.undoStack.length], shot = step && shotItemOf(shots, item);
    if (!shot || !Y.isDeleted(step.insertions, shot.id) || !(shot.content instanceof Y.ContentType)) return false;
    const record = shot.content.type as Y.AbstractType<unknown>;
    // why: Yjs asks about each field before the shot itself, and deleting some fields must not change the answer
    const keeps = answers.get(shot) ?? (writtenByAnother(record, new Set([shot.id.client, doc.clientID])) && !hasOtherShot(shots, shot.parentSub));
    answers.set(shot, keeps);
    if (keeps) keptShots.add(record);
    return keeps;
  }
  return manager;
}
