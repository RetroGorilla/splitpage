import type * as Y from "yjs";
import { isTagPlaceName } from "../../../core/document/tags.ts";
import type { NativeEditingScript } from "./script.ts";
import { nativeClock } from "./values.ts";

const TAG_ENTRY_ORIGIN = Symbol();
const atomicTagEntries = new WeakMap<Y.Doc, Map<number, Set<number>>>();
export function writeNativeTagEntries<T>(script: NativeEditingScript, write: () => T): T {
  // why: list entries and their fields must survive Undo of the command that introduced them
  return script.doc.transact(write, TAG_ENTRY_ORIGIN);
}

export function nativeTagEntryUndoFilter(doc: Y.Doc): (item: Y.Item) => boolean {
  return ({ id }) => !atomicTagEntries.get(doc)?.get(id.client)?.has(id.clock);
}

// why: one place's own item has no use without its words, so Undo takes both; any other new entry stays for peers
export function writeNativeTagRecord(script: NativeEditingScript, name: string, write: () => void): void {
  if (isTagPlaceName(name)) write();
  else writeAtomicNativeTagEntry(script, write);
}

function writeAtomicNativeTagEntry(script: NativeEditingScript, write: () => void): void {
  const doc = script.doc, client = doc.clientID, start = nativeClock(doc);
  write();
  const end = nativeClock(doc);
  let clients = atomicTagEntries.get(doc);
  if (!clients) { clients = new Map(); atomicTagEntries.set(doc, clients); }
  let clocks = clients.get(client);
  if (!clocks) { clocks = new Set(); clients.set(client, clocks); }
  // why: Undo removes only the label applications, so a peer can keep editing the new Production entry
  for (let clock = start; clock < end; clock++) clocks.add(clock);
}
