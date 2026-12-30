import * as Y from "yjs";
import { NATIVE_BROLL_LINE_REMOVED, nativeBrollClaims, nativeBrollMembers, nativeBrollUndoFilter } from "./broll-claims.ts";
import type { NativeRoots } from "./roots.ts";
import { nativeTagEntryUndoFilter } from "./tag-entry-undo.ts";
import { storedNativeTagAlternatives } from "./tag-fields.ts";
import { decodeNativeValue, nativeFieldKey, sameNativeValue } from "./values.ts";

type Records = Pick<NativeRoots, "shots" | "people" | "tags">;

const OWNER = nativeFieldKey("owner");
const keptShots = new WeakSet<object>(), stepsKeepingOthers = new WeakSet<object>();

export function nativeShotKeptByUndo(record: Y.Map<unknown>): boolean {
  return keptShots.has(record);
}

export function nativeStepKeptOthers(step: object): boolean {
  return stepsKeepingOthers.has(step);
}

function recordItemOf(roots: Records, item: Y.Item): Y.Item | null {
  let at: Y.Item | null = item;
  while (at && at.parent !== roots.shots && at.parent !== roots.people) at = at.parent instanceof Y.AbstractType ? at.parent._item : null;
  return at;
}

type Authorship = (id: Y.ID) => boolean;
const idKey = ({ client, clock }: Y.ID) => client + ":" + clock;

function restoredValues({ store }: Y.Doc): ReadonlyMap<string, Y.ID> {
  const restored = new Map<string, Y.ID>();
  for (const items of store.clients.values()) for (const item of items) {
    if (!(item instanceof Y.Item) || !item.redone || item.parentSub === null) continue;
    const { id, redone } = item;
    for (let at = 0; at < item.length; at++) restored.set(idKey(Y.createID(redone.client, redone.clock + at)), Y.createID(id.client, id.clock + at));
  }
  return restored;
}

function nativeAuthorship({ store }: Y.Doc, own: ReadonlySet<number>, restored: ReadonlyMap<string, Y.ID>): Authorship {
  const valueOf = (id: Y.ID): unknown => {
    const item = Y.getItem(store, id);
    return item instanceof Y.Item ? item.content.getContent()[id.clock - item.id.clock] : undefined;
  };
  // why: `origin` names the value a write replaced on its writer's copy, whatever else arrived in between
  const replacedBy = (id: Y.ID): Y.ID | null => {
    const item = Y.getItem(store, id);
    if (!(item instanceof Y.Item)) return null;
    return id.clock > item.id.clock ? Y.createID(id.client, id.clock - 1) : item.origin;
  };
  return function byAnother(id): boolean {
    // why: Yjs writes a value that Undo brings back under the presser's id, and only `redone` still names its writer
    for (let first = restored.get(idKey(id)); first; first = restored.get(idKey(id))) id = first;
    if (own.has(id.client)) return false;
    let prior = replacedBy(id);
    while (prior && !own.has(prior.client)) prior = replacedBy(prior);
    // why: a co-writer who undoes their own change writes the earlier value again, which is not a detail of theirs
    return !prior || !sameNativeValue(valueOf(prior), valueOf(id)) || byAnother(prior);
  };
}

function writtenByAnother(map: Y.Map<unknown>, byAnother: Authorship): boolean {
  for (const [key, item] of map._map) {
    if (item.deleted || key === NATIVE_BROLL_LINE_REMOVED) continue;
    const inner = item.content instanceof Y.ContentType ? item.content.type : null;
    if (!(inner instanceof Y.Map)) {
      if (byAnother(item.lastId)) return true;
    } else if (!(inner.get("removed") === true && byAnother(item.lastId)) && writtenByAnother(inner as Y.Map<unknown>, byAnother)) return true;
  }
  return false;
}

// why: when two people turned one line into a shot, the other's record carries on, if edits are written to it
function hasOtherShot({ shots }: Records, id: string | null): boolean {
  const claims = nativeBrollClaims(shots), members = nativeBrollMembers(claims).get(claims.get(id ?? "")?.source ?? "");
  return !!members?.some(other => other !== id);
}

// why: later owners of one's own are undone already, but for one stored with a new item, which no Undo step holds
function ownsSomething({ tags, shots }: Records, person: string | null, byAnother: Authorship): boolean {
  for (const root of [tags, shots]) for (const record of root.values()) {
    if (!(record instanceof Y.Map) || record.get("removed") === true) continue;
    const owner = record._map.get(OWNER);
    if (owner && decodeNativeValue(record.get(OWNER))?.value === person && byAnother(owner.lastId)) return true;
    if (root === tags && storedNativeTagAlternatives(record).some(({ field, value }) => field === "owner" && value === person)) return true;
  }
  return false;
}

export function trackNativeChanges(doc: Y.Doc, roots: Records, scope: ConstructorParameters<typeof Y.UndoManager>[0], origin: unknown): Y.UndoManager {
  const allowsBrollUndo = nativeBrollUndoFilter(doc), allowsTagUndo = nativeTagEntryUndoFilter(doc);
  const answers = new Map<Y.Item, boolean>();
  let steps: Y.UndoManager["undoStack"] = [], restored: ReadonlyMap<string, Y.ID> | null = null;
  const manager = new Y.UndoManager(scope, {
    trackedOrigins: new Set([origin]), captureTimeout: Infinity,
    deleteFilter: item => allowsBrollUndo(item) && allowsTagUndo(item) && !keepsRecord(item)
  });
  doc.on("beforeTransaction", transaction => {
    steps = transaction.origin === manager && manager.undoing ? [...manager.undoStack] : [];
    if (steps.length) answers.clear();
    const step = steps.at(-1);
    if (step) leaveOthersValues(transaction, step);
    restored = null;
  });

  // why: Yjs writes over a value it brought back itself, whoever wrote it, and `deleteFilter` is not asked about that
  function leaveOthersValues(transaction: Y.Transaction, step: (typeof steps)[number]): void {
    const { insertions, deletions } = step, taken = Y.createDeleteSet();
    let left = false;
    Y.iterateDeletedStructs(transaction, deletions, item => {
      if (item instanceof Y.Item && !Y.isDeleted(insertions, item.id) && othersValueShows(item, insertions)) {
        left = true;
        return;
      }
      const { id: { client, clock }, length: len } = item, ranges = taken.clients.get(client);
      if (ranges) ranges.push({ clock, len });
      else taken.clients.set(client, [{ clock, len }]);
    });
    if (!left) return;
    step.deletions = Y.mergeDeleteSets([taken]);
    stepsKeepingOthers.add(step);
  }

  function othersValueShows({ parentSub, right }: Y.Item, insertions: (typeof steps)[number]["insertions"]): boolean {
    for (let next = parentSub === null ? null : right; next; next = next.right) {
      const written = next;
      while (next.redone) next = Y.getItem(doc.store, next.redone) as Y.Item;
      if (next !== written && !next.deleted && !Y.isDeleted(insertions, written.id)) return true;
    }
    return false;
  }

  function keepsRecord(item: Y.Item): boolean {
    // why: Yjs has taken the step off its stack when it asks, so the stack's length is that step's old place
    const step = steps[manager.undoStack.length], created = step && recordItemOf(roots, item);
    if (!created || !Y.isDeleted(step.insertions, created.id) || !(created.content instanceof Y.ContentType)) return false;
    // why: Yjs asks about each field before the record itself, and deleting some fields must not change the answer
    const keeps = answers.get(created) ?? keeping(created, created.content.type as Y.Map<unknown>);
    answers.set(created, keeps);
    if (keeps) stepsKeepingOthers.add(step);
    return keeps;
  }

  function keeping({ parent, parentSub: id, id: { client } }: Y.Item, record: Y.Map<unknown>): boolean {
    // why: Yjs brings a step's values back before it asks, so one reading serves the whole press
    restored ??= restoredValues(doc);
    const byAnother = nativeAuthorship(doc, new Set([client, doc.clientID]), restored);
    if (parent === roots.people) return ownsSomething(roots, id, byAnother);
    const keeps = writtenByAnother(record, byAnother) && !hasOtherShot(roots, id);
    if (keeps) keptShots.add(record);
    return keeps;
  }
  return manager;
}
