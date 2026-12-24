import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { HocuspocusProvider, HocuspocusProviderWebsocket, MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarString, readVarUint } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import { readSyncMessage, writeUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import { readNativeGallery } from "../../../../src/adapters/collab/native/gallery.ts";
import { NativeScriptReader } from "../../../../src/adapters/collab/native/reader.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { nativeFieldKey } from "../../../../src/adapters/collab/native/values.ts";
import type { NativeSessionChange, NativeSessionSource } from "../../../../src/adapters/collab/native/editing-session.ts";
import { createRichText } from "../../../../src/adapters/richtext/richtext.ts";
import { scenesInOrder } from "../../../../src/core/document/scenes.ts";
import { cellLength } from "../../../../src/core/text/runs.ts";
import { arrangePackets, cells } from "./helpers.ts";
import { AT, beatField, commentInput, replyInput } from "./record-harness.ts";
import { structureScript } from "./structure-harness.ts";

type Session = ReturnType<typeof openNativeSession>;

const conversion = { cells, creation: "seed", at: AT, by: "Alice" };
const ids = { id: (prefix: string) => prefix + "-test", docId: () => "test" };
const images = { known: () => null, fromDataUrl: () => null };
const status = beatField("A", "status");
const WRITTEN = { kind: "written" };
const UNCHANGED = { kind: "unchanged" };
const narration = { beat: "A", cell: "narration" } as const;
const visual = { ...narration, cell: "visual" } as const;

function open(source: NativeSessionSource, actor = "Alice", Parser = DOMParser): Session {
  const { sanitize } = createRichText({ DOMParser: Parser, images, ids });
  return openNativeSession(source, { actor, sanitize });
}

function fromDocument(rows: Record<string, string> = { A: "a", B: "b", C: "c" }, Parser = DOMParser): Session {
  return open({ kind: "document", document: structureScript(rows), conversion }, "Alice", Parser);
}

test("a gallery written on main reopens both thumbnails and all 21 links in a stored session", () => {
  const bytes = Buffer.from(readFileSync(new URL("./gallery-main-0322ae67.b64", import.meta.url), "utf8"), "base64");
  const session = open({ kind: "stored-script", state: bytes });
  try {
    assert.equal(session.isStoredScript(), true);
    const row = session.document().rows[0];
    const image = (c: string) => ({ sha256: c.repeat(64), width: 1, height: 1, mime: "image/png" });
    assert.deepEqual(row?.imageRef, image("a"));
    assert.deepEqual(row?.moreImages, [{ imageRef: image("b") }]);
    assert.deepEqual(row?.imageLinks, [{ href: "https://example.test/watch?t=10", poster: true },
      ...Array.from({ length: 20 }, (_, i) => ({ href: "https://example.test/" + i }))]);
  } finally { session.close(); }
});

test("a gallery written by the add-limit release preserves 210 links and both annotations through shared replay", t => {
  const bytes = gunzipSync(Buffer.from(readFileSync(new URL("./gallery-limits-b5d4be750.b64", import.meta.url), "utf8"), "base64"));
  const session = open({ kind: "stored-script", state: bytes });
  const peer = open({ kind: "state", state: bytes }, "Bob");
  t.after(session.close);
  t.after(peer.close);
  const image = (c: string) => ({ sha256: c.repeat(64), width: 1, height: 1, mime: "image/png" });
  const annotation = (c: string, text: string) => ({ imageRef: image(c),
    marks: [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text }] });
  const poster = { href: "https://x.test/watch?t=10", poster: true };
  const links = [poster, ...Array.from({ length: 209 }, (_, i) => ({ href: "https://x.test/" + i }))];
  const second = { imageRef: image("b"), annotation: annotation("d", "Second") };
  const assertGallery = (copy: Session) => {
    const row = copy.document().rows[0];
    assert.equal(row?.id, "A");
    assert.deepEqual(row?.imageRef, image("a"));
    assert.deepEqual(row?.imageAnnotation, annotation("c", "First"));
    assert.deepEqual(row?.imageLinks, links);
    assert.deepEqual(row?.moreImages, [second]);
  };
  assert.equal(session.isStoredScript(), true);
  assertGallery(session);
  assertGallery(peer);

  unchanged(session, () => session.commands.setField(beatField("A", "imageLinks"), [...links, { href: "https://x.test/extra" }]),
    { kind: "refused", reason: "value" });
  const before = session.encodeState();
  assert.equal(session.commands.joinRow("B", "A", " ").kind, "refused");
  assert.deepEqual(session.encodeState(), before);

  assert.deepEqual(session.commands.setField(status, "ready"), WRITTEN);
  Y.applyUpdate(peer.ydoc, Y.encodeStateAsUpdate(session.ydoc, Y.encodeStateVector(peer.ydoc)), "peer");
  assert.equal(peer.document().rows[0]?.status, "ready");
  assertGallery(peer);
  const reopened = open({ kind: "stored-script", state: peer.encodeState() }, "Bob");
  t.after(reopened.close);
  assertGallery(reopened);

  const stored = session.ydoc.getMap<Y.Map<unknown>>("beats").get("A")?.get("gallery");
  assert.equal(typeof stored, "string");
  const legacy = JSON.parse(String(stored));
  assert.ok(legacy && typeof legacy === "object" && !Array.isArray(legacy));
  const tile = { ...second, links: [poster] };
  for (const malformed of [
    { ...tile, imageRef: { ...tile.imageRef, width: -1 } },
    { ...tile, annotation: { ...tile.annotation, marks: [{ kind: "invalid" }] } },
    { ...tile, imageRef: image("a") },
    { ...tile, links: [poster, { size: 1, name: "notes.pdf" }] }
  ]) {
    assert.equal(readNativeGallery(JSON.stringify({ ...legacy, moreImages: [malformed] })), null);
  }
});

function anchor(session: Session, from: number, to = from, target: Parameters<Session["commands"]["anchorText"]>[0] = narration) {
  const result = session.commands.anchorText(target, from, to);
  assert(result.kind === "anchored", JSON.stringify(result));
  return result.range;
}

function type(session: Session, at: number, text: string, target: Parameters<typeof anchor>[3] = narration): void {
  assert.deepEqual(session.commands.typeText(anchor(session, at, at, target), text, {}), WRITTEN);
}

function unchanged(session: Session, run: () => unknown, expected: unknown): void {
  const before = session.encodeState();
  assert.deepEqual(run(), expected);
  assert.deepEqual(session.encodeState(), before);
}

function written(result: { kind: string }): void {
  assert.equal(result.kind, "written");
}

for (const batch of [false, true]) test(`${batch ? "Replace all" : "Deleting"} beside a folded B-roll label keeps the other creator's embed for undo`, t => {
  const seed = fromDocument();
  t.after(seed.close);
  type(seed, 0, "B-roll: Desk", visual);
  const state = seed.encodeState();
  const left = open({ kind: "state", state }), right = open({ kind: "state", state }, "Bob");
  t.after(left.close);
  t.after(right.close);
  left.ydoc.clientID = 20;
  right.ydoc.clientID = 30;
  written(left.commands.closeBroll("A"));
  written(right.commands.closeBroll("A"));
  const first = left.document().brollShots[0]?.id, second = right.document().brollShots[0]?.id;
  assert.ok(first && second && first < second);
  Y.applyUpdate(left.ydoc, right.encodeState(), "peer");
  Y.applyUpdate(right.ydoc, left.encodeState(), "peer");
  assert.equal(left.document().brollShots[0]?.id, first);
  written(batch ? right.commands.replaceAll([{ row: "A", cell: "visual", start: 1, end: 2 }], "")
    : right.commands.deleteText(anchor(right, 1, 2, visual)));
  Y.applyUpdate(left.ydoc, right.encodeState(), "peer");
  written(left.commands.undo());
  Y.applyUpdate(right.ydoc, left.encodeState(), "peer");
  assert.deepEqual(left.document(), right.document());
  assert.equal(left.document().brollShots[0]?.id, second);
  assert.match(left.document().rows[0]?.visualText ?? "", new RegExp(`data-broll-id="${second}"`));
  assert.match(left.document().rows[0]?.visualText ?? "", /Desk$/);
});

test("undoing a folded close keeps hand-added props on the surviving claim", t => {
  const seed = fromDocument();
  t.after(seed.close);
  type(seed, 0, "B-roll: Desk", visual);
  const state = seed.encodeState();
  const left = open({ kind: "state", state }), right = open({ kind: "state", state }, "Bob");
  t.after(left.close);
  t.after(right.close);
  left.ydoc.clientID = 20;
  right.ydoc.clientID = 30;
  written(left.commands.closeBroll("A"));
  written(right.commands.closeBroll("A"));
  const second = right.document().brollShots[0]?.id;
  Y.applyUpdate(left.ydoc, right.encodeState(), "peer");
  Y.applyUpdate(right.ydoc, left.encodeState(), "peer");
  const shown = right.document().brollShots[0]?.id;
  assert.ok(shown && shown !== second);
  written(right.commands.changeRegistry({ kind: "addProp", id: shown, prop: "Lamp" }));
  const props = right.document().brollShots[0]?.props;
  assert.deepEqual(props?.map(prop => prop?.name?.toLowerCase()), ["lamp"]);
  Y.applyUpdate(left.ydoc, right.encodeState(), "peer");
  written(left.commands.undo());
  Y.applyUpdate(right.ydoc, left.encodeState(), "peer");
  assert.deepEqual(left.document(), right.document());
  assert.equal(left.document().brollShots[0]?.id, second);
  assert.deepEqual(left.document().brollShots[0]?.props, props);
});

function offlineBroll(t: TestContext, line: string) {
  const seed = fromDocument();
  t.after(seed.close);
  type(seed, 0, line, visual);
  const state = seed.encodeState();
  const first = open({ kind: "state", state }), second = open({ kind: "state", state }, "Bob");
  t.after(first.close);
  t.after(second.close);
  first.ydoc.clientID = 20;
  second.ydoc.clientID = 30;
  const sync = () => {
    Y.applyUpdate(first.ydoc, second.encodeState(), "peer");
    Y.applyUpdate(second.ydoc, first.encodeState(), "peer");
    assert.deepEqual(first.document(), second.document());
  };
  return { first, second, sync };
}

test("closing an inline B-roll marker preserves the prefix across shared Undo and Redo", t => {
  const { first, second, sync } = offlineBroll(t, "VFX rain / B-roll:Desk");
  written(first.commands.closeBroll("A"));
  sync();
  const closed = first.document();
  assert.deepEqual(second.document(), closed);
  assert.deepEqual(closed.brollShots.map(shot => shot.name), ["Desk"]);
  assert.match(closed.rows[0]?.visualText ?? "", /^VFX rain \/ <span class="broll-key"[^>]*>B-roll:<\/span> Desk$/);
  written(first.commands.undo());
  assert.equal(first.document().rows[0]?.visualText, "VFX rain / B-roll:Desk");
  written(first.commands.redo());
  sync();
  assert.deepEqual(first.document(), closed);
  assert.deepEqual(second.document(), closed);
});

test("renaming a shared shot publishes one update and keeps a concurrent prefix and note through undo", t => {
  const { first, second, sync } = offlineBroll(t, "VFX / B-roll:Desk\nAt dawn");
  written(first.commands.closeBroll("A"));
  sync();
  const id = first.document().brollShots[0]?.id;
  assert.ok(id);
  written(first.commands.replaceText(anchor(first, 12, 12, visual), [
    { atom: "video", href: "https://youtu.be/abc", host: "youtu.be", text: "", marks: {} }
  ]));
  sync();
  const before = first.document().rows[0]?.visualText;
  assert.ok(before);
  assert.match(before, /Desk<a class="video-embed-card"/);
  type(second, 0, "Rain ", visual);
  written(second.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Keep" } }));
  const updates: Uint8Array[] = [];
  first.ydoc.on("update", update => updates.push(update));
  written(first.commands.changeRegistry({ kind: "renameScriptShot", rowId: "A", id, previous: "Desk", name: "Lamp" }));
  assert.equal(updates.length, 1);
  const check = (name: string) => {
    sync();
    assert.equal(second.document().rows[0]?.visualText, "Rain " + before.replace("Desk", name));
    assert.deepEqual(second.document().brollShots.map(shot => [shot.id, shot.name, shot.notes]), [[id, name, "Keep"]]);
  };
  check("Lamp");
  written(first.commands.undo());
  check("Desk");
  written(first.commands.redo());
  check("Lamp");
});

for (const gap of ["", " "]) test("renaming a concurrently keyed shot keeps both creators' keys for undo with gap " + JSON.stringify(gap), t => {
  const { first, second, sync } = offlineBroll(t, "B-roll:" + gap + "Desk");
  for (const copy of [first, second]) written(copy.commands.closeBroll("A"));
  sync();
  const id = first.document().brollShots[0]?.id;
  assert.ok(id);
  const before = first.document();
  written(first.commands.changeRegistry({ kind: "renameScriptShot", rowId: "A", id, previous: "Desk", name: "Lamp" }));
  sync();
  assert.equal(second.document().rows[0]?.visualText, before.rows[0]?.visualText?.replace("Desk", "Lamp"));
  assert.deepEqual(second.document().brollShots.map(shot => [shot.id, shot.name]), [[id, "Lamp"]]);
  written(first.commands.undo());
  sync();
  assert.deepEqual(second.document(), before);
  written(second.commands.undo());
  sync();
  assert.equal(first.document().rows[0]?.visualText?.match(/data-broll-id/g)?.length, 1);
  assert.deepEqual(first.document().brollShots.map(shot => shot.name), ["Desk"]);
});

test("closing shared B-roll publishes the marker, label and shot in one update", t => {
  const { first, second } = offlineBroll(t, "B-roll:Desk\nB-roll: ");
  const updates: Uint8Array[] = [];
  let transactions = 0;
  first.ydoc.on("update", update => updates.push(update));
  first.ydoc.on("afterTransaction", () => { transactions++; });
  written(first.commands.closeBroll("A"));
  assert.equal(updates.length, 1);
  assert.equal(transactions, 1);
  const update = updates[0];
  assert.ok(update);
  Y.applyUpdate(second.ydoc, update, "peer");
  assert.deepEqual(second.document(), first.document());
  assert.deepEqual(second.document().brollShots.map(shot => shot.name), ["Desk"]);
  assert.equal(second.document().rows[0]?.visualText?.match(/class="broll-key"/g)?.length, 2);
  const closed = first.document();
  written(first.commands.undo());
  assert.equal(first.document().rows[0]?.visualText, "B-roll:Desk<br>B-roll: ");
  written(first.commands.redo());
  assert.deepEqual(first.document(), closed);
});

test("a deleted shared close cannot hide a stored surviving shot behind a derived shot", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll: Desk");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  const deleted = first.document().brollShots[0]?.id, id = second.document().brollShots[0]?.id;
  assert.ok(deleted && id);
  written(first.commands.changeRegistry({ kind: "remove", collection: "shots", ids: [deleted] }));
  written(second.commands.typeText(anchor(second, 2, 6, visual), "Lamp", {}));
  sync();
  assert.deepEqual(first.document().brollShots.map(shot => shot.id), [id]);
  assert.match(first.document().rows[0]?.visualText ?? "", new RegExp(`data-broll-id="${id}"`));
  written(first.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Keep this note" } }));
  sync();
  assert.equal(second.document().brollShots[0]?.notes, "Keep this note");
});

for (const line of ["B-roll: Desk", "B-roll:Desk"]) for (const offset of [0, 1, 2]) {
  test(`Visual split at ${offset} keeps one label after concurrent closes of ${line}`, t => {
    const { first, second, sync } = offlineBroll(t, line);
    for (const copy of [first, second]) written(copy.commands.closeBroll("A"));
    sync();
    const before = first.document(), visual = before.rows[0]?.visualText;
    assert.ok(visual);
    const key = visual.slice(0, visual.indexOf("</span>") + 7);
    assert.equal(visual, key + " Desk");
    written(first.commands.splitVisual("A", visual, offset, offset));
    sync();
    const after = first.document();
    assert.deepEqual(after.rows.slice(0, 2).map(row => row.visualText),
      offset === 0 ? ["", visual] : offset === 1 ? [key, " Desk"] : [key + " ", "Desk"]);
    assert.deepEqual(after.brollShots, before.brollShots);
    written(first.commands.undo());
    sync();
    assert.deepEqual(first.document(), before);
    written(first.commands.redo());
    sync();
    assert.deepEqual(first.document(), after);
  });
}

for (const line of ["B-roll: Desk", "B-roll:Desk"]) for (const end of [1, 2]) {
  test(`a Visual split deleting the folded label of ${line} through ${end} does not expose the peer label`, t => {
    const { first, second, sync } = offlineBroll(t, line);
    for (const copy of [first, second]) written(copy.commands.closeBroll("A"));
    sync();
    const before = first.document(), visual = before.rows[0]?.visualText;
    assert.ok(visual);
    written(first.commands.splitVisual("A", visual, 0, end));
    sync();
    const after = first.document();
    assert.deepEqual(after.rows.slice(0, 2).map(row => row.visualText), ["", end === 1 ? " Desk" : "Desk"]);
    written(first.commands.undo());
    sync();
    assert.deepEqual(first.document(), before);
    written(first.commands.redo());
    sync();
    assert.deepEqual(first.document(), after);
  });
}

test("a named close wins over an empty close and keeps a same-name list shot separate", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll: ");
  const list = first.commands.changeRegistry({ kind: "create", collection: "shots", fields: { name: "Desk" } });
  assert.ok("created" in list);
  written(first.commands.closeBroll("A"));
  type(second, 8, "Desk", visual);
  written(second.commands.closeBroll("A"));
  const id = second.document().brollShots[0]?.id;
  assert.ok(id);
  sync();
  assert.match(first.document().rows[0]?.visualText ?? "", new RegExp(`data-broll-id="${id}"`));
  assert.deepEqual(first.document().brollShots.map(shot => shot.id).sort(), [list.created, id].sort());
});

test("concurrent B-roll closes project one separator before the shot name", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll:Desk");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  sync();
  assert.match(first.document().rows[0]?.visualText ?? "", /<\/span> Desk$/);
});

test("undoing and reclosing an offline B-roll line reuses its shared marker", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll: Desk");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  const id = second.document().brollShots[0]?.id;
  assert.ok(id);
  written(second.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Keep the note" } }));
  written(first.commands.undo());
  assert.equal(first.document().rows[0]?.visualText, "B-roll: Desk");
  written(first.commands.closeBroll("A"));
  sync();
  assert.equal(first.document().brollShots.length, 1);
  assert.equal(first.document().rows[0]?.visualText?.match(/class="broll-key"/g)?.length, 1);
  const shot = first.document().brollShots[0];
  assert.ok(shot && (shot.notes === "Keep the note" || first.shotAlternatives()?.get(shot.id)?.some(edit => edit.value === "Keep the note")));
});

test("a fresh replica can reclose an undone marker while a third copy changes the shot name", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll: Desk");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  const editor = open({ kind: "state", state: second.encodeState() }, "Editor");
  t.after(editor.close);
  written(editor.commands.typeText(anchor(editor, 2, 6, visual), "Lamp", {}));
  written(first.commands.undo());
  const reopened = open({ kind: "state", state: first.encodeState() }, "Reopened");
  t.after(reopened.close);
  written(reopened.commands.closeBroll("A"));
  Y.applyUpdate(first.ydoc, reopened.encodeState(), "peer");
  Y.applyUpdate(second.ydoc, editor.encodeState(), "peer");
  sync();
  assert.equal(first.document().brollShots.length, 1);
  assert.match(first.document().rows[0]?.visualText ?? "", /Lamp$/);
  assert.equal(first.document().rows[0]?.visualText?.match(/class="broll-key"/g)?.length, 1);
});

test("repairing an unkeyed line reserves stored claims and gives fresh readers the same alternatives", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll: Desk\nOriginal description");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  const id = second.document().brollShots[0]?.id;
  assert.ok(id);
  written(second.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Wide" } }));
  const unrelated = first.commands.changeRegistry({ kind: "create", collection: "shots", fields: { name: "Unrelated" } });
  assert.ok("created" in unrelated);
  written(first.commands.changeRegistry({ kind: "remove", collection: "shots", ids: [unrelated.created] }));
  sync();
  type(first, 0, "B-roll: Desk\nDifferent description", { beat: "B", cell: "visual" });
  sync();
  const fresh = open({ kind: "state", state: first.encodeState() });
  t.after(fresh.close);
  assert.deepEqual(first.shotAlternatives(), fresh.shotAlternatives());
  assert.deepEqual(first.document(), fresh.document());
  assert.equal(first.document().brollShots[0]?.desc, "Original description");
  assert.equal(first.shotAlternatives()?.size, 1);
});

test("ordinary prose edits reuse close topology and alternatives after an unrelated shot deletion", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll: Desk");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  const id = second.document().brollShots[0]?.id;
  assert.ok(id);
  written(second.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Wide" } }));
  const unrelated = first.commands.changeRegistry({ kind: "create", collection: "shots", fields: { name: "Unrelated" } });
  assert.ok("created" in unrelated);
  written(first.commands.changeRegistry({ kind: "remove", collection: "shots", ids: [unrelated.created] }));
  sync();
  const alternatives = first.shotAlternatives();
  assert.equal(alternatives?.size, 1);
  const cell = first.ydoc.getMap<Y.Text>("visuals").get("A");
  assert.ok(cell);
  let reads = 0;
  for (const { insert } of cell.toDelta() as { insert: unknown }[]) {
    if (!insert || typeof insert !== "object" || !("brollSource" in insert)) continue;
    const source = insert.brollSource;
    Object.defineProperty(insert, "brollSource", { enumerable: true, get: () => { reads++; return source; } });
  }
  const delta = t.mock.method(cell, "toDelta");
  type(first, 6, "s", visual);
  assert.match(first.document().rows[0]?.visualText ?? "", /Desks$/);
  assert.equal(first.shotAlternatives(), alternatives);
  assert.equal(delta.mock.callCount(), 1);
  assert.equal(reads, 0);
});

function labelVisual(session: Session, from: number, words: string, cat = "prop" as const) {
  return session.commands.labelVisual(anchor(session, from, from + words.length, visual), { cat, name: words, words });
}

test("a Prop tag applies beside concurrently closed B-roll labels as it does beside one", t => {
  const single = offlineBroll(t, "B-roll: Desk\nCamera");
  written(single.first.commands.closeBroll("A"));
  single.sync();
  const plain = single.first.document().rows[0]?.visualText ?? "";
  written(labelVisual(single.first, 7, "Camera"));
  const tagged = single.first.document().rows[0]?.visualText ?? "", kept = plain.slice(0, -"Camera".length);
  assert.ok(plain.endsWith("Camera") && tagged.startsWith(kept) && tagged !== plain);
  const { first, second, sync } = offlineBroll(t, "B-roll: Desk\nCamera");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  sync();
  const before = first.document().rows[0]?.visualText ?? "";
  assert.equal(before.match(/class="broll-key"/g)?.length, 1);
  written(labelVisual(first, 7, "Camera"));
  sync();
  assert.equal(first.document().rows[0]?.visualText, before.slice(0, -"Camera".length) + tagged.slice(kept.length));
  const names = (document: ReturnType<Session["document"]>) => document.productionTags.map(tag => [tag?.cat, tag?.name]);
  assert.deepEqual(names(first.document()), names(single.first.document()));
});

test("a Prop tag refuses only where a hidden unit falls inside or at the edge of its range", t => {
  const hidden = String.fromCharCode(7);
  for (const [at, expected] of [[3, "refused"], [0, "refused"], [6, "refused"], [11, "written"]] as const) {
    const session = fromDocument();
    t.after(session.close);
    type(session, 0, "Camera here", visual);
    session.ydoc.getMap<Y.Text>("visuals").get("A")?.insert(at, hidden);
    const before = session.encodeState();
    assert.equal(labelVisual(session, 0, "Camera").kind, expected, `hidden unit at ${at}`);
    if (expected === "refused") assert.deepEqual(session.encodeState(), before);
    else assert.match(session.document().rows[0]?.visualText ?? "", /data-tag-name="Camera"[^>]*>Camera<\/span> here$/);
  }
});

test("a copied visual delta keeps the other writer's B-roll label folded", t => {
  const { first, second, sync } = offlineBroll(t, "B-roll: Desk");
  for (const replica of [first, second]) written(replica.commands.closeBroll("A"));
  sync();
  const expected = first.document().rows[0]?.visualText;
  assert.equal(expected?.match(/class="broll-key"/g)?.length, 1);
  const read = NativeScriptReader.prototype.visualItems;
  t.mock.method(NativeScriptReader.prototype, "visualItems", function (this: NativeScriptReader, beat: string) {
    return [...read.call(this, beat)];
  });
  const copied = open({ kind: "state", state: first.encodeState() });
  t.after(copied.close);
  assert.equal(copied.document().rows[0]?.visualText, expected);
});

test("a Prop tag refuses when a peer puts a hidden unit directly left of its anchored range", t => {
  const hidden = String.fromCharCode(7);
  const session = fromDocument();
  t.after(session.close);
  type(session, 0, "Say Camera here", visual);
  const range = anchor(session, 4, 10, visual), peer = open({ kind: "state", state: session.encodeState() }, "Bob");
  t.after(peer.close);
  peer.ydoc.getMap<Y.Text>("visuals").get("A")?.insert(4, hidden);
  Y.applyUpdate(session.ydoc, peer.encodeState(), "peer");
  const before = session.encodeState();
  assert.equal(session.commands.labelVisual(range, { cat: "prop", name: "Camera", words: "Camera" }).kind, "refused");
  assert.deepEqual(session.encodeState(), before);
});

function tagNamed(session: Session, name: string) {
  const tag = session.document().productionTags.find(entry => entry?.name === name);
  const record = tag?.id ? session.ydoc.getMap<Y.Map<unknown>>("tags").get(tag.id) : undefined;
  return tag && { ...tag, rank: record?.get("rank") };
}

test("undoing a rename and then the note edit that created a tag keeps the entry, its name and rank on every copy", t => {
  const { first, second, sync } = offlineBroll(t, "Camera");
  written(first.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "prop", name: "Lens" } }));
  const plain = tagNamed(first, "Lens");
  written(first.commands.changeRegistry({ kind: "updateTags", tags: [{ cat: "prop", name: "Camera" }], fields: { notes: "Pack" } }));
  const created = tagNamed(first, "Camera");
  assert.ok(created?.id && created.notes === "Pack");
  sync();
  written(first.commands.changeRegistry({ kind: "set", collection: "tags", ids: [created.id], fields: { name: "Tripod" } }));
  sync();
  assert.equal(tagNamed(second, "Tripod")?.id, created.id);
  written(first.commands.undo());
  sync();
  for (const copy of [first, second]) assert.deepEqual(tagNamed(copy, "Camera"), created);
  written(first.commands.undo());
  sync();
  for (const copy of [first, second]) assert.deepEqual(tagNamed(copy, "Camera"), { ...created, notes: plain?.notes });
});

test("undoing a move and then the tag application that created the entry keeps its name and rank on every copy", t => {
  const { first, second, sync } = offlineBroll(t, "Camera");
  const before = first.document();
  written(labelVisual(first, 0, "Camera"));
  const created = tagNamed(first, "Camera"), labelled = first.document();
  assert.ok(created?.id);
  sync();
  const lead = labelled.productionTags.find(tag => tag?.id !== created.id)?.id;
  assert.ok(lead);
  written(first.commands.changeRegistry({ kind: "move", collection: "tags", id: created.id, before: lead }));
  sync();
  assert.notEqual(tagNamed(second, "Camera")?.rank, created.rank);
  written(first.commands.undo());
  sync();
  for (const copy of [first, second]) assert.deepEqual(copy.document().productionTags, labelled.productionTags);
  written(first.commands.undo());
  sync();
  for (const copy of [first, second]) {
    assert.deepEqual(copy.document().rows, before.rows);
    assert.deepEqual(copy.document().productionTags, labelled.productionTags);
    assert.deepEqual(tagNamed(copy, "Camera"), created);
  }
});

test("resubmitting a created tag's default note after Undo changes nothing and keeps Redo", t => {
  const session = fromDocument();
  t.after(session.close);
  const refs = [{ cat: "prop", name: "Lens" }];
  written(session.commands.changeRegistry({ kind: "updateTags", tags: refs, fields: { notes: "Pack" } }));
  const edited = session.document();
  written(session.commands.undo());
  const note = tagNamed(session, "Lens")?.notes;
  unchanged(session, () => session.commands.changeRegistry({ kind: "updateTags", tags: refs, fields: { notes: note } }), UNCHANGED);
  written(session.commands.redo());
  assert.deepEqual(session.document(), edited);
});

test("submitting the defaults a tag shows for fields its record never stored changes nothing and keeps Redo", t => {
  const session = fromDocument();
  t.after(session.close);
  const peer = open({ kind: "state", state: session.encodeState() }, "Bob"), id = tagNamed(session, "lamp")?.id ?? "";
  t.after(peer.close);
  const stored = peer.ydoc.getMap<Y.Map<unknown>>("tags").get(id);
  assert.ok(stored);
  peer.ydoc.transact(() => { stored.delete(nativeFieldKey("notes")); stored.delete(nativeFieldKey("status")); });
  Y.applyUpdate(session.ydoc, peer.encodeState(), "peer");
  const record = session.ydoc.getMap<Y.Map<unknown>>("tags").get(id);
  assert.ok(record && !record.has(nativeFieldKey("notes")) && !record.has(nativeFieldKey("status")));
  type(session, 0, "x");
  const typed = session.document();
  written(session.commands.undo());
  const lamp = tagNamed(session, "lamp");
  assert.ok(typeof lamp?.notes === "string" && typeof lamp.status === "string");
  unchanged(session, () => session.commands.changeRegistry({ kind: "updateTags", tags: [{ cat: "prop", name: "lamp" }],
    fields: { notes: lamp.notes, status: lamp.status } }), UNCHANGED);
  written(session.commands.redo());
  assert.deepEqual(session.document(), typed);
});

function closedState(changes: NativeSessionChange[], reason: "requested" | "failed"): Uint8Array {
  const final = changes.at(-1);
  assert(final?.kind === "closed");
  assert.equal(final.reason, reason);
  assert.equal(changes.filter(change => change.kind === "closed").length, 1);
  return final.state;
}

function captureMicrotasks(t: TestContext): VoidFunction[] {
  const tasks: VoidFunction[] = [];
  t.mock.method(globalThis, "queueMicrotask", (task: VoidFunction) => { tasks.push(task); });
  return tasks;
}

test("checking healthy peer delivery schedules no session work", t => {
  const session = fromDocument();
  t.after(session.close);
  const enqueue = t.mock.method(globalThis, "queueMicrotask");
  assert.equal(session.checkPeerDelivery(), true);
  assert.equal(enqueue.mock.callCount(), 0);
});

test("finalizing a Markdown heading publishes once and replays its before and after selections", t => {
  const session = fromDocument({ A: "# Scene", B: "Body" });
  t.after(session.close);
  const updates = t.mock.fn();
  session.ydoc.on("update", updates);
  const step = session.commands.finalizeHeading.withSelection(anchor(session, 7), "A", 7, true);
  assert.equal(step.result.kind, "written");
  const body = { beat: "B", cell: "narration" } as const;
  step.recordAfter(anchor(session, 0, 0, body));
  assert.equal(updates.mock.callCount(), 1);
  assert.deepEqual(session.document().rows.map(row => [row.id, row.audioText]), [["B", "Body"]]);
  assert.deepEqual(scenesInOrder(session.document())?.map(scene => [scene.name, scene.firstSceneId]), [["Scene", "B"]]);
  const undo = session.commands.undo();
  assert.equal(undo.kind, "written");
  assert.deepEqual(undo.selection?.head, { target: narration, offset: 7 });
  assert.deepEqual(session.document().rows.map(row => [row.id, row.audioText]), [["A", "# Scene"], ["B", "Body"]]);
  assert.equal(session.commands.undo().kind, "unchanged");
  const redo = session.commands.redo();
  assert.equal(redo.kind, "written");
  assert.deepEqual(redo.selection?.head, { target: body, offset: 0 });
  assert.deepEqual(session.document().rows.map(row => [row.id, row.audioText]), [["B", "Body"]]);
});

test("a joined Markdown heading keeps a peer's body and a lower Visual through replay and reopening", t => {
  const writer = open({ kind: "document", document: structureScript({ A: "# In", B: "tro", C: "Body" }, { C: "Desk" }), conversion });
  t.after(writer.close);
  assert.deepEqual(writer.commands.joinRow("B", "A", ""), WRITTEN);
  assert.deepEqual(writer.commands.joinRow("C", "B", " / "), WRITTEN);
  const peer = open({ kind: "state", state: writer.encodeState() }, "Peer");
  t.after(peer.close);
  type(peer, 4, "!", { beat: "C", cell: "narration" });
  assert.equal(writer.commands.finalizeHeading("A", 7, true).kind, "written");
  const check = (text: string, headings: string[]) => {
    Y.applyUpdate(writer.ydoc, peer.encodeState(), "peer");
    Y.applyUpdate(peer.ydoc, writer.encodeState(), "peer");
    const doc = writer.document();
    assert.deepEqual(peer.document(), doc);
    assert.deepEqual(doc.rows.map(row => [row.audioText, row.visualText]), [[text, "Desk"]]);
    assert.deepEqual((scenesInOrder(doc) ?? []).map(scene => scene.name), headings);
    const reopened = open({ kind: "state", state: writer.encodeState() });
    try { assert.deepEqual(reopened.document(), doc); } finally { reopened.close(); }
  };
  check(" / Body!", ["Intro"]);
  assert.equal(writer.commands.undo().kind, "written");
  check("# Intro / Body!", []);
  assert.equal(writer.commands.redo().kind, "written");
  check(" / Body!", ["Intro"]);
});

test("leaving a whole joined Markdown line puts its heading on the next beat", t => {
  const session = fromDocument({ A: "# Wide", B: "shot", C: "Body" });
  t.after(session.close);
  assert.deepEqual(session.commands.joinRow("B", "A", " "), WRITTEN);
  assert.deepEqual(session.commands.setField(beatField("C", "paragraphStart"), true), WRITTEN);
  const before = session.document();
  assert.equal(session.commands.finalizeHeading("A", 0, false).kind, "written");
  const after = session.document();
  assert.deepEqual(after.rows.map(row => row.id), ["C"]);
  assert.deepEqual(scenesInOrder(after)?.map(scene => [scene.name, scene.firstSceneId]), [["Wide shot", "C"]]);
  assert.equal(session.commands.undo().kind, "written");
  assert.deepEqual(session.document(), before);
  assert.equal(session.commands.redo().kind, "written");
  assert.deepEqual(session.document(), after);
});

test("a shared Markdown heading holding a mention or a link stays narration with the mention and the link", t => {
  for (const line of ['Kitchen with <span class="who-anchor" data-who="Ann" contenteditable="false">@Ann</span>', 'Visit <a href="https://example.com" target="_blank" rel="noopener">the site</a>']) {
    const session = fromDocument({ A: "# " + line, B: "Body" });
    t.after(session.close);
    const step = session.commands.finalizeHeading("A", cellLength(cells("# " + line)), true);
    assert.equal(step.kind, "written", line);
    assert.equal(step.kind === "written" && step.notice, "A scene header can't hold mentions, links or B-roll.", line);
    assert.equal(scenesInOrder(session.document())?.length ?? 0, 0, line);
    assert.deepEqual(cells(session.document().rows[0]?.audioText ?? ""), cells(line), line);
  }
});

for (const tail of ["", "Body"]) test("two peers finalizing the same Markdown heading converge with " + (tail ? "a tail" : "a new blank beat"), t => {
  const a = fromDocument({ A: "# Scene" + tail });
  const b = open({ kind: "state", state: a.encodeState() }, "Other writer");
  t.after(a.close);
  t.after(b.close);
  const base = Y.encodeStateVector(a.ydoc);
  for (const copy of [a, b]) assert.equal(copy.commands.finalizeHeading("A", 7, true).kind, "written");
  const fromA = Y.encodeStateAsUpdate(a.ydoc, base), fromB = Y.encodeStateAsUpdate(b.ydoc, base);
  Y.applyUpdate(a.ydoc, fromB);
  Y.applyUpdate(b.ydoc, fromA);
  assert.deepEqual(a.encodeState(), b.encodeState());
  assert.deepEqual(a.document(), b.document());
  assert.deepEqual(scenesInOrder(a.document())?.map(scene => scene.name), ["Scene"]);
  const rows = a.document().rows;
  if (tail) assert.deepEqual(rows.map(row => [row.id, row.audioText]), [["A", tail]]);
  else {
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.id !== "A" && row.audioText === ""));
  }
});

for (const [name, insertion, title, narrationAfter] of [
  ["different title cutoffs", "", "SceneBody", ""],
  ["an unseen insertion in one title", "PEER", "ScePEERne", "Body"]
] as const) {
  test("competing Markdown conversions converge with one visible title and one stored title after " + name, t => {
    const seed = fromDocument({ A: "# SceneBody" });
    t.after(seed.close);
    const vector = Y.encodeStateVector(seed.ydoc);
    const usedIds = Y.decodeStateVector(vector);
    const [left, right] = [1, 2, 3].filter(id => !usedIds.has(id));
    assert.ok(left && right);
    const state = { kind: "state", state: seed.encodeState() } as const;
    for (const [first, second] of [[left, right], [right, left]]) {
      assert.ok(first && second);
      const a = open(state), b = open(state);
      t.after(a.close);
      t.after(b.close);
      a.ydoc.clientID = first;
      b.ydoc.clientID = second;
      if (insertion) type(b, 5, insertion);
      assert.equal(a.commands.finalizeHeading("A", 7, true).kind, "written");
      assert.equal(b.commands.finalizeHeading("A", 11, true).kind, "written");
      const fromA = Y.encodeStateAsUpdate(a.ydoc, vector), fromB = Y.encodeStateAsUpdate(b.ydoc, vector);
      Y.applyUpdate(a.ydoc, fromB);
      Y.applyUpdate(b.ydoc, fromA);
      const expectedVisible = first < second ? title : "Scene";
      const expectedHidden = first < second ? "Scene" : title;
      const inspect = (copy: Session) => {
        const doc = copy.document(), scenes = scenesInOrder(doc);
        const stored = [...copy.ydoc.getMap<Y.Text>("names")];
        assert.deepEqual(scenes?.map(scene => scene.name), [expectedVisible]);
        assert.deepEqual(doc.rows.map(row => row.audioText ?? ""), [narrationAfter]);
        assert.deepEqual(stored.filter(([id]) => id !== scenes?.[0]?.id).map(([, name]) => name.toString()), [expectedHidden]);
        return { doc, stored: stored.map(([id, name]) => [id, name.toString()]).sort() };
      };
      const expected = inspect(a);
      assert.deepEqual(inspect(b), expected);
      for (const order of [[fromA, fromB], [fromB, fromA]]) {
        const copy = open(state);
        t.after(copy.close);
        for (const update of order) Y.applyUpdate(copy.ydoc, update);
        assert.deepEqual(inspect(copy), expected);
      }
    }
  });
}

test("a relative narration caret resolves in its visible joined row after a peer edit", t => {
  const author = fromDocument({ A: "ab", B: "cd", C: "ef" });
  t.after(author.close);
  written(author.commands.joinRow("B", "A", " "));
  const peer = open({ kind: "state", state: author.encodeState() });
  t.after(peer.close);
  const lower = { beat: "B", cell: "narration" } as const;
  assert.deepEqual(author.narrationCaret("A", 4), { beat: "B", offset: 1 });
  const start = anchor(author, 1, 1, lower);
  type(peer, 0, "Y");
  Y.applyUpdate(author.ydoc, peer.encodeState(), "peer");
  written(author.commands.typeText(start, "X", {}));
  assert.equal(author.narrationHtml("A"), "Yab cXd");
  assert.equal(author.narrationOffset("A", start), 6);
  assert.equal(author.narrationOffset("B", start), null);
});

test("the narration resolver refuses other Yjs associations", t => {
  const session = fromDocument();
  t.after(session.close);
  const point = anchor(session, 0).from;
  assert.equal(session.narrationOffset("A", { from: { ...point, assoc: 1 } }, 1 as 0), null);
});

test("placement ignores fractional indices and clamps an oversized index to the end of the inserted text", t => {
  const session = fromDocument({ A: "Hello", B: "b", C: "c" });
  t.after(session.close);
  const result = session.commands.typeText(anchor(session, 2), "xy", {}, undefined, [0.5, 20]);
  assert.equal(session.narrationHtml("A"), "Hexyllo");
  assert.ok(result.kind === "written" && result.selection);
  assert.equal(result.selection[0], null);
  const end = result.selection[1];
  assert.ok(end);
  assert.equal(session.narrationOffset("A", { from: end }, -1), 4);
});

test("a failed paint capture does not interrupt a transaction and is reported before the next command", t => {
  const session = fromDocument(), target = anchor(session, 0), error = new Error("capture failed");
  t.after(session.close);
  const keep = session.trackNarrationPaint("A");
  const next = session.trackNarrationPaint("B");
  t.after(() => { keep.dispose(); next.dispose(); });
  const readPaint = NativeScriptReader.prototype.narrationPaint;
  const capture = t.mock.method(NativeScriptReader.prototype, "narrationPaint", function (this: NativeScriptReader, row: string, retain: boolean) {
    if (row === "A") throw error;
    return readPaint.call(this, row, retain);
  });
  const map = session.ydoc.getMap("capture-test");
  assert.doesNotThrow(() => { map.set("peer", "written"); });
  assert.equal(map.get("peer"), "written");
  assert.deepEqual(capture.mock.calls.map(call => call.arguments), [["A", true], ["B", true]]);
  keep.dispose();
  next.dispose();
  assert.throws(() => session.commands.typeText(target, "x", {}), error);
  assert.equal(session.narrationHtml("A"), "a");
  type(session, 0, "x");
  assert.equal(session.narrationHtml("A"), "xa");
});

test("the guarded narration resolver refuses a root-named caller position without creating a root", t => {
  const session = fromDocument(), caret = anchor(session, 0), bytes = session.encodeState();
  t.after(session.close);
  const reads = t.mock.fn(() => {
    assert.deepEqual(session.commands.typeText(caret, "x", {}), {
      kind: "recovery", reason: "busy", runs: [{ text: "x", marks: {} }]
    });
    return { item: null, type: null, tname: "unexpected-caret-root", assoc: 0 };
  });
  const roots = [...session.ydoc.share.keys()];
  assert.equal(session.narrationOffset("A", { get from() { return reads(); } }), null);
  assert.equal(reads.mock.callCount(), 1);
  assert.deepEqual([...session.ydoc.share.keys()], roots);
  assert.deepEqual(session.encodeState(), bytes);
  const release = session.holdIngress();
  try {
    assert.equal(session.narrationOffset("A", { get from() { return reads(); } }), null);
    assert.equal(reads.mock.callCount(), 1);
  } finally { release(); }
});

test("empty, converted and encoded opens use a fresh undo binding", t => {
  const empty = open({ kind: "empty" }), author = fromDocument();
  t.after(() => { empty.close(); author.close(); });
  assert.deepEqual(empty.document().rows, []);
  unchanged(empty, empty.commands.undo, UNCHANGED);
  assert.deepEqual(author.document().rows.map(row => row.audioText), ["a", "b", "c"]);
  unchanged(author, author.commands.undo, UNCHANGED);
  type(author, 0, "x");
  const stored = author.encodeState();
  const reopened = open({ kind: "state", state: stored });
  t.after(reopened.close);
  assert.deepEqual(reopened.document(), author.document());
  assert.deepEqual(reopened.encodeState(), stored);
  unchanged(reopened, reopened.commands.undo, UNCHANGED);
  unchanged(reopened, reopened.commands.redo, UNCHANGED);
  type(reopened, 0, "y");
  written(reopened.commands.undo());
  assert.deepEqual(reopened.document(), author.document());
});

test("a failed open destroys its partial document", t => {
  const destroy = t.mock.method(Y.Doc.prototype, "destroy");
  assert.throws(() => open({ kind: "state", state: new Uint8Array([1]) }));
  assert.equal(destroy.mock.callCount(), 1);
});

for (const boundary of ["typing", "undo", "redo", "refusal", "throw"] as const) {
  test(`stock peer delivery after ${boundary} stays out of local undo and converges`, t => {
    const a = fromDocument(), b = open({ kind: "state", state: a.encodeState() });
    t.after(() => { a.close(); b.close(); });
    if (boundary === "throw") {
      const failure = new Error("observer failure after write");
      const at = anchor(a, 0);
      a.ydoc.once("afterTransaction", () => { throw failure; });
      assert.throws(() => a.commands.typeText(at, "local ", {}), failure);
    } else type(a, 0, "local ");
    if (boundary === "undo" || boundary === "redo") written(a.commands.undo());
    if (boundary === "redo") written(a.commands.redo());
    if (boundary === "refusal") unchanged(a, () => a.commands.setField(status, "invalid"), { kind: "refused", reason: "value" });

    Y.applyUpdate(b.ydoc, a.encodeState(), "peer");
    type(b, 0, "peer ", visual);
    Y.applyUpdate(a.ydoc, b.encodeState(), "peer");
    assert.deepEqual(a.document(), b.document());
    assert.equal(a.document().rows[0]?.audioText, boundary === "undo" ? "a" : "local a");
    assert.equal(a.document().rows[0]?.visualText, "peer ");
    if (boundary === "undo") written(a.commands.redo());
    written(a.commands.undo());
    unchanged(a, a.commands.undo, UNCHANGED);
    Y.applyUpdate(b.ydoc, a.encodeState(), "peer");
    assert.deepEqual(a.document(), b.document());
    assert.equal(a.document().rows[0]?.audioText, "a");
    assert.equal(a.document().rows[0]?.visualText, "peer ");
  });
}

test("stock delivery changes the plain Y.Doc and subscribers run safely after transactions", async t => {
  const a = fromDocument(), b = open({ kind: "empty" });
  t.after(() => { a.close(); b.close(); });
  const broken = b.subscribe(() => { throw new Error("subscriber"); });
  const received: string[] = [];
  const stop = b.subscribe(change => {
    received.push(change.kind + ":" + b.document().rows[0]?.audioText);
  });
  Y.applyUpdate(b.ydoc, a.encodeState(), { provider: true });
  assert.deepEqual(received, []);
  await Promise.resolve();
  assert.deepEqual(received, ["changed:a"]);
  unchanged(b, b.commands.undo, UNCHANGED);
  const schedule = t.mock.method(globalThis, "queueMicrotask");
  type(b, 0, "z");
  type(b, 1, "z");
  assert.equal(schedule.mock.callCount(), 1);
  await Promise.resolve();
  assert.deepEqual(received, ["changed:a", "changed:zza"]);
  stop();
  broken();
  type(b, 1, "z");
  await Promise.resolve();
  assert.deepEqual(received, ["changed:a", "changed:zza"]);
});

test("session admission waits out a raw Yjs transaction without replacing its document", async t => {
  const a = fromDocument();
  t.after(a.close);
  const doc = a.ydoc, at = anchor(a, 0);
  doc.transact(() => {
    assert.deepEqual(a.commands.undo(), { kind: "refused", reason: "busy" });
    assert.deepEqual(a.commands.typeText(at, "nested", {}), {
      kind: "recovery", reason: "busy", runs: [{ text: "nested", marks: {} }]
    });
    assert.equal(a.ydoc, doc);
  });
  await Promise.resolve();
  assert.equal(a.ydoc, doc);
  assert.equal(a.document().rows[0]?.audioText, "a");
  written(a.commands.typeText(at, "local ", {}));
});

test("reentry during argument copying is refused before a nested command can write", t => {
  const session = fromDocument();
  t.after(session.close);
  const before = session.encodeState();
  const tasks = captureMicrotasks(t);
  const value = { get nested() {
    unchanged(session, () => session.commands.setField(status, "ready"), { kind: "refused", reason: "busy" });
    unchanged(session, session.commands.undo, { kind: "refused", reason: "busy" });
    assert.equal(tasks.length, 0);
    return "value";
  } };
  written(session.commands.setField(beatField("A", "field"), value));
  assert.notDeepEqual(session.encodeState(), before);
  assert.equal(session.document().rows[0]?.audioText, "a");
  assert.equal(session.document().rows[0]?.status, "todo");
  assert.deepEqual(session.document().rows[0]?.field, { nested: "value" });
  assert.equal(tasks.length, 1);
  tasks.shift()?.();
  assert.equal(tasks.length, 0);
  session.close();
  tasks.shift()?.();
  assert.equal(tasks.length, 0);
});

test("a command interrupted before update closes as failed with the committed write and preserves the original error", async t => {
  const destroyUndo = t.mock.method(Y.UndoManager.prototype, "destroy");
  const closeReader = t.mock.method(NativeScriptReader.prototype, "close");
  const session = fromDocument(), changes: NativeSessionChange[] = [];
  t.after(session.close);
  const doc = session.ydoc;
  session.subscribe(change => changes.push(change));
  const peer = open({ kind: "state", state: session.encodeState() });
  t.after(peer.close);
  type(session, 0, "x");
  type(peer, 0, "p", visual);
  Y.applyUpdate(doc, peer.encodeState(), "peer");
  await Promise.resolve();
  changes.length = 0;
  const at = anchor(session, 1);
  const failure = new Error("interrupted cleanup");
  doc.once("afterTransactionCleanup", () => { throw failure; });
  doc.once("destroy", () => { throw new Error("destroy listener"); });
  assert.throws(() => session.commands.typeText(at, "y", {}), failure);
  assert.equal(session.document().rows[0]?.audioText, "xya");
  assert.equal(session.ydoc, doc);
  unchanged(session, session.commands.undo, { kind: "refused", reason: "closed" });
  assert.equal(changes.length, 0);
  await Promise.resolve();
  assert.equal(destroyUndo.mock.callCount(), 1);
  assert.equal(closeReader.mock.callCount(), 1);
  assert.equal(doc.isDestroyed, true);
  assert.deepEqual(changes.map(change => change.kind), ["closed"]);
  const reopened = open({ kind: "state", state: closedState(changes, "failed") });
  t.after(reopened.close);
  assert.equal(reopened.document().rows[0]?.audioText, "xya");
  assert.equal(reopened.document().rows[0]?.visualText, "p");
  unchanged(reopened, reopened.commands.undo, UNCHANGED);
  session.close();
  await Promise.resolve();
  assert.equal(changes.length, 1);
  assert.throws(session.document, /closed/);
});

test("stock Yjs stops emitting updates on the same document after an update listener throws", t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const text = doc.getText("script"), failure = new Error("interrupted cleanup");
  doc.once("update", () => { throw failure; });
  assert.throws(() => text.insert(0, "a"), failure);
  const updates: Uint8Array[] = [];
  doc.on("update", update => { updates.push(update); });
  text.insert(1, "b");
  assert.equal(text.toString(), "ab");
  assert.deepEqual(updates, []);
});

test("failed close lets the caller open a new session and provider; server resync delivers a late frame", async t => {
  const session = fromDocument(), peer = open({ kind: "state", state: session.encodeState() });
  const socket = new HocuspocusProviderWebsocket({ url: "ws://unused.invalid", autoConnect: false });
  const outgoing: Uint8Array[] = [];
  function attach(document: Y.Doc) {
    const provider = new HocuspocusProvider({
      websocketProvider: socket, document, name: "script", awareness: null,
      onOutgoingMessage: ({ message }) => { outgoing.push(message.toUint8Array()); }
    });
    provider.attach();
    return provider;
  }
  const old = session.ydoc;
  const oldProvider = attach(old);
  let provider = oldProvider;
  t.after(() => { provider.destroy(); socket.destroy(); session.close(); peer.close(); });
  const changes: NativeSessionChange[] = [];
  session.subscribe(change => changes.push(change));

  const at = anchor(session, 0), failure = new Error("interrupted cleanup");
  old.once("afterTransactionCleanup", () => { throw failure; });
  assert.throws(() => session.commands.typeText(at, "x", {}), failure);
  await Promise.resolve();
  oldProvider.destroy();
  const reopened = open({ kind: "state", state: closedState(changes, "failed") });
  t.after(reopened.close);
  provider = attach(reopened.ydoc);
  assert.notEqual(provider.document, old);
  assert.equal(session.ydoc, old);
  assert.equal(reopened.document().rows[0]?.audioText, "xa");
  outgoing.length = 0;

  Y.applyUpdate(peer.ydoc, reopened.encodeState(), "peer");
  type(peer, 0, "p", visual);
  const frame = createEncoder();
  writeVarString(frame, "script");
  writeVarUint(frame, MessageType.Sync);
  writeUpdate(frame, peer.encodeState());
  const delayed = new MessageEvent("message", { data: toUint8Array(frame) });
  const prior = reopened.encodeState();
  const priorOld = session.encodeState();
  oldProvider.onMessage(delayed);
  assert.notDeepEqual(session.encodeState(), priorOld);
  assert.deepEqual(reopened.encodeState(), prior);
  assert.equal(reopened.document().rows[0]?.visualText, "");
  const serverResync = new MessageEvent("message", { data: toUint8Array(frame) });
  provider.onMessage(serverResync);
  assert.deepEqual(reopened.document(), peer.document());
  assert.equal(reopened.document().rows[0]?.visualText, "p");
  assert.deepEqual(outgoing, []);
  unchanged(reopened, reopened.commands.undo, UNCHANGED);

  type(reopened, 1, "y");
  assert.equal(outgoing.length, 1);
  assert.equal(provider.hasUnsyncedChanges, true);
  assert(outgoing[0]);
  const sent = createDecoder(outgoing[0]);
  assert.equal(readVarString(sent), "script");
  assert.equal(readVarUint(sent), MessageType.Sync);
  readSyncMessage(sent, createEncoder(), peer.ydoc, "provider");
  assert.deepEqual(peer.document(), reopened.document());
});

for (const boundary of ["bound command", "undo", "redo", "requested close"] as const) {
  test(`a busy script closes as failed at a ${boundary} when the raw write emitted no update`, async t => {
    const session = fromDocument(), doc = session.ydoc, changes: NativeSessionChange[] = [];
    const peer = open({ kind: "state", state: session.encodeState() });
    t.after(() => { session.close(); peer.close(); });
    session.subscribe(change => changes.push(change));
    type(session, 0, "x");
    Y.applyUpdate(peer.ydoc, session.encodeState(), "peer");
    type(peer, 0, "p", visual);
    Y.applyUpdate(doc, peer.encodeState(), "peer");
    await Promise.resolve();
    changes.length = 0;
    type(peer, 1, "q", visual);
    const failure = new Error("interrupted cleanup");
    doc.once("afterTransactionCleanup", () => {
      if (boundary === "requested close") session.close();
      throw failure;
    });
    assert.throws(() => Y.applyUpdate(doc, peer.encodeState(), "peer"), failure);
    if (boundary !== "requested close") {
      const run = boundary === "bound command" ? () => session.commands.anchorText(narration, 0) : session.commands[boundary];
      unchanged(session, run, { kind: "refused", reason: "busy" });
    }
    assert.equal(session.ydoc, doc);
    assert.equal(changes.length, 0);
    await Promise.resolve();
    assert.deepEqual(changes.map(change => change.kind), ["closed"]);
    const reopened = open({ kind: "state", state: closedState(changes, "failed") });
    t.after(reopened.close);
    assert.deepEqual(reopened.document(), peer.document());
    assert.equal(reopened.document().rows[0]?.audioText, "xa");
    assert.equal(reopened.document().rows[0]?.visualText, "pq");
    unchanged(session, session.commands.redo, { kind: "refused", reason: "closed" });
  });
}

test("an undo listener throw with completed cleanup preserves command admission", t => {
  const session = fromDocument();
  t.after(session.close);
  const doc = session.ydoc, failure = new Error("completed cleanup");
  type(session, 0, "x");
  doc.once("afterTransaction", () => { throw failure; });
  assert.throws(session.commands.undo, failure);
  assert.equal(session.ydoc, doc);
  assert.equal(session.document().rows[0]?.audioText, "a");
  unchanged(session, session.commands.redo, UNCHANGED);
  type(session, 0, "z");
  assert.equal(session.document().rows[0]?.audioText, "za");
});

test("a close requested in a raw transaction waits for it to finish", async t => {
  const session = fromDocument(), doc = session.ydoc;
  t.after(session.close);
  const destroy = t.mock.method(doc, "destroy");
  const changes: NativeSessionChange[] = [];
  session.subscribe(change => changes.push(change));
  doc.transact(() => {
    session.close();
    assert.equal(destroy.mock.callCount(), 0);
  });
  assert.equal(destroy.mock.callCount(), 0);
  assert.deepEqual(changes, []);
  await Promise.resolve();
  assert.equal(destroy.mock.callCount(), 1);
  assert.equal(session.ydoc, doc);
  assert.deepEqual(closedState(changes, "requested"), session.encodeState());
});

test("a close during argument copying waits for the command to finish", async t => {
  const session = fromDocument(), doc = session.ydoc;
  t.after(session.close);
  const destroy = t.mock.method(doc, "destroy");
  written(session.commands.setField(beatField("A", "field"), { get nested() {
    session.close();
    assert.equal(destroy.mock.callCount(), 0);
    return "value";
  } }));
  await Promise.resolve();
  assert.equal(destroy.mock.callCount(), 1);
  const reopened = open({ kind: "state", state: session.encodeState() });
  t.after(reopened.close);
  assert.deepEqual(reopened.document().rows[0]?.field, { nested: "value" });
});

test("close during a command delivers the committed document before retiring undo and reporting closed", async t => {
  const destroyUndo = t.mock.method(Y.UndoManager.prototype, "destroy");
  const session = fromDocument(), doc = session.ydoc;
  t.after(session.close);
  const destroyDoc = t.mock.method(doc, "destroy", function (this: Y.Doc) {
    assert.equal(destroyUndo.mock.callCount(), 1);
    return Y.Doc.prototype.destroy.call(this);
  });
  const changes: string[] = [];
  const closed: NativeSessionChange[] = [];
  session.subscribe(change => {
    changes.push(change.kind === "changed" ? `changed:${session.document().rows[0]?.audioText}` : change.kind);
  });
  session.subscribe(change => closed.push(change));
  doc.once("destroy", () => { throw new Error("destroy listener"); });
  const update = anchor(session, 0);
  doc.once("beforeTransaction", () => {
    session.close();
    assert.equal(destroyDoc.mock.callCount(), 0);
    assert.equal(destroyUndo.mock.callCount(), 0);
    assert.equal(session.document().rows[0]?.audioText, "a");
  });
  written(session.commands.typeText(update, "x", {}));
  unchanged(session, session.commands.undo, { kind: "refused", reason: "closed" });
  unchanged(session, () => session.commands.typeText(update, "z", {}), {
    kind: "recovery", reason: "closed", runs: [{ text: "z", marks: {} }]
  });
  const late: NativeSessionChange[] = [];
  session.subscribe(change => late.push(change));
  assert.equal(destroyDoc.mock.callCount(), 0);
  await Promise.resolve();
  assert.equal(destroyDoc.mock.callCount(), 1);
  assert.deepEqual(changes, ["changed:xa", "closed"]);
  assert.throws(session.document, /closed/);
  assert.deepEqual(late, []);
  const reopened = open({ kind: "state", state: closedState(closed, "requested") });
  t.after(reopened.close);
  assert.equal(reopened.document().rows[0]?.audioText, "xa");
});

test("all compound writes finish and publish before a close requested at transaction start", async t => {
  const first = fromDocument({}), split = fromDocument({ A: "abc" }), replace = fromDocument({ A: "abc" });
  const selection = anchor(split, 1, 2);
  for (const [session, run, expected] of [
    [first, () => first.commands.createFirstBeat("first"), ["first"]],
    [split, () => split.commands.deleteAndSplit(selection), ["a", "c"]],
    [replace, () => replace.commands.replaceAll([{ row: "A", cell: "narration", start: 1, end: 2 }], "x"), ["axc"]]
  ] as const) {
    t.after(session.close);
    const changes: NativeSessionChange[] = [], seen: string[][] = [];
    session.subscribe(change => {
      changes.push(change);
      if (change.kind === "changed") seen.push(session.document().rows.map(row => row.audioText ?? ""));
    });
    session.ydoc.once("beforeTransaction", session.close);
    written(run());
    assert.equal(changes.length, 0);
    await Promise.resolve();
    assert.deepEqual(changes.map(change => change.kind), ["changed", "closed"]);
    assert.deepEqual(seen, [expected]);
    const reopened = open({ kind: "state", state: closedState(changes, "requested") });
    t.after(reopened.close);
    assert.deepEqual(reopened.document().rows.map(row => row.audioText ?? ""), expected);
  }
});

test("a subscriber closing on changed and the other subscribers all receive closed", async t => {
  const session = fromDocument(), doc = session.ydoc;
  t.after(session.close);
  const schedule = t.mock.method(globalThis, "queueMicrotask");
  const changes: string[] = [];
  session.subscribe(change => {
    changes.push(`first:${change.kind}`);
    if (change.kind === "changed") {
      session.close();
      session.close();
    }
    throw new Error("subscriber");
  });
  session.subscribe(change => {
    changes.push(change.kind === "changed" ? `second:${session.document().rows[0]?.audioText}` : `second:${change.kind}`);
  });
  type(session, 0, "x");
  await Promise.resolve();
  assert.deepEqual(changes, ["first:changed", "second:xa", "first:closed", "second:closed"]);
  assert.equal(schedule.mock.callCount(), 1);
  session.close();
  doc.getText("retired").insert(0, "x");
  await Promise.resolve();
  assert.equal(schedule.mock.callCount(), 1);
  assert.deepEqual(changes, ["first:changed", "second:xa", "first:closed", "second:closed"]);
});

test("local update subscriptions preserve Yjs bytes and isolate subscriber faults", async t => {
  const session = fromDocument();
  const peer = open({ kind: "state", state: session.encodeState() }, "Peer");
  t.after(session.close);
  t.after(peer.close);
  const source = t.mock.fn<(bytes: Uint8Array) => void>();
  const received = t.mock.fn<(bytes: Uint8Array) => void>();
  session.ydoc.on("update", source);
  const stopFault = session.subscribeLocalUpdates(bytes => {
    bytes.fill(0);
    throw new Error("local update subscriber");
  });
  const stop = session.subscribeLocalUpdates(received);
  const unexpected = t.mock.fn();
  peer.subscribeLocalUpdates(unexpected);
  type(session, 0, "x");
  type(session, 1, "y");
  assert.equal(received.mock.callCount(), 2);
  assert.equal(source.mock.callCount(), 2);
  for (const [index, call] of received.mock.calls.entries()) {
    const bytes = call.arguments[0];
    assert.deepEqual(bytes, source.mock.calls[index]?.arguments[0]);
    Y.applyUpdate(peer.ydoc, bytes);
  }
  assert.equal(unexpected.mock.callCount(), 0);
  assert.deepEqual(peer.document(), session.document());
  stop();
  stopFault();
  type(session, 2, "z");
  assert.equal(received.mock.callCount(), 2);
  session.subscribeLocalUpdates(received);
  session.close();
  await Promise.resolve();
  session.ydoc.getText("retired").insert(0, "ignored");
  assert.equal(received.mock.callCount(), 2);
});

test("closing releases subscriber references after delivering closed", async t => {
  const session = fromDocument();
  t.after(session.close);
  const listener = t.mock.fn();
  const add = t.mock.method(Set.prototype, "add");
  session.subscribe(listener);
  const retained = add.mock.calls.find(call => call.arguments[0] === listener)?.this;
  assert(retained instanceof Set);
  assert.equal(retained.has(listener), true);
  session.close();
  await Promise.resolve();
  assert.equal(listener.mock.callCount(), 1);
  assert.deepEqual(listener.mock.calls[0]?.arguments, [{ kind: "closed", reason: "requested", state: session.encodeState() }]);
  assert.equal(retained.size, 0);
});

test("a write and close from a change subscriber publish two bounded batches and one close", t => {
  const session = fromDocument();
  t.after(session.close);
  const tasks = captureMicrotasks(t);
  const changes: string[] = [];
  session.subscribe(change => {
    if (change.kind !== "changed") {
      changes.push(change.kind);
      return;
    }
    const text = session.document().rows[0]?.audioText;
    changes.push(`changed:${text}`);
    if (text === "xa") {
      session.ydoc.once("beforeTransaction", session.close);
      type(session, 1, "y");
    }
  });
  type(session, 0, "x");
  assert.equal(tasks.length, 1);
  tasks.shift()?.();
  assert.deepEqual(changes, ["changed:xa"]);
  assert.equal(tasks.length, 1);
  tasks.shift()?.();
  assert.deepEqual(changes, ["changed:xa", "changed:xya", "closed"]);
  assert.equal(tasks.length, 0);
});

test("the real body sanitiser runs inside the transaction before a write and a throw is refused", t => {
  const events: string[] = [], failure = new Error("parser failed");
  let bytes: Uint8Array, shouldThrow = false, unmodified = false;
  class Parser extends DOMParser {
    override parseFromString(...args: Parameters<DOMParser["parseFromString"]>) {
      events.push("sanitize");
      unmodified = Buffer.compare(session.encodeState(), bytes) === 0;
      if (shouldThrow) throw failure;
      return super.parseFromString(...args);
    }
  }
  const session = fromDocument(undefined, Parser);
  t.after(session.close);
  session.ydoc.on("beforeTransaction", () => events.push("begin"));
  session.ydoc.on("update", () => events.push("write"));
  session.ydoc.on("afterAllTransactions", () => events.push("end"));
  bytes = session.encodeState();
  const comment = commentInput("anchor");
  const created = session.commands.createComment(comment);
  assert.equal(created.kind, "written");
  assert.equal(unmodified, true);
  assert.deepEqual(events.splice(0), ["begin", "sanitize", "write", "end"]);
  bytes = session.encodeState();
  unchanged(session, () => session.commands.createComment({ ...comment, body: "<script>bad</script>safe" }), { kind: "refused", reason: "value" });
  assert.equal(unmodified, true);
  assert.deepEqual(events.splice(0), ["begin", "sanitize", "end"]);
  shouldThrow = true;
  unchanged(session, () => session.commands.createComment(comment), { kind: "refused", reason: "value" });
  assert.deepEqual(events.splice(0), ["begin", "sanitize", "end"]);
  written(session.commands.setField(status, "ready"));
});

test("typing groups by word and cell, and an empty redo ends the group", async t => {
  const session = fromDocument();
  t.after(session.close);
  type(session, 0, "h");
  await setTimeout(1100);
  type(session, 1, "i");
  type(session, 2, " ");
  type(session, 3, "w");
  type(session, 0, "v", visual);
  unchanged(session, session.commands.redo, UNCHANGED);
  type(session, 1, "x", visual);
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.visualText, "v");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.visualText, "");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "hi a");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "a");
  unchanged(session, session.commands.undo, UNCHANGED);
});

for (const direction of [-1, 1] as const) {
  test(`a ${direction === -1 ? "Backspace" : "Delete"} run groups across peer updates and replays its endpoint carets`, t => {
    const session = fromDocument({ A: "abcdef" });
    const peer = open({ kind: "state", state: session.encodeState() }, "Bob");
    t.after(session.close);
    t.after(peer.close);
    const erase = direction === -1 ? 3 : 2;
    const remove = (from: number, at: number) => {
      const before = from + (direction === -1 ? 1 : 0);
      const step = session.commands.deleteTextInRun.withSelection(anchor(session, before), anchor(session, from, from + 1), direction, at);
      written(step.result);
      step.recordAfter(anchor(session, from));
    };
    remove(2, 0);
    type(peer, 0, "X");
    Y.applyUpdate(session.ydoc, peer.encodeState(), "peer");
    remove(direction === -1 ? 2 : 3, 999);
    remove(direction === -1 ? 1 : 3, 1998);
    const after = direction === -1 ? "Xdef" : "Xabf";
    assert.equal(session.document().rows[0]?.audioText, after);
    for (const [press, text, offset] of [["undo", "Xabcdef", erase + 1], ["redo", after, direction === -1 ? 1 : 3]] as const) {
      const result = session.commands[press]();
      assert.equal(result.kind, "written");
      const point = { target: narration, offset };
      assert.deepEqual(result.selection, { anchor: point, head: point });
      assert.equal(session.document().rows[0]?.audioText, text);
      Y.applyUpdate(peer.ydoc, session.encodeState(), "peer");
      assert.equal(peer.document().rows[0]?.audioText, text);
    }
    unchanged(session, session.commands.redo, UNCHANGED);
  });
}

const deletionBoundaries: ReadonlyArray<readonly [
  name: string, intervene: (session: Session) => void, at?: number, direction?: -1 | 1, from?: number,
  target?: Parameters<typeof anchor>[3]
]> = [
  ["a one-second pause", () => {}, 1000],
  ["a displaced caret", () => {}, 1, 1, 1],
  ["a change of direction", () => {}, 1, -1, 1],
  ["a different beat", () => {}, 1, 1, 2, { beat: "B", cell: "narration" }],
  ["a different cell in the same beat", () => {}, 1, 1, 2, visual],
  ["a typed letter", session => type(session, 0, "X"), 1, 1, 3],
  ["a command", session => written(session.commands.setField(status, "ready"))],
  ["an explicit capture boundary", session => session.endTypingGroup()],
  ["an empty redo", session => unchanged(session, session.commands.redo, UNCHANGED)]
];

for (const [boundary, intervene, at = 1, direction = 1, from = 2, target = narration] of deletionBoundaries) {
  test(`a native deletion run ends at ${boundary}`, t => {
    const session = fromDocument({ A: "abcdef", B: "ghijkl" });
    t.after(session.close);
    if (target === visual) type(session, 0, "uvwxyz", visual);
    written(session.commands.deleteTextInRun(anchor(session, 2, 3), 1, 0));
    intervene(session);
    const before = session.document().rows;
    written(session.commands.deleteTextInRun(anchor(session, from, from + 1, target), direction, at));
    assert.notDeepEqual(session.document().rows, before);
    written(session.commands.undo());
    assert.deepEqual(session.document().rows, before);
  });
}

test("a non-typing edit separates the typing on both sides", t => {
  const session = fromDocument();
  t.after(session.close);
  type(session, 0, "x");
  written(session.commands.setField(status, "ready"));
  type(session, 1, "y");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "xa");
  assert.equal(session.document().rows[0]?.status, "ready");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "xa");
  assert.equal(session.document().rows[0]?.status, "todo");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "a");
});

test("typing in two beats of the same cell kind creates two undo steps", t => {
  const session = fromDocument();
  t.after(session.close);
  type(session, 0, "x");
  type(session, 0, "y", { ...narration, beat: "B" });
  written(session.commands.undo());
  assert.deepEqual(session.document().rows.map(row => row.audioText), ["xa", "b", "c"]);
  written(session.commands.undo());
  assert.deepEqual(session.document().rows.map(row => row.audioText), ["a", "b", "c"]);
});

test("an empty typing replacement preserves the preceding space boundary", t => {
  const session = fromDocument();
  t.after(session.close);
  type(session, 0, "x ");
  written(session.commands.typeText(anchor(session, 2, 3), "", {}));
  type(session, 2, "y");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "x ");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "a");
});

test("unchanged typing in another beat leaves the current capture intact", t => {
  const session = fromDocument();
  t.after(session.close);
  type(session, 0, "x");
  const other = anchor(session, 0, 0, { ...narration, beat: "B" });
  unchanged(session, () => session.commands.typeText(other, "", {}), UNCHANGED);
  type(session, 1, "y");
  written(session.commands.undo());
  assert.equal(session.document().rows[0]?.audioText, "a");
  unchanged(session, session.commands.undo, UNCHANGED);
});

for (const boundary of ["undo", "redo"] as const) {
  test(`an empty typing replacement starts with fresh word state after ${boundary}`, t => {
    const session = fromDocument();
    t.after(session.close);
    type(session, 0, "x ");
    if (boundary === "undo") {
      type(session, 2, "y ");
      written(session.commands.undo());
    } else {
      unchanged(session, session.commands.redo, UNCHANGED);
    }
    written(session.commands.typeText(anchor(session, 2, 3), "", {}));
    type(session, 2, "z");
    written(session.commands.undo());
    assert.equal(session.document().rows[0]?.audioText, "x a");
  });
}

test("both empty undo and empty redo stop capture before starting their press", t => {
  const session = fromDocument();
  t.after(session.close);
  const stop = t.mock.method(Y.UndoManager.prototype, "stopCapturing");
  unchanged(session, session.commands.undo, UNCHANGED);
  assert.equal(stop.mock.callCount(), 1);
  unchanged(session, session.commands.redo, UNCHANGED);
  assert.equal(stop.mock.callCount(), 2);
});

test("a taken minted ID refuses without writing until a local write advances the clock", t => {
  const client = 571;
  const taken = "c" + client.toString(36) + "-0";
  const comment = commentInput("anchor");
  const seed = open({
    kind: "document",
    document: { ...structureScript({ A: "a" }), comments: [{ ...commentInput(taken), replies: [] }] },
    conversion
  });
  t.after(seed.close);
  const copy = open({ kind: "state", state: seed.encodeState() });
  t.after(copy.close);
  copy.ydoc.clientID = client;
  for (let attempt = 0; attempt < 2; attempt++) {
    unchanged(copy, () => copy.commands.createComment(comment), { kind: "refused", reason: "taken" });
  }
  written(copy.commands.setField(status, "ready"));
  assert.deepEqual(copy.commands.createComment(comment), { kind: "written", created: taken.replace(/0$/, "1") });
});

test("body editing uses the session actor for comments and replies", t => {
  const author = fromDocument();
  t.after(author.close);
  const comment = author.commands.createComment(commentInput("anchor"));
  assert(comment.kind === "written");
  const reply = author.commands.createReply(comment.created, replyInput("reply"));
  assert(reply.kind === "written");
  const peer = open({ kind: "state", state: author.encodeState() }, "Bob");
  t.after(peer.close);
  for (const target of [{ comment: comment.created }, { comment: comment.created, reply: reply.created }]) {
    unchanged(peer, () => peer.commands.setCommentBody(target, "edited"), { kind: "refused", reason: "author" });
    written(author.commands.setCommentBody(target, "edited"));
    unchanged(author, () => author.commands.setCommentBody(target, "edited"), UNCHANGED);
  }
  assert.equal(author.document().comments[0]?.body, "edited");
  assert.equal(author.document().comments[0]?.replies?.[0]?.body, "edited");
});

for (const seed of [2, 19, 73, 108]) {
  test(`mixed session commands converge across three writers and a late joiner, seed ${seed}`, t => {
    const a = fromDocument(), state = a.encodeState();
    const copies = [a, open({ kind: "state", state }, "Bob"), open({ kind: "state", state }, "Carol")] as const;
    const [, b, c] = copies;
    const packets: { from: Session; update: Uint8Array }[] = [];
    for (const copy of copies) {
      t.after(copy.close);
      copy.ydoc.on("update", (update: Uint8Array, _origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
        if (transaction.local) packets.push({ from: copy, update });
      });
    }
    function exchange(): void {
      const pending = packets.splice(0);
      copies.forEach((copy, index) => {
        for (const update of arrangePackets(pending.filter(packet => packet.from !== copy).map(packet => packet.update), "shuffled", seed + index)) {
          Y.applyUpdate(copy.ydoc, update, "peer");
        }
      });
    }

    type(a, 0, "hello ");
    written(a.commands.undo());
    written(a.commands.redo());
    written(b.commands.formatText(anchor(b, 0, 1, { ...narration, beat: "B" }), { kind: "plain", mark: "b", on: true }));
    written(b.commands.setField(status, "ready"));
    written(b.commands.undo());
    written(c.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: "A" }));
    const comment = c.commands.createComment(commentInput("anchor"));
    assert(comment.kind === "written");
    exchange();
    for (const copy of copies) assert.equal(copy.document().rows.find(row => row.id === "A")?.status, "todo");

    const before = copies.map(copy => copy.document());
    unchanged(b, () => b.commands.deleteText(anchor(b, 0)), UNCHANGED);
    assert.deepEqual(packets, []);
    exchange();
    assert.deepEqual(copies.map(copy => copy.document()), before);

    written(a.commands.resolveComment({ comment: comment.created }, { by: "Alice", at: AT }));
    type(c, 0, "image", visual);
    written(b.commands.setField(status, "shot"));
    exchange();
    const late = open({ kind: "empty" }, "Late");
    t.after(late.close);
    Y.applyUpdate(late.ydoc, c.encodeState(), "peer");
    for (const copy of [...copies, late]) {
      const document = copy.document();
      assert.deepEqual(document.rows.map(({ id, audioText, visualText }) => [id, audioText, visualText]), [
        ["C", "c", ""], ["A", "hello a", "image"], ["B", "<strong>b</strong>", ""]
      ]);
      assert.equal(document.rows[1]?.status, "shot");
      assert.deepEqual(document.comments.map(({ id, body, resolved, resolvedBy }) => [id, body, resolved, resolvedBy]), [
        [comment.created, "original", true, "Alice"]
      ]);
      assert.deepEqual(document, a.document());
    }
    unchanged(late, late.commands.undo, UNCHANGED);
  });
}

test("an update scheduling failure leaves cleanup complete and is reported before the next write", async t => {
  const session = fromDocument(), changes: NativeSessionChange[] = [];
  t.after(session.close);
  session.subscribe(change => changes.push(change));
  const failure = new Error("scheduling failed");
  const schedule = t.mock.method(globalThis, "queueMicrotask", () => { throw failure; });
  type(session, 0, "x");
  schedule.mock.restore();
  const before = session.encodeState();
  assert.throws(() => session.commands.setField(status, "ready"), failure);
  assert.deepEqual(session.encodeState(), before);
  type(session, 1, "y");
  await Promise.resolve();
  assert.deepEqual(changes, [{ kind: "changed" }]);
  assert.equal(session.document().rows[0]?.audioText, "xya");
});
