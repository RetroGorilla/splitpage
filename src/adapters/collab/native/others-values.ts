import * as Y from "yjs";
import { sameNativeValue } from "./values.ts";

type Step = Y.UndoManager["undoStack"][number];

export function keepOthersValues(doc: Y.Doc, manager: Y.UndoManager): (transaction: Y.Transaction, step: Step) => boolean {
  const ownIds = new Set<number>();
  let removedByPresses = Y.createDeleteSet();
  // why: Yjs forgets which values one's own presses removed at the next edit, and then takes them for someone else's
  manager.on("stack-item-added", ({ stackItem, origin }) => {
    ownIds.add(doc.clientID);
    if (origin === manager) removedByPresses = Y.mergeDeleteSets([removedByPresses, stackItem.deletions]);
  });
  manager.on("stack-cleared", ({ undoStackCleared }) => { if (undoStackCleared) removedByPresses = Y.createDeleteSet(); });

  function restorationOf(value: Y.Item): Y.Item {
    let shown = value;
    while (shown.redone) shown = Y.getItem(doc.store, shown.redone) as Y.Item;
    return shown;
  }

  function lastValueOfStep(replaced: Y.Item, { insertions }: Step): unknown {
    let last: unknown;
    for (let next = replaced.right; next; next = next.right) {
      for (const [at, value] of next.content.getContent().entries()) {
        if (Y.isDeleted(insertions, Y.createID(next.id.client, next.id.clock + at))) last = value;
      }
    }
    return last;
  }

  // why: two people who put back the same beat each make a beat of their own, and both need the records it uses
  function wroteWhereNobodyElseHas(transaction: Y.Transaction, { insertions }: Step): boolean {
    let found = false;
    Y.iterateDeletedStructs(transaction, insertions, item => {
      if (found || !(item instanceof Y.Item) || item.parentSub === null) return;
      let value = (item.parent as Y.AbstractType<unknown>)._map.get(item.parentSub) ?? null;
      while (value && ownIds.has(value.id.client)) value = value.left;
      found = !value;
    });
    return found;
  }

  // why: identical changes made at the same time are one change that either person can undo (Owner, 2026-11-09)
  function sameChangeByAnother(transaction: Y.Transaction, replaced: Y.Item, value: Y.Item, step: Step): boolean {
    const replacedTheSame = !!value.origin && Y.compareIDs(value.origin, replaced.lastId);
    return manager.undoing && replacedTheSame && value.content instanceof Y.ContentAny
      && sameNativeValue(value.content.getContent()[0], lastValueOfStep(replaced, step)) && !wroteWhereNobodyElseHas(transaction, step);
  }

  function othersChangeShows(transaction: Y.Transaction, replaced: Y.Item, step: Step): boolean {
    const ofStep = (value: Y.Item) => Y.isDeleted(step.insertions, value.id) || sameChangeByAnother(transaction, replaced, value, step);
    for (let next = replaced.right; next; next = next.right) {
      const written = next, countsAsStep = ofStep(written);
      if (!countsAsStep && !ownIds.has(written.id.client)) return true;
      next = restorationOf(written);
      const replacedByStep = !!next.right && ofStep(next.right);
      // why: Yjs joins neighbouring removed values into one item, and each has its own reason for being gone
      for (let at = 0; at < next.length; at++) {
        const id = Y.createID(next.id.client, next.id.clock + at);
        if (Y.isDeleted(removedByPresses, id)) continue;
        const inStep = Y.isDeleted(step.insertions, id) || (countsAsStep && (next !== written || !at));
        const clearedByAnother = next.deleted && !replacedByStep && !Y.isDeleted(step.deletions, id);
        if (!inStep || clearedByAnother) return true;
      }
    }
    return false;
  }

  // why: with `ignoreRemoteMapChanges` Yjs brings back every value a step replaced, whoever wrote the one that shows
  function withoutOthersValues(transaction: Y.Transaction, step: Step): boolean {
    const own = Y.createDeleteSet();
    let left = false;
    Y.iterateDeletedStructs(transaction, step.deletions, item => {
      const { id: { client, clock }, length: len } = item;
      const singleValue = item instanceof Y.Item && item.parentSub !== null && !Y.isDeleted(step.insertions, item.id);
      if (singleValue && othersChangeShows(transaction, item, step)) {
        left = true;
        return;
      }
      const ranges = own.clients.get(client);
      if (ranges) ranges.push({ clock, len });
      else own.clients.set(client, [{ clock, len }]);
    });
    if (left) step.deletions = Y.mergeDeleteSets([own]);
    return left;
  }

  return function leaveOthersValues(transaction, step): boolean {
    try {
      return withoutOthersValues(transaction, step);
    } catch {
      // why: Yjs calls this outside its own `try`, so an error would leave its transaction open and end the session
      step.insertions = Y.createDeleteSet();
      step.deletions = Y.createDeleteSet();
      return true;
    }
  };
}
