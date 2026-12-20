import * as Y from "yjs";
import { joinGeneration } from "../../../../shared/collaboration-schema.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "../format4/roots.ts";
import { readHistoryCut } from "./history-reader.ts";
import { NATIVE_RESTORE_CLIENT_ID_MAX } from "./client-id.ts";
import { nativeSegmentSpans, readNativeOnce } from "./reader.ts";
import { upgradeNativeGalleries } from "./convert-gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT } from "./gallery-items.ts";
import { upgradeNativeJoins, validateJoinUpgradeSource } from "./convert-joins.ts";
import { declareNativeRoots, NATIVE_JOIN_FORMAT, readableNativeFormat } from "./roots.ts";
import type { NativeRoots } from "./roots.ts";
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
    if (liveRoots.meta.get("format") === FORMAT4_VERSION) {
      const generation = joinGeneration(liveRoots.meta.get("generation"));
      if (!generation || oldRoots.meta.get("format") !== FORMAT4_VERSION || oldRoots.meta.get("generation") !== generation) {
        throw new Error("Invalid Format 4 version.");
      }
      return { expectedSnapshot: Y.encodeSnapshotV2(expected), update: restoreFormat4(live, old, expected) };
    }
    if (!readableNativeFormat(liveRoots.meta.get("format")) || !readableNativeFormat(oldRoots.meta.get("format")) ||
        (liveRoots.meta.get("format") === 1 && oldRoots.meta.get("format") !== 1) ||
        ![...oldRoots.births.keys()].some(birth => liveRoots.births.has(birth))) {
      throw new Error("Invalid shared version.");
    }
    return { expectedSnapshot: Y.encodeSnapshotV2(expected), update: buildNativeRestoreUpdate(live, old) };
  } finally {
    old.destroy();
    live.destroy();
  }
}

function restoreClient(snapshot: Y.Snapshot, previous?: Y.Snapshot) {
  let client = 1;
  while (client <= NATIVE_RESTORE_CLIENT_ID_MAX && (snapshot.sv.has(client) || previous?.sv.has(client))) client++;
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

function reserveBeatBoundaries(roots: NativeRoots, keys: Map<unknown, Set<string>>): void {
  if (roots.meta.get("format") !== NATIVE_JOIN_FORMAT) return;
  for (const record of roots.segments.values()) {
    for (const span of nativeSegmentSpans(record) ?? []) {
      if (!span.key?.startsWith("b:")) continue;
      const beat = span.key.slice(2);
      // why: retaining a later record for an orphan boundary would make that beat visible in the restored version.
      keys.get(roots.beats)?.add(beat);
      keys.get(roots.visuals)?.add(beat);
    }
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

    const registries = [roots.tags, roots.shots, roots.people, roots.packaging];
    const retainedRoots = [roots.beats, roots.visuals, roots.tagKeys, ...registries];
    const priorKeys = new Map<unknown, Set<string>>(retainedRoots.map(root => [root, new Set(root.keys())]));
    reserveBeatBoundaries(roots, priorKeys);
    const retained = new Set<unknown>();
    const replay = Symbol();
    const priorFormat = roots.meta.get("format");
    // why: retaining later records during replay could mask missing records at an unconvertible old cut.
    if (priorFormat !== NATIVE_JOIN_FORMAT && live.getMap("meta").get("format") === NATIVE_JOIN_FORMAT) {
      validateJoinUpgradeSource(roots);
    }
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

    const format = roots.meta.get("format"), baseline = roots.meta.get("galleryBaseline");
    const generation = joinGeneration(roots.meta.get("joinGeneration"));
    const joinBaseline = roots.meta.get("joinBaseline"), sourceFormat = roots.meta.get("joinSourceFormat");
    const liveProjection = projection(roots);
    if (sameNativeValue(liveProjection, oldProjection)) return null;
    // why: concurrent map writes break ties by client ID, so a reserved low ID gives the collaborator priority
    temporary.clientID = restoreClient(liveSnapshot, oldSnapshot);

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

    if ((format === NATIVE_GALLERY_ITEM_FORMAT || format === NATIVE_JOIN_FORMAT && sourceFormat === 2) && priorFormat === 1) {
      if (!(baseline instanceof Uint8Array)) throw new Error("Missing original gallery snapshot");
      upgradeNativeGalleries(temporary, { retained, baseline });
    }
    if (format === NATIVE_JOIN_FORMAT && priorFormat !== format) {
      if (!generation || !(joinBaseline instanceof Uint8Array) || roots.meta.get("format") !== sourceFormat) {
        throw new Error("Missing original join snapshot");
      }
      upgradeNativeJoins(temporary, joinBaseline, generation);
    }
    if (roots.meta.get("format") !== format) throw new Error("Restore changed the script format");
    if (sameNativeValue(liveProjection, projection(roots))) return null;
    return Y.encodeStateAsUpdate(temporary, liveVector);
  } finally {
    undo?.destroy();
    temporary.destroy();
  }
}
