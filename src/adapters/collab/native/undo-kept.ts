import type * as Y from "yjs";
import { nativeClock } from "./values.ts";

const keptItems = new WeakMap<Y.Doc, Map<number, Set<number>>>();

export function nativeUndoDeleteFilter(doc: Y.Doc): (item: Y.Item) => boolean {
  const kept = keptItems.get(doc) ?? new Map<number, Set<number>>();
  keptItems.set(doc, kept);
  return ({ id }) => !kept.get(id.client)?.has(id.clock);
}

export function keepThroughNativeUndo<T>(doc: Y.Doc, write: () => T): T {
  const kept = keptItems.get(doc);
  if (!kept) return write();
  const first = nativeClock(doc), result = write(), end = nativeClock(doc);
  const clocks = kept.get(doc.clientID) ?? new Set<number>();
  kept.set(doc.clientID, clocks);
  for (let clock = first; clock < end; clock++) clocks.add(clock);
  return result;
}
