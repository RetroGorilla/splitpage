import * as Y from "yjs";
import type { NativeEditingScript } from "./script.ts";
import { nativeClock } from "./values.ts";

type RecordMap = Y.Map<unknown>;

const TAG_ENTRY_ORIGIN = Symbol();
const atomicTagRanks = new WeakSet<RecordMap>();
const atomicTagEntries = new WeakMap<Y.Doc, Map<number, Set<number>>>();
export function writeNativeTagEntries<T>(script: NativeEditingScript, write: () => T): T {
  // why: list entries and their fields must survive Undo of the command that introduced them
  return script.doc.transact(write, TAG_ENTRY_ORIGIN);
}

export function nativeTagEntryUndoFilter(doc: Y.Doc): (item: Y.Item) => boolean {
  return ({ id, parent, parentSub }) => !(parentSub === "rank" && parent instanceof Y.Map && atomicTagRanks.has(parent))
    && !atomicTagEntries.get(doc)?.get(id.client)?.has(id.clock);
}

export function writeAtomicNativeTagEntry(script: NativeEditingScript, write: () => RecordMap | undefined): void {
  const doc = script.doc, client = doc.clientID, start = nativeClock(doc);
  const entry = write();
  // why: Undo of a later move recreates the rank with a new clock, but the original tag step must still retain it.
  if (entry) atomicTagRanks.add(entry);
  const end = nativeClock(doc);
  let clients = atomicTagEntries.get(doc);
  if (!clients) { clients = new Map(); atomicTagEntries.set(doc, clients); }
  let clocks = clients.get(client);
  if (!clocks) { clocks = new Set(); clients.set(client, clocks); }
  // why: Undo removes only the label applications, so a peer can keep editing the new Production entry
  for (let clock = start; clock < end; clock++) clocks.add(clock);
}
