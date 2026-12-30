import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { open as openStored, seed, written } from "../native/restore-harness.ts";
import { startFormat4Document } from "../../../../src/adapters/collab/format4/convert.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { declareHistoryRoots, readHistoryCut } from "../../../../src/adapters/collab/native/history-reader.ts";
import { encodeNativeValue, NATIVE_GALLERY_KEY, nativeGalleryOf } from "../../../../src/adapters/collab/native/values.ts";
import { archivedBeats } from "../../../../src/core/document/archive.ts";
import type { DocumentShape } from "../../../../src/core/document/validated.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";

after(() => { dom.window.close(); });

const picture = (digit: string) => ({ sha256: digit.repeat(64), width: 2, height: 2, mime: "image/png" });
const beat = (id: string, places: boolean) => ({
  id, audioText: "words", imageRef: picture("a"),
  imageLinks: [{ name: "take.mp4", size: 42, ...(places && { location: { kind: "path", path: "D:\\private-shoot\\take.mp4" } }), poster: true }],
  moreImages: [{ imageRef: picture("b"), links: [{ name: "cut.mp4", size: 9, ...(places && { location: { kind: "bundled", name: "beside-script (2).mp4" } }) }] }]
});
const source = (places: boolean) => migrateRows({
  title: "Shared before", docId: "d" + "a".repeat(32), rows: [beat("A", places), { id: "B", audioText: "more" }], archivedBeats: [beat("C", places)]
});
const stored = () => Y.encodeStateAsUpdate(startFormat4Document(source(true), scriptCellOf).doc);
const raw = (state: Uint8Array) => ["private-shoot", "beside-script"].filter(word => Buffer.from(state).includes(word));

function open(t: TestContext, state = stored()) {
  const session = openFormat4LiveSession({ kind: "state", state }, { actor: "Ann", sanitize: String, noticeJournal: true });
  t.after(session.close);
  return session;
}

test("a script shared with places reads without them, in the document, a beat, the outline and a version", t => {
  const state = stored();
  assert.deepEqual(raw(state), ["private-shoot", "beside-script"]);
  const session = open(t, state), plain = open(t, Y.encodeStateAsUpdate(startFormat4Document(source(false), scriptCellOf).doc));

  assert.deepEqual(session.document(), plain.document());
  assert.deepEqual(session.readRow("A"), plain.readRow("A"));
  assert.deepEqual(session.historyOutline(), plain.historyOutline());
  const version = Y.createDocFromSnapshot(session.ydoc, Y.snapshot(session.ydoc));
  t.after(() => { version.destroy(); });
  declareHistoryRoots(version);
  assert.deepEqual(readHistoryCut(version, reader => reader.document()), plain.document());
});

test("opening and reading such a script writes nothing", t => {
  const session = open(t), before = session.encodeState();
  let updates = 0;
  session.ydoc.on("update", () => { updates++; });
  session.document();
  session.historyOutline();
  assert.equal(updates, 0);
  assert.deepEqual(session.encodeState(), before);
  assert.deepEqual(raw(before), ["private-shoot", "beside-script"]);
});

test("a gallery that holds stored places can be changed, and the other links stay", t => {
  const session = open(t);
  const row = session.document().rows[0];
  assert.ok(row);
  const gallery = { ...structuredClone(nativeGalleryOf(row)), imageName: "Wide shot" };
  written(session.commands.setField({ kind: "gallery", id: "A" }, gallery));
  assert.deepEqual(session.document().rows[0], { ...row, imageName: "Wide shot" });
  written(session.commands.undo());
  assert.deepEqual(session.document().rows[0], row);
});

test("Undo of a removed link brings the link back without its place", t => {
  const session = open(t);
  const row = session.document().rows[0];
  assert.ok(row);
  const gallery = structuredClone(nativeGalleryOf(row));
  delete gallery.imageLinks;
  written(session.commands.setField({ kind: "gallery", id: "A" }, gallery));
  assert.equal(session.document().rows[0]?.imageLinks, undefined);
  written(session.commands.undo());
  assert.deepEqual(session.document().rows[0], row);
});

test("a Format 1 script that holds a place shows none", t => {
  const doc = new Y.Doc();
  t.after(() => { doc.destroy(); });
  Y.applyUpdate(doc, seed());
  doc.getMap<Y.Map<unknown>>("beats").get("A")?.set(NATIVE_GALLERY_KEY, encodeNativeValue(nativeGalleryOf(beat("A", true))));
  const state = Y.encodeStateAsUpdate(doc);
  assert.deepEqual(raw(state), ["private-shoot", "beside-script"]);
  const session = openStored(state);
  t.after(session.close);
  assert.deepEqual(raw(Buffer.from(JSON.stringify([session.document(), session.historyOutline()]))), []);
});

test("a solo script keeps its places", t => {
  const document = source(true);
  const session = openFormat4LiveSession({ kind: "document", document, conversion: { cells: scriptCellOf, creation: "solo", at: "2026-12-30T10:00:00.000Z", by: "Ann" } },
    { actor: "Ann", sanitize: String, noticeJournal: true }, () => {});
  t.after(session.close);
  const galleries = (doc: DocumentShape) => [...doc.rows, ...archivedBeats(doc)].map(nativeGalleryOf);
  assert.deepEqual(galleries(session.document()), galleries(document));
  assert.deepEqual(raw(Buffer.from(JSON.stringify(session.document()))), ["private-shoot", "beside-script"]);
});
