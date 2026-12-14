import * as Y from "yjs";
import { joinGeneration } from "../../../../shared/collaboration-schema.ts";
import { NATIVE_RESTORE_CLIENT_ID_MAX } from "./client-id.ts";
import { nativeSegmentSpans, readNativeOnce } from "./reader.ts";
import { nativeItemLength } from "./inline.ts";
import { originalBeatStart, rememberBeatStart } from "./joined-text.ts";
import { upgradeNativeGalleries } from "./convert-gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT } from "./gallery-items.ts";
import { upgradeNativeJoins } from "./convert-joins.ts";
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
    Y.applyUpdate(live, base);
    const expected = Y.snapshot(live);
    const target = Y.decodeSnapshotV2(marker);
    if (!Y.snapshotContainsUpdate(expected, base) ||
        [...target.sv].some(([client, clock]) => (expected.sv.get(client) ?? 0) < clock)) {
      throw new Error("Restore requires a complete current state of the shared script.");
    }
    Y.createDocFromSnapshot(live, target, old);
    const id = liveRoots.meta.get("docId");
    if (!Y.equalSnapshots(Y.snapshot(old), target) || typeof id !== "string" || !id || oldRoots.meta.get("docId") !== id ||
        !readableNativeFormat(liveRoots.meta.get("format")) || !readableNativeFormat(oldRoots.meta.get("format")) ||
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

function savedBeatStarts(roots: NativeRoots, keys: Map<unknown, Set<string>>) {
  const starts: { segment: string; beat: string; at: number }[] = [];
  if (roots.meta.get("format") !== NATIVE_JOIN_FORMAT) return starts;
  for (const [segment, record] of roots.segments) {
    const text = record.get("text");
    if (!(text instanceof Y.Text)) continue;
    for (const span of nativeSegmentSpans(record) ?? []) {
      if (!span.key?.startsWith("b:")) continue;
      const beat = span.key.slice(2);
      // why: retaining a later record for an orphan boundary would make that beat visible in the restored version.
      keys.get(roots.beats)?.add(beat);
      keys.get(roots.visuals)?.add(beat);
      let at = span.start;
      for (const item of span.items) {
        if (item.beatStart === beat && originalBeatStart(text, at, beat)) starts.push({ segment, beat, at });
        at += nativeItemLength(item);
      }
    }
  }
  return starts;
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
    const starts = savedBeatStarts(roots, priorKeys);
    const retained = new Set<unknown>();
    const replay = Symbol();
    const priorFormat = roots.meta.get("format");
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
    let client = 1;
    while (client <= NATIVE_RESTORE_CLIENT_ID_MAX && (liveSnapshot.sv.has(client) || oldSnapshot.sv.has(client))) client++;
    if (client > NATIVE_RESTORE_CLIENT_ID_MAX) throw new RestoreClientIdsExhausted("All reserved restore client IDs have been used");
    temporary.clientID = client;

    for (const root of retainedRoots) {
      for (const [id, value] of root) if (!priorKeys.get(root)?.has(id)) retainSubtree(value, retained);
    }
    undo.undo();
    temporary.transact(() => {
      // why: restoring a removed beat recreates its marker with a new Yjs identity.
      for (const { segment, beat, at } of starts) {
        const text = roots.segments.get(segment)?.get("text");
        if (text instanceof Y.Text) rememberBeatStart(text, at, beat);
      }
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
