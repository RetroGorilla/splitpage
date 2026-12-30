import * as Y from "yjs";
import { NATIVE_BROLL_LINE_REMOVED, nativeBrollClaims, nativeBrollMembers, nativeBrollUndoFilter } from "./broll-claims.ts";
import { keepOthersValues } from "./others-values.ts";
import type { NativeRoots } from "./roots.ts";
import { nativeTagEntryUndoFilter } from "./tag-entry-undo.ts";
import { storedNativeTagAlternatives } from "./tag-fields.ts";
import { decodeNativeValue, nativeFieldKey, sameNativeValue } from "./values.ts";

type Records = Pick<NativeRoots, "shots" | "people" | "tags" | "comments" | "replies" | "packaging"> & { readonly fields?: Y.Map<unknown> };

const OWNER = nativeFieldKey("owner");
const keptShots = new WeakSet<object>(), stepsKeepingOthers = new WeakSet<object>();

export function nativeShotKeptByUndo(record: Y.Map<unknown>): boolean {
  return keptShots.has(record);
}

export function nativeStepKeptOthers(step: object): boolean {
  return stepsKeepingOthers.has(step);
}

function recordItemOf({ shots, people, comments, packaging, fields }: Records, item: Y.Item): Y.Item | null {
  // why: a comment that stays keeps its mark on the words too
  if (item.content instanceof Y.ContentFormat) return item.content.key.startsWith("c:") ? comments._map.get(item.content.key.slice(2)) ?? null : null;
  if (item.parent === fields) return fields?._map.get(pictureOf(item.parentSub) + "/owner") ?? null;
  let at: Y.Item | null = item;
  while (at && ![shots, people, comments, packaging].some(root => root === at?.parent)) at = at.parent instanceof Y.AbstractType ? at.parent._item : null;
  return at;
}

// why: a picture has no record of its own; its keys share a start, as in `gallery/<id>/name`
function pictureOf(key: string | null): string | null {
  return /^gallery\/[^/]+(?=\/)/.exec(key ?? "")?.[0] ?? null;
}

function pictureChangedByAnother(fields: Y.Map<unknown>, picture: string, byAnother: Authorship): boolean {
  return [...fields._map].some(([key, item]) => pictureOf(key) === picture && !item.deleted && byAnother(item.lastId));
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

function namedByAnother(root: Y.Map<Y.Map<unknown>>, fields: readonly string[], id: string | null, byAnother: Authorship): boolean {
  return [...root.values()].some(record => record instanceof Y.Map && record.get("removed") !== true && fields.some(field => {
    const value = record.get(field), item = record._map.get(field);
    return !!item && (value === id || decodeNativeValue(value)?.value === id) && byAnother(item.lastId);
  }));
}

// why: later owners of one's own are undone already, but for one stored with a new item, which no Undo step holds
function ownsSomething({ tags, shots }: Records, person: string | null, byAnother: Authorship): boolean {
  return [tags, shots].some(root => namedByAnother(root, [OWNER], person, byAnother)) || [...tags.values()].some(record =>
    record instanceof Y.Map && record.get("removed") !== true && storedNativeTagAlternatives(record).some(({ field, value }) => field === "owner" && value === person));
}

export function trackNativeChanges(doc: Y.Doc, roots: Records, scope: ConstructorParameters<typeof Y.UndoManager>[0], origin: unknown): Y.UndoManager {
  const allowsBrollUndo = nativeBrollUndoFilter(doc), allowsTagUndo = nativeTagEntryUndoFilter(doc);
  const answers = new Map<Y.Item, boolean>();
  let steps: Y.UndoManager["undoStack"] = [], restored: ReadonlyMap<string, Y.ID> | null = null;
  const manager = new Y.UndoManager(scope, {
    trackedOrigins: new Set([origin]), captureTimeout: Infinity, ignoreRemoteMapChanges: true,
    deleteFilter: item => allowsBrollUndo(item) && allowsTagUndo(item) && !keepsRecord(item)
  });
  const leaveOthersValues = keepOthersValues(doc, manager);
  doc.on("beforeTransaction", transaction => {
    steps = transaction.origin === manager && manager.undoing ? [...manager.undoStack] : [];
    if (steps.length) answers.clear();
    const step = transaction.origin === manager ? (manager.undoing ? manager.undoStack : manager.redoStack).at(-1) : null;
    if (step && leaveOthersValues(transaction, step)) stepsKeepingOthers.add(step);
    restored = null;
  });

  function keepsRecord(item: Y.Item): boolean {
    // why: Yjs has taken the step off its stack when it asks, so the stack's length is that step's old place
    const step = steps[manager.undoStack.length], created = step && recordItemOf(roots, item);
    if (!created || !Y.isDeleted(step.insertions, created.id)) return false;
    // why: Yjs asks about each field before the record itself, and deleting some fields must not change the answer
    const keeps = answers.get(created) ?? keeping(created);
    answers.set(created, keeps);
    if (keeps) stepsKeepingOthers.add(step);
    return keeps;
  }

  function keeping({ parent, parentSub: id, id: { client }, content }: Y.Item): boolean {
    // why: Yjs brings a step's values back before it asks, so one reading serves the whole press
    restored ??= restoredValues(doc);
    const byAnother = nativeAuthorship(doc, new Set([client, doc.clientID]), restored);
    if (parent === roots.fields) return !!roots.fields && pictureChangedByAnother(roots.fields, pictureOf(id) ?? "", byAnother);
    if (!(content instanceof Y.ContentType)) return false;
    const record = content.type as Y.Map<unknown>, written = writtenByAnother(record, byAnother);
    if (parent === roots.people) return written || ownsSomething(roots, id, byAnother);
    if (parent === roots.comments) return written || namedByAnother(roots.replies, ["commentId"], id, byAnother);
    if (parent === roots.packaging) return written || namedByAnother(roots.packaging, ["thumb", "title"], id?.slice(id.indexOf(":") + 1) ?? null, byAnother);
    const keeps = written && !hasOtherShot(roots, id);
    if (keeps) keptShots.add(record);
    return keeps;
  }
  return manager;
}
