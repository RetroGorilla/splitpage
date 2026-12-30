import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import "fake-indexeddb/auto";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import * as Y from "yjs";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import type { NativeLocalStoreOpen } from "../../../../src/adapters/collab/native/local-store.ts";
import type { RetainedSharedScript } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { createNativeShareSnapshot } from "../../../../src/adapters/collab/native/convert.ts";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import type { DocumentRow, ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { cells } from "./helpers.ts";
import { idbResult } from "./indexeddb-fixture.ts";
import { sharedSeed } from "./shared-seed.ts";
import { structureScript } from "./structure-harness.ts";

globalThis.IDBKeyRange = IDBKeyRange;

export const DB_NAME = "splitpage-native-replica-log";
export const REPLICAS = "replicas";
export const STORE_OPTIONS = { actor: "Editor", sanitize: String };
export const STORED = { kind: "stored" };
export const stored = (generation: number) => ({ kind: "stored", generation });
export type OpenReplica = Extract<NativeLocalStoreOpen, { kind: "opened" }>;
export type StoreSession = OpenReplica["session"];

export function fixture() {
  const factory = new IDBFactory();
  return { factory, store: createBrowserNativeLocalStore({ indexedDB: factory, locks: navigator.locks }) };
}

export function seedSession(rows: Record<string, string>) {
  return openNativeSession({ kind: "state", state: documentToFormat4(structureScript(rows), cells) }, STORE_OPTIONS);
}

export function seedOlderSession(rows: Record<string, string>, pictures: Record<string, DocumentRow["imageRef"]> = {}) {
  const script = structureScript(rows);
  for (const row of script.rows) row.imageRef = pictures[row.id] ?? null;
  return openNativeSession({ kind: "state", state: olderState(1, script) }, STORE_OPTIONS);
}

export const OLDER_FORMATS = [1, 2, 3] as const;
export type OlderFormat = typeof OLDER_FORMATS[number];

export function olderState(format: OlderFormat, source: ValidatedDocument): Uint8Array {
  const first = createNativeShareSnapshot(source, { cells, creation: source.docId, at: "2026-11-19T00:00:00.000Z", by: "Writer" });
  if (format === 1) return first;
  const second = convertGalleryHead(first, []).state;
  return format === 2 ? second : convertJoinHead(second).state;
}

export function seedReplica(replica: OpenReplica, rows: Record<string, string> = { A: "start" }): StoreSession {
  assert.ok(replica.seed(sharedSeed(structureScript(rows))));
  return replica.session;
}

export function invitation() {
  const source = seedSession({ A: "Retained narration" });
  try { return { token: randomBytes(32).toString("base64url"), state: source.encodeState() }; }
  finally { source.close(); }
}

export function olderInvitation() {
  const source = seedOlderSession({ A: "Retained narration" });
  try { return { token: randomBytes(32).toString("base64url"), state: source.encodeState() }; }
  finally { source.close(); }
}

export function capture() {
  let replica: OpenReplica | undefined;
  const connect: NonNullable<RetainedSharedScript["connect"]> = copy => {
    replica = copy;
    return () => {};
  };
  return { connect, replica() { assert.ok(replica); return replica; } };
}

export function typeAt(session: StoreSession, offset: number, text: string, beat = "A"): void {
  const anchored = session.commands.anchorText({ beat, cell: "narration" }, offset);
  assert.equal(anchored.kind, "anchored");
  assert.deepEqual(session.commands.typeText(anchored.range, text, {}), { kind: "written" });
}

export async function storedBytes(factory: IDBFactory, name: string): Promise<Uint8Array | undefined> {
  const entries = await storedEntries(factory, name);
  if (entries.length === 0) return;
  const doc = new Y.Doc();
  try {
    doc.transact(() => { for (const entry of entries) Y.applyUpdate(doc, entry.bytes); });
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}

export interface TestReplicaEntry {
  readonly generation: number;
  readonly bytes: Uint8Array;
  readonly checkpoint: boolean;
}

export async function storedEntries(factory: IDBFactory, name: string): Promise<TestReplicaEntry[]> {
  const connection = await idbResult(factory.open(DB_NAME));
  try {
    const range = IDBKeyRange.bound([name, 0], [name, Number.MAX_SAFE_INTEGER]);
    return await idbResult(connection.transaction(REPLICAS).objectStore(REPLICAS).getAll(range)) as TestReplicaEntry[];
  } finally { connection.close(); }
}
