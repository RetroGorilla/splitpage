import * as Y from "yjs";
import { NATIVE_RESTORE_CLIENT_ID_MAX } from "./client-id.ts";
import { readNativeOnce } from "./reader.ts";
import { declareNativeRoots } from "./roots.ts";
import type { NativeRoots } from "./roots.ts";
import { sameNativeValue } from "./values.ts";

function projection(roots: NativeRoots) {
  return readNativeOnce(roots, reader => {
    const document = reader.document();
    return {
      document,
      outline: reader.outline(),
      rows: reader.rows(),
      tagGroups: document.productionTags.map(tag => tag?.id && reader.tagGroup(tag.id)),
      shotClaims: document.brollShots.map(shot => reader.brollClaims().get(shot.id)?.state),
      shotAlternatives: [...(reader.shotAlternatives() ?? [])].sort(([left], [right]) => left.localeCompare(right)),
      requiredPictures: reader.pictureReferences().required.sort()
    };
  });
}

function retainSubtree(value: unknown, retained: Set<unknown>): void {
  if (!(value instanceof Y.AbstractType)) return;
  retained.add(value);
  if (value instanceof Y.Map) for (const child of value.values()) retainSubtree(child, retained);
  if (value instanceof Y.Array) for (const child of value) retainSubtree(child, retained);
}

function requireCompleteState(doc: Y.Doc, snapshot: Y.Snapshot, vector: Uint8Array): void {
  // why: snapshots omit updates waiting for dependencies, which Yjs still includes in the encoded diff
  if (!Y.snapshotContainsUpdate(snapshot, Y.encodeStateAsUpdate(doc, vector))) {
    throw new Error("Restore requires complete script states");
  }
}

export function buildNativeRestoreUpdate(live: Y.Doc, old: Y.Doc | Uint8Array): Uint8Array | null {
  const liveSnapshot = Y.snapshot(live);
  if (old instanceof Y.Doc && Y.equalSnapshots(liveSnapshot, Y.snapshot(old))) return null;

  const temporary = new Y.Doc({ gc: false });
  const roots = declareNativeRoots(temporary);
  let undo: Y.UndoManager | undefined;
  try {
    Y.applyUpdate(temporary, old instanceof Y.Doc ? Y.encodeStateAsUpdate(old) : old);
    const oldSnapshot = Y.snapshot(temporary);
    if (Y.equalSnapshots(liveSnapshot, oldSnapshot)) return null;
    const oldVector = Y.encodeStateVector(temporary);
    requireCompleteState(temporary, oldSnapshot, oldVector);

    const registries = [roots.tags, roots.shots, roots.people];
    const retainedRoots = [roots.beats, roots.visuals, roots.tagKeys, ...registries];
    const priorKeys = new Map<unknown, ReadonlySet<string>>(retainedRoots.map(root => [root, new Set(root.keys())]));
    const retained = new Set<unknown>();
    const replay = Symbol();
    const oldProjection = projection(roots);
    undo = new Y.UndoManager(Object.values(roots), {
      trackedOrigins: new Set([replay]),
      deleteFilter(item) {
        const oldKeys = priorKeys.get(item.parent);
        return !(oldKeys && item.parentSub !== null && !oldKeys.has(item.parentSub)) && !retained.has(item.parent);
      }
    });
    Y.applyUpdate(temporary, Y.encodeStateAsUpdate(live, oldVector), replay);
    if (!Y.equalSnapshots(Y.snapshot(temporary), liveSnapshot)) {
      throw new Error("Restore requires an earlier state of the live script");
    }
    const liveVector = Y.encodeStateVector(live);
    requireCompleteState(temporary, liveSnapshot, liveVector);

    const liveProjection = projection(roots);
    if (sameNativeValue(liveProjection, oldProjection)) return null;
    // why: concurrent map writes break ties by client ID, so a reserved low ID gives the collaborator priority
    let client = 1;
    while (client <= NATIVE_RESTORE_CLIENT_ID_MAX && (liveSnapshot.sv.has(client) || oldSnapshot.sv.has(client))) client++;
    if (client > NATIVE_RESTORE_CLIENT_ID_MAX) throw new Error("All reserved restore client IDs have been used");
    temporary.clientID = client;

    for (const root of retainedRoots) {
      for (const [id, value] of root) if (!priorKeys.get(root)?.has(id)) retainSubtree(value, retained);
    }
    undo.undo();
    temporary.transact(() => {
      for (const registry of registries) {
        for (const [id, record] of registry) {
          if (!priorKeys.get(registry)?.has(id) && record instanceof Y.Map && record.get("removed") !== true) {
            record.set("removed", true);
          }
        }
      }
    });

    if (sameNativeValue(liveProjection, projection(roots))) return null;
    return Y.encodeStateAsUpdate(temporary, liveVector);
  } finally {
    undo?.destroy();
    temporary.destroy();
  }
}
