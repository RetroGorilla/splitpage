import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import type * as Y from "yjs";
import { dom } from "../src/test/_dom.mjs";
import { COLLABORATION_SCHEMA } from "../shared/collaboration-schema.ts";
import { PICTURES_IN_USE_FULL } from "../shared/collaboration-transfer.ts";
import { startRelay } from "../collab-server/relay.ts";
import { DB_NAME } from "../collab-server/storage.ts";
import { storedUsedPictures } from "../collab-server/used-pictures.ts";
import { documentToFormat4 } from "../src/adapters/collab/format4/convert.ts";
import { openFormat4LiveSession } from "../src/adapters/collab/format4/live-session.ts";
import { prepareNativeHistoryRestore } from "../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp } from "../src/adapters/collab/native/version-http.ts";
import { migrateRows } from "../src/bootstrap/document-ports.ts";
import { storedImageMarkup } from "../src/core/document/text-policy.ts";
import { cells } from "./adapters/collab/native/helpers.ts";
import { clientSocketFrom } from "./adapters/collab/native/relay-harness.ts";
import { seed, written } from "./adapters/collab/native/restore-harness.ts";

after(() => { dom.window.close(); });

const MB = 1024 * 1024;
const png = Buffer.alloc(24);
Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex").copy(png);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const ref = (sha256: string) => ({ sha256, width: 1, height: 1, mime: "image/png" });
const numbered = (n: number) => n.toString(16).padStart(64, "0");

function picture(mark: number, size = png.length + 1): Buffer {
  const bytes = Buffer.alloc(size);
  png.copy(bytes);
  bytes[24] = mark;
  return bytes;
}

function script(shas: readonly string[], fields: Record<string, unknown> = {}) {
  const state = documentToFormat4(migrateRows({
    schema: 2, title: "Pictures", docId: "limit", rev: 0,
    rows: [{ id: "none", audioText: "none" }, ...shas.map((sha, i) => ({ id: "R" + i, audioText: "beat", imageRef: ref(sha) }))],
    comments: [], people: [], productionTags: [], brollShots: [], ...fields
  }), cells);
  return openFormat4LiveSession({ kind: "state", state }, { actor: "Ann", sanitize: value => String(value) });
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "relay-picture-limit-"));
  const relay = await startRelay({
    SPLITPAGE_DATA_DIR: directory, SPLITPAGE_ALLOWED_ORIGINS: "http://localhost", SPLITPAGE_PORT: "0",
    SPLITPAGE_STORE_DEBOUNCE_MS: "10", SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "20"
  }, "127.0.0.1");
  relay.registerScript("first", "active");
  const { token } = relay.issueInvitation("first", "first", "owner");
  const url = (sha: string) => "http://" + relay.URL + "/api/scripts/first/pictures/" + sha;
  const headers = { authorization: "Bearer " + token, "content-type": "image/png" };
  const clients: { destroy: () => void }[] = [];
  return {
    history: sharedHistoryHttp("http://" + relay.URL, "first", token),
    async put(bytes: Buffer) {
      const response = await fetch(url(hash(bytes)), { method: "PUT", headers, body: new Uint8Array(bytes) });
      return { status: response.status, body: await response.text() };
    },
    get: async (bytes: Buffer) => (await fetch(url(hash(bytes)), { headers })).status,
    record(sha: string, bytes: number) {
      using db = new DatabaseSync(join(directory, DB_NAME));
      db.prepare("INSERT INTO script_pictures VALUES (?, ?, ?, ?)").run("first", sha, bytes, "image/png");
    },
    save(state: Uint8Array) {
      using db = new DatabaseSync(join(directory, DB_NAME));
      db.prepare(`INSERT INTO documents VALUES ('first', ?, 1)
        ON CONFLICT(name) DO UPDATE SET state = excluded.state, version_generation = version_generation + 1`).run(state);
    },
    async connect(document: Y.Doc) {
      const socket = new HocuspocusProviderWebsocket({
        url: "ws://" + relay.URL + "?wire=1&schema=" + COLLABORATION_SCHEMA + "&gallery=4&generation=" + String(document.getMap("meta").get("generation")),
        WebSocketPolyfill: clientSocketFrom("http://localhost")
      });
      const provider = new HocuspocusProvider({ websocketProvider: socket, name: "first", token, document });
      provider.attach();
      clients.push(provider, socket);
      const sent = async () => { while (!provider.synced || provider.hasUnsyncedChanges) await delay(5); };
      await sent();
      return sent;
    },
    async [Symbol.asyncDispose]() {
      for (const client of clients) client.destroy();
      await relay.destroy();
      await rm(directory, { recursive: true });
    }
  };
}

const full = { status: 413, body: PICTURES_IN_USE_FULL };
const added = { status: 201, body: "" };

test("a full script takes a new picture once pictures are removed, and restoring them keeps every picture", async t => {
  await using f = await fixture();
  const kept = picture(1), next = picture(2);
  const s = script([hash(kept), numbered(1), numbered(2)]);
  t.after(s.close);
  f.save(s.encodeState());
  const sent = await f.connect(s.ydoc);
  assert.deepEqual(await f.put(kept), added);
  f.record(numbered(1), 100 * MB);
  f.record(numbered(2), 100 * MB - kept.length);
  assert.deepEqual(await f.put(next), full);
  assert.equal(await f.get(next), 404);

  written(s.commands.setField({ kind: "gallery", id: "R1" }, { imageRef: null }));
  await sent();
  assert.deepEqual(await f.put(next), added);

  written(s.commands.removeRows(["R0"]));
  await sent();
  assert.equal(await f.get(kept), 200);
  written(s.commands.undo());
  written(s.commands.undo());
  await sent();
  assert.deepEqual(s.pictureReferences().required.sort(), [hash(kept), numbered(1), numbered(2)].sort());
  assert.equal(await f.get(kept), 200);
  assert.deepEqual(await f.put(kept), { status: 204, body: "" });
  assert.deepEqual(await f.put(picture(3)), full);
});

test("restoring a version brings back a removed picture that made room for another", { timeout: 20_000 }, async t => {
  await using f = await fixture();
  const removed = picture(1), next = picture(2);
  const s = script([hash(removed), numbered(1)]);
  t.after(s.close);
  f.save(s.encodeState());
  const sent = await f.connect(s.ydoc);
  assert.deepEqual(await f.put(removed), added);
  f.record(numbered(1), 200 * MB - removed.length);
  assert.deepEqual(await f.put(next), full);
  written(s.commands.setField({ kind: "gallery", id: "R0" }, { imageRef: null }));
  await sent();
  assert.deepEqual(await f.put(next), added);
  let cuts = (await f.history.list(t.signal)).cuts;
  while (cuts.length < 2) {
    await delay(20, undefined, { signal: t.signal });
    cuts = (await f.history.list(t.signal)).cuts;
  }
  const first = Math.min(...cuts.map(cut => "sequence" in cut ? cut.sequence : Infinity));
  const proposal = prepareNativeHistoryRestore(s.encodeState(), await f.history.read(first, t.signal));
  assert.ok(proposal.update);
  assert.equal(await f.history.restore(first, proposal, "Ann", t.signal), "restored");
  while (!s.pictureReferences().required.includes(hash(removed))) await delay(5, undefined, { signal: t.signal });
  assert.equal(await f.get(removed), 200);
  assert.deepEqual(await f.put(picture(3)), full);
});

test("a script nobody has open is counted from its stored document", async t => {
  await using f = await fixture();
  const s = script([numbered(1), numbered(2)]);
  t.after(s.close);
  f.record(numbered(1), 150 * MB);
  f.record(numbered(2), 50 * MB);
  for (const expected of [full, added]) {
    f.save(s.encodeState());
    assert.deepEqual(await f.put(picture(1)), expected);
    if (expected === full) written(s.commands.setField({ kind: "gallery", id: "R1" }, { imageRef: null }));
  }
});

test("a verified repair counts the replacement length once and cannot exceed the in-use limit", async t => {
  const bytes = picture(1);
  const s = script([hash(bytes), numbered(1)]);
  t.after(s.close);
  for (const extra of [1, 0]) {
    await using f = await fixture();
    f.save(s.encodeState());
    f.record(hash(bytes), bytes.length - 1);
    f.record(numbered(1), 200 * MB - bytes.length + extra);
    f.record(numbered(2), MB);
    assert.deepEqual(await f.put(bytes), extra ? full : { status: 204, body: "" });
    assert.deepEqual(await f.put(picture(2)), full);
  }
});

test("a picture used twice counts once, and a picture larger than the room left is refused", async t => {
  await using f = await fixture();
  const s = script([numbered(1), numbered(1)]);
  t.after(s.close);
  f.save(s.encodeState());
  f.record(numbered(1), 199 * MB);
  f.record(numbered(2), 50 * MB);
  assert.deepEqual(await f.put(picture(1, MB + 1)), full);
  assert.deepEqual(await f.put(picture(1, MB)), added);
});

test("everything stored for a script has a higher limit, which removing pictures does not lift", async t => {
  await using f = await fixture();
  const s = script([]);
  t.after(s.close);
  f.save(s.encodeState());
  assert.deepEqual([...storedUsedPictures(s.encodeState()) ?? ["none read"]], []);
  f.record(numbered(1), 1024 * MB - 2 * picture(1).length);
  assert.deepEqual(await f.put(picture(1)), added);
  assert.deepEqual(await f.put(picture(2)), added);
  assert.deepEqual(await f.put(picture(3)), { status: 413, body: "" });
  assert.deepEqual(await f.put(picture(1)), { status: 204, body: "" });
});

for (const older of [false, true]) {
  test(older ? "an older script format counts every stored picture" : "a script with no document counts every stored picture", async () => {
    await using f = await fixture();
    if (older) f.save(seed());
    f.record(numbered(1), 200 * MB - png.length);
    assert.deepEqual(await f.put(picture(1)), { status: 413, body: "" });
    assert.deepEqual(await f.put(png), added);
  });
}

test("the relay counts the pictures the app requires, in every place a script can hold one", t => {
  const at = "2026-11-19T00:00:00.000Z", marks = [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 0.5, 1, 0.5] }];
  const image = (n: number) => storedImageMarkup(ref(numbered(n)));
  const s = script([], {
    rows: [
      { id: "A", audioText: "words " + image(1), visualText: image(2), imageRef: ref(numbered(3)),
        imageAnnotation: { imageRef: ref(numbered(4)), marks },
        moreImages: [{ imageRef: ref(numbered(5)), annotation: { imageRef: ref(numbered(6)), marks } }] },
      { id: "B", audioText: "b", imageRef: ref(numbered(7)) },
      { id: "C", audioText: "c", imageRef: ref(numbered(8)) }
    ],
    archivedBeats: [{ id: "D", audioText: "d", imageRef: ref(numbered(9)), archivePosition: { after: "C" } }],
    comments: [
      { id: "c1", rowId: "B", field: "audioText", body: "see " + image(10), author: "Ann", createdAt: at,
        replies: [{ id: "r1", body: "or " + image(11), author: "Bo", createdAt: at }] },
      { id: "c2", rowId: "B", field: "visualImage", kind: "conflict", imageValue: ref(numbered(12)), author: "Ann", createdAt: at, replies: [] }
    ],
    packaging: { thumbnails: [{ id: "T1", imageRef: ref(numbered(13)), name: "", note: "", layers: {} }], titles: [], pairs: [] }
  });
  t.after(s.close);
  const c = s.commands, gone = new Set<string>();
  function same(...removed: number[]) {
    for (const n of removed) gone.add(numbered(n));
    const expected = Array.from({ length: 13 }, (_, i) => numbered(i + 1)).filter(sha => !gone.has(sha));
    assert.deepEqual(s.pictureReferences().required.sort(), expected);
    assert.deepEqual([...storedUsedPictures(s.encodeState()) ?? []].sort(), expected);
  }
  same();
  written(c.removeRows(["C"]));
  same(8);
  written(c.setField({ kind: "beat", id: "B", field: "beatArchived" }, true));
  same();
  written(c.changePackaging({ kind: "removeThumbnail", id: "T1" }));
  same(13);
  written(c.removeComment({ comment: "c1" }));
  same(10, 11);
  written(c.setField({ kind: "gallery", id: "A" }, { imageRef: ref(numbered(3)) }));
  same(4, 5, 6);
  written(c.undo());
  for (const n of [4, 5, 6]) gone.delete(numbered(n));
  same();
  const visual = s.ydoc.getMap<Y.Text>("visuals").get("A");
  assert.ok(visual);
  visual.insertEmbed(0, { img: JSON.stringify(ref(numbered(8))) });
  gone.delete(numbered(8));
  same();
  visual.delete(0, 1);
  same(8);
});
