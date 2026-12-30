import * as Y from "yjs";
import { joinGeneration } from "../../../../shared/collaboration-schema.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "../format4/roots.ts";
import { readHistoryCut } from "./history-reader.ts";
import { NATIVE_RESTORE_CLIENT_ID_MAX } from "./client-id.ts";
import { declareNativeRoots } from "./roots.ts";
import { sameNativeValue } from "./values.ts";

export class RestoreClientIdsExhausted extends Error {}

export interface NativeHistoryRestoreProposal {
  readonly expectedSnapshot: Uint8Array;
  readonly update: Uint8Array | null;
}

export function prepareNativeHistoryRestore(base: Uint8Array, marker: Uint8Array): NativeHistoryRestoreProposal {
  const live = new Y.Doc({ gc: false });
  const old = new Y.Doc({ gc: false });
  try {
    const liveRoots = declareNativeRoots(live);
    const oldRoots = declareNativeRoots(old);
    declareFormat4Roots(live);
    declareFormat4Roots(old);
    Y.applyUpdate(live, base);
    const expected = Y.snapshot(live);
    const target = Y.decodeSnapshotV2(marker);
    if (!Y.snapshotContainsUpdate(expected, base) ||
        [...target.sv].some(([client, clock]) => (expected.sv.get(client) ?? 0) < clock)) {
      throw new Error("Restore requires a complete current state of the shared script.");
    }
    Y.createDocFromSnapshot(live, target, old);
    const id = liveRoots.meta.get("docId");
    if (!Y.equalSnapshots(Y.snapshot(old), target) || typeof id !== "string" || !id || oldRoots.meta.get("docId") !== id) {
      throw new Error("Invalid shared version.");
    }
    if (liveRoots.meta.get("format") !== FORMAT4_VERSION) throw new Error("Invalid shared version.");
    const generation = joinGeneration(liveRoots.meta.get("generation"));
    if (!generation || oldRoots.meta.get("format") !== FORMAT4_VERSION || oldRoots.meta.get("generation") !== generation) {
      throw new Error("Invalid Format 4 version.");
    }
    return { expectedSnapshot: Y.encodeSnapshotV2(expected), update: restoreFormat4(live, old, expected) };
  } finally {
    old.destroy();
    live.destroy();
  }
}

function restoreClient(snapshot: Y.Snapshot) {
  let client = 1;
  while (client <= NATIVE_RESTORE_CLIENT_ID_MAX && snapshot.sv.has(client)) client++;
  if (client > NATIVE_RESTORE_CLIENT_ID_MAX) throw new RestoreClientIdsExhausted("All reserved restore client IDs have been used");
  return client;
}

function restoreFormat4(live: Y.Doc, old: Y.Doc, expected: Y.Snapshot) {
  const project = (doc: Y.Doc) => readHistoryCut(doc, reader => ({ state: reader.document(), outline: reader.outline() }));
  const wanted = project(old);
  if (sameNativeValue(wanted, project(live))) return null;
  const replay = Symbol();
  const undo = new Y.UndoManager(Object.values(declareFormat4Roots(old)), { trackedOrigins: new Set([replay]) });
  try {
    Y.applyUpdate(old, Y.encodeStateAsUpdate(live, Y.encodeStateVector(old)), replay);
    if (!Y.equalSnapshots(Y.snapshot(old), expected)) throw new Error("Invalid shared restore base.");
    old.clientID = restoreClient(expected);
    if (!undo.undo() || !sameNativeValue(wanted, project(old))) throw new Error("Shared restore differs from its version.");
    return Y.encodeStateAsUpdate(old, Y.encodeStateVector(live));
  } finally { undo.destroy(); }
}
