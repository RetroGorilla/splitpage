import assert from "node:assert/strict";
import * as Y from "yjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import type { NativeDeltaItem } from "../../../../src/adapters/collab/native/inline.ts";
import { applyNativePeerUpdate } from "../../../../src/adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { NativeTextTarget } from "../../../../src/adapters/collab/native/text-commands.ts";
import { convertedScript } from "./helpers.ts";
import { BODY_PORTS } from "./record-harness.ts";

export type RestoreTestSession = ReturnType<typeof openNativeSession>;

export function open(state: Uint8Array, client = 1102): RestoreTestSession {
  const session = openNativeSession({ kind: "state", state }, {
    actor: "Editor",
    sanitize: html => BODY_PORTS.sanitize(typeof html === "string" ? html : "")
  });
  session.ydoc.clientID = client;
  return session;
}

export function seed(fields: Record<string, unknown> = {}, client = 1101): Uint8Array {
  const script = convertedScript(migrateRows({
    schema: 2, title: "Before", docId: "restore-fixture", rev: 0,
    rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "x" }, { id: "C", audioText: "charlie" }],
    comments: [], people: [], productionTags: [], brollShots: [], ...fields
  }), client);
  try { return Y.encodeStateAsUpdate(script.doc); } finally { script.doc.destroy(); }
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
