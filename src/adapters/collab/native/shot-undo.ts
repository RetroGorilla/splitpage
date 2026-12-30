import * as Y from "yjs";
import { nativeBrollClaims, nativeBrollUndoFilter } from "./broll-claims.ts";
import type { NativeRoots } from "./roots.ts";
import { nativeTagEntryUndoFilter } from "./tag-entry-undo.ts";
import { storedNativeTagAlternatives } from "./tag-fields.ts";
import { decodeNativeValue, nativeFieldKey, sameNativeValue } from "./values.ts";

type Records = Pick<NativeRoots, "shots" | "people" | "tags">;

const OWNER = nativeFieldKey("owner");
const keptShots = new WeakSet<object>();

export function nativeShotKeptByUndo(record: Y.Map<unknown>): boolean {
  return keptShots.has(record);
}

function recordItemOf(roots: Records, item: Y.Item): Y.Item | null {
  let at: Y.Item | null = item;
  while (at && at.parent !== roots.shots && at.parent !== roots.people) at = at.parent instanceof Y.AbstractType ? at.parent._item : null;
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
function hasOtherShot({ shots }: Records, id: string | null): boolean {
  const claims = nativeBrollClaims(shots), source = claims.get(id ?? "")?.source;
  return !!source && [...claims].some(([other, claim]) => other !== id && claim.source === source && claim.state === "named");
}

function ownsSomething({ tags, shots }: Records, person: string | null): boolean {
  for (const root of [tags, shots]) for (const record of root.values()) {
    if (!(record instanceof Y.Map) || record.get("removed") === true) continue;
    if (decodeNativeValue(record.get(OWNER))?.value === person) return true;
    if (root === tags && storedNativeTagAlternatives(record).some(({ field, value }) => field === "owner" && value === person)) return true;
  }
  return false;
}

export function trackNativeChanges(doc: Y.Doc, roots: Records, scope: ConstructorParameters<typeof Y.UndoManager>[0], origin: unknown): Y.UndoManager {
  const allowsBrollUndo = nativeBrollUndoFilter(doc), allowsTagUndo = nativeTagEntryUndoFilter(doc);
  const answers = new Map<Y.Item, boolean>();
  let steps: Y.UndoManager["undoStack"] = [];
  const manager = new Y.UndoManager(scope, {
    trackedOrigins: new Set([origin]), captureTimeout: Infinity,
    deleteFilter: item => allowsBrollUndo(item) && allowsTagUndo(item) && !keepsRecord(item)
  });
  doc.on("beforeTransaction", transaction => {
    steps = transaction.origin === manager && manager.undoing ? [...manager.undoStack] : [];
    if (steps.length) answers.clear();
  });

  function keepsRecord(item: Y.Item): boolean {
    // why: Yjs has taken the step off its stack when it asks, so the stack's length is that step's old place
    const step = steps[manager.undoStack.length], created = step && recordItemOf(roots, item);
    if (!created || !Y.isDeleted(step.insertions, created.id) || !(created.content instanceof Y.ContentType)) return false;
    // why: Yjs asks about each field before the record itself, and deleting some fields must not change the answer
    const keeps = answers.get(created) ?? keeping(created, created.content.type as Y.AbstractType<unknown>);
    answers.set(created, keeps);
    return keeps;
  }

  function keeping({ parent, parentSub: id, id: { client } }: Y.Item, record: Y.AbstractType<unknown>): boolean {
    // why: Yjs deletes a step's newest writes first, so the owner fields it set are already gone here
    if (parent === roots.people) return ownsSomething(roots, id);
    const keeps = writtenByAnother(record, new Set([client, doc.clientID])) && !hasOtherShot(roots, id);
    if (keeps) keptShots.add(record);
    return keeps;
  }
  return manager;
}
