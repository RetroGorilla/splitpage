import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { zstdDecompressSync } from "node:zlib";
import { createDocFromSnapshot, decodeSnapshotV2, encodeStateAsUpdate } from "yjs";
import { bootApp, closeApp, until } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { format4ToDocument, startFormat4Document } from "../adapters/collab/format4/convert.ts";
import { createFormat4Session } from "../adapters/collab/format4/session.ts";
import { sharedHistoryHttp } from "../adapters/collab/native/version-http.ts";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { BEATS_MIME, buildBeatPayload } from "../features/clipboard/beat-clip.ts";
import { DB_NAME } from "../../collab-server/storage.ts";
import { open, written } from "../../tests/adapters/collab/native/restore-harness.ts";
import { serverHarness } from "../../tests/adapters/collab/native/server-harness.ts";

globalThis.SPLITPAGE_COLLAB_UI = true;
await bootApp(undefined, { onboarded: true });
after(() => { delete globalThis.SPLITPAGE_COLLAB_UI; closeApp(); });

const LOCAL = ["private-shoot", "beside-script"];
const cover = { name: "take.mp4", size: 42, location: { kind: "path", path: "D:\\private-shoot\\take.mp4" }, poster: true };
const second = { name: "wide.mov", size: 7, location: { kind: "path", path: "D:\\private-shoot\\wide.mov" } };
const beside = { name: "cut.mp4", size: 9, location: { kind: "bundled", name: "beside-script (2).mp4" } };
const picture = digit => ({ sha256: digit.repeat(64), width: 2, height: 2, mime: "image/png" });
const linked = (id, text) => ({ id, audioText: text, visualText: "Look", imageRef: picture("a"), imageLinks: [structuredClone(cover)],
  moreImages: [{ imageRef: picture("b"), links: [structuredClone(second)] }, { imageRef: picture("c"), links: [structuredClone(beside)] }] });
const linksOf = row => [row.imageLinks, ...(row.moreImages ?? []).map(item => item.links)].flat().filter(Boolean);
const bare = [cover, second, beside].map(({ name, size, poster }) => ({ name, size, ...(poster && { poster }) }));

function holds(bytes, words = LOCAL) {
  const found = Buffer.from(bytes);
  return words.filter(word => found.includes(word));
}

function relayTablesHolding(directory, words) {
  using db = new DatabaseSync(join(directory, DB_NAME), { readOnly: true });
  const found = new Set();
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    for (const row of db.prepare(`SELECT * FROM "${name}"`).all()) for (const value of Object.values(row)) {
      if (typeof value !== "string" && !(value instanceof Uint8Array)) continue;
      const bytes = Buffer.from(value);
      const packed = bytes.length > 4 && bytes.readUInt32LE(0) === 0xfd2fb528;
      if (holds(packed ? zstdDecompressSync(bytes) : bytes, words).length) found.add(name);
    }
  }
  return [...found];
}

function copied() {
  const out = buildBeatPayload(currentDocument(), ["r1"]);
  assert.deepEqual(holds(out.json), LOCAL);
  const data = { [BEATS_MIME]: out.json, "text/html": out.html, "text/plain": out.text };
  return { files: [], items: [], types: Object.keys(data), getData: type => data[type] || "" };
}

function pasteOn(target, clip) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: clip });
  target.dispatchEvent(event);
}

for (const view of ["Split", "Writer"]) {
  test(`pasting a solo beat into a shared script in ${view} sends no local place`, async t => {
    openSolo(t, { title: "Source", rows: [linked("r1", "Hello")] });
    const clip = copied();
    openSolo(t, { title: "Shared", rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }] });
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    t.after(() => { writerControls().closeWriter(); return window.__sharedTest.leave(); });
    if (view === "Writer") {
      writerControls().openWriter();
      const point = { kind: "narration", rowId: "r1", offset: 5 };
      document.getElementById("writer-doc").focus();
      writerControls().writerFlowControl().place({ anchor: point, head: point });
      document.dispatchEvent(new window.Event("selectionchange"));
      pasteOn(document.getElementById("writer-doc"), clip);
    } else pasteOn(splitCell("r1"), clip);

    const theirs = () => window.__sharedTest.read().peer.rows.flatMap(linksOf);
    await until(() => theirs().length, undefined, 2000);
    assert.deepEqual(theirs(), bare);
    assert.deepEqual(holds(window.__sharedTest.snapshot()), []);
  });
}

test("a beat put back from a version that holds a local place comes back without it", t => {
  const source = migrateRows({ title: "Old", docId: "d" + "a".repeat(32), rows: [{ id: "A", audioText: "alpha" }, linked("B", "bravo")] });
  const older = open(encodeStateAsUpdate(startFormat4Document(source, scriptCellOf).doc), 11);
  t.after(older.close);
  const saved = structuredClone(older.historyOutline().find(item => "beat" in item && item.beat.id === "B").beat);
  assert.deepEqual(holds(older.encodeState()), LOCAL);
  assert.deepEqual(linksOf(saved.fields), bare);
  linksOf(saved.fields).forEach((link, index) => { link.location = [cover, second, beside][index].location; });
  const plain = migrateRows({ ...source, rows: [{ id: "A", audioText: "alpha" }] });
  const shared = open(encodeStateAsUpdate(startFormat4Document(plain, scriptCellOf).doc), 12);
  t.after(shared.close);

  const { created } = written(shared.commands.putBack(saved));

  assert.deepEqual(linksOf(shared.document().rows.find(row => row.id === created)), bare);
  written(shared.commands.undo());
  written(shared.commands.redo());
  assert.deepEqual(holds(shared.encodeState()), []);
});

test("a new share sends and stores no local place of a linked file, and the open script keeps them", { timeout: 30_000 }, async t => {
  openSolo(t, { title: "Solo", rows: [linked("r1", "Hello"), { id: "r2", audioText: "There" }], archivedBeats: [linked("r3", "Cut")] });
  const kit = serverHarness(t), run = kit.launch();
  const port = await run.port();
  const uploads = [];
  let created;
  useDesktopForTest({
    ...makeFakeDesktopBackend(), isDesktop: true,
    relayOwner: { status: async () => ({ address: "https://relay.example" }) },
    shareScript: {
      async create(id, _hash, bytes) {
        uploads.push(bytes);
        created = await run.createScriptWithCredentials(id, bytes);
        return { kind: "unreachable" };
      },
      abandon: async () => true, complete: async () => true
    }
  });
  t.after(restoreDesktop);
  const before = JSON.stringify(currentDocument());

  assert.equal(appActions.invoke("share-script", "menu").kind, "ran");
  const dialog = document.getElementById("share-script-modal");
  t.after(() => dialog.querySelector("[data-share=close]").click());
  const start = dialog.querySelector("[data-share=start]");
  await until(() => !start.hidden, undefined, 2000);
  start.click();
  await until(() => !start.hidden, undefined, 5000);

  assert.equal(uploads.length, 1);
  assert.equal(JSON.stringify(currentDocument()), before);
  for (const row of [currentDocument().rows[0], currentDocument().archivedBeats[0]]) assert.deepEqual(linksOf(row), [cover, second, beside]);

  const token = created.owner.token;
  const writer = kit.copy(port, { kind: "state", state: uploads[0] }, created.scriptId, token);
  await kit.until(() => writer.relay.status().firstSyncDone || undefined);
  const anchored = writer.session.commands.anchorText({ beat: "r1", cell: "narration" }, 0, 0);
  written(writer.session.commands.typeText(anchored.range, "Now ", {}));
  await kit.until(() => writer.pending() === 0 || undefined);
  const history = sharedHistoryHttp(`http://127.0.0.1:${port}`, created.scriptId, token);
  let cuts = [];
  for (let tries = 0; tries < 100 && !cuts.length; tries++) {
    cuts = (await history.list(t.signal)).cuts.filter(cut => cut.kind !== "legacy");
    if (!cuts.length) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(cuts.length);
  const versions = await Promise.all(cuts.map(async ({ sequence }) => {
    const version = createDocFromSnapshot(writer.session.ydoc, decodeSnapshotV2(await history.read(sequence, t.signal)));
    t.after(() => version.destroy());
    return encodeStateAsUpdate(version);
  }));
  for (const bytes of versions) assert.deepEqual(holds(bytes, ["take.mp4"]), ["take.mp4"]);

  assert.ok(relayTablesHolding(kit.directory, ["take.mp4"]).includes("documents"));
  assert.deepEqual({
    upload: holds(uploads[0]), relay: relayTablesHolding(kit.directory, LOCAL), versions: versions.flatMap(bytes => holds(bytes))
  }, { upload: [], relay: [], versions: [] });
  const sent = format4ToDocument(createFormat4Session(uploads[0]));
  for (const row of [sent.rows[0], sent.archivedBeats[0]]) assert.deepEqual(linksOf(row), bare);
});
