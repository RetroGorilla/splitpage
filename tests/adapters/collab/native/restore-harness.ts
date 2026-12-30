import assert from "node:assert/strict";
import * as Y from "yjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import type { NativeDeltaItem } from "../../../../src/adapters/collab/native/inline.ts";
import { applyNativePeerUpdate } from "../../../../src/adapters/collab/native/peer-update.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { NativeTextTarget } from "../../../../src/adapters/collab/native/text-commands.ts";
import { convertedScript } from "./helpers.ts";
import { BODY_PORTS } from "./record-harness.ts";
import { sharedSeed } from "./shared-seed.ts";

export type RestoreTestSession = ReturnType<typeof openNativeSession>;

export function open(state: Uint8Array, client = 1102): RestoreTestSession {
  const session = openNativeSession({ kind: "state", state }, {
    actor: "Editor",
    sanitize: html => BODY_PORTS.sanitize(typeof html === "string" ? html : "")
  });
  session.ydoc.clientID = client;
  return session;
}

function restoreDocument(fields: Record<string, unknown>) {
  return migrateRows({
    schema: 2, title: "Before", docId: "restore-fixture", rev: 0,
    rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "x" }, { id: "C", audioText: "charlie" }],
    comments: [], people: [], productionTags: [], brollShots: [], ...fields
  });
}

export function relaySeed(fields: Record<string, unknown> = {}): Uint8Array {
  return sharedSeed(restoreDocument(fields));
}

export function seed(fields: Record<string, unknown> = {}, client = 1101): Uint8Array {
  const script = convertedScript(restoreDocument(fields), client);
  try { return Y.encodeStateAsUpdate(script.doc); } finally { script.doc.destroy(); }
}

export function historyMarker(state: Uint8Array): Uint8Array {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, state);
    return Y.encodeSnapshotV2(Y.snapshot(doc));
  } finally { doc.destroy(); }
}

export function restoreUpdate(live: Y.Doc, marker: Uint8Array): Uint8Array | null {
  return prepareNativeHistoryRestore(Y.encodeStateAsUpdate(live), marker).update;
}

export function anchor(session: RestoreTestSession, from: number, to = from, beat = "A", cell: NativeTextTarget["cell"] = "narration") {
  const result = session.commands.anchorText({ beat, cell }, from, to);
  assert.equal(result.kind, "anchored", JSON.stringify(result));
  return result.range;
}

export function written<T extends { readonly kind: string }>(result: T): Extract<T, { kind: "written" }> {
  assert.equal(result.kind, "written", JSON.stringify(result));
  return result as Extract<T, { kind: "written" }>;
}

export function receive(session: RestoreTestSession, update: Uint8Array): void {
  assert(applyNativePeerUpdate(session, update));
}

export function view(session: RestoreTestSession) {
  const document = session.document();
  return {
    document,
    outline: session.historyOutline(),
    rows: document.rows.map(row => session.readRow(row.id)),
    visualDeltas: document.rows.map(row => session.ydoc.getMap<Y.Text>("visuals").get(row.id)?.toDelta() as NativeDeltaItem[] | undefined),
    claims: document.brollShots.map(shot => session.brollClaimState(shot.id)),
    tagGroups: document.productionTags.map(tag => tag?.id && session.tagGroup(tag.id)),
    requiredPictures: session.pictureReferences().required.sort(),
    shotAlternatives: session.shotAlternatives()
  };
}
