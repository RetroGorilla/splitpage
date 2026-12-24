import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { rowSlots } from "../../../../src/core/document/gallery.ts";
import { convertGalleryHead, galleryReturnStatus } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { encodeNativeGallery } from "../../../../src/adapters/collab/native/gallery.ts";
import { diffNativeSnapshots } from "../../../../src/adapters/collab/native/history-diff.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { openNativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { open, seed } from "./gallery-harness.ts";
import { anchor, open as session } from "./restore-harness.ts";
import { convertedScript } from "./helpers.ts";
import { join, structureScript } from "./structure-harness.ts";

const picture = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
const state = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);
const cut = (doc: Y.Doc) => Y.encodeSnapshotV2(Y.snapshot(doc));

test("a joined gallery opens in order, compares across formats and restores either cut without downgrading", t => {
  const old = convertedScript(structureScript({ A: "one", B: "two" }));
  const live = openNativeScript(new Y.Doc({ gc: false }));
  t.after(() => { old.close(); live.close(); });
  for (const [id, n] of [["A", 1], ["B", 3]] as const) {
    old.roots.beats.get(id)?.set("gallery", encodeNativeGallery({ imageRef: picture(n), moreImages: [{ imageRef: picture(n + 1) }] }));
  }
  join(old, "B", "A");
  const before = cut(old.doc), original = old.reader.document();
  const bytes = convertGalleryHead(state(old.doc), [before]).state;
  Y.applyUpdate(live.doc, bytes);
  assert.deepEqual(live.reader.document(), original);
  assert.deepEqual(new Set(live.reader.pictureReferences().required), new Set([1, 2, 3, 4].map(n => picture(n).sha256)));
  assert.equal(prepareNativeHistoryRestore(bytes, before).update, null);
  const title = live.roots.meta.get("title");
  assert.ok(title instanceof Y.Text);
  title.insert(0, "new ");
  const record = live.roots.beats.get("A");
  assert.ok(record);
  for (const key of [...record.keys()]) if (key.startsWith("g:p")) record.set("g:d:" + key.slice(2), true);
  const after = cut(live.doc), edited = live.reader.document();
  assert.deepEqual(edited.rows[0]?.imageRef, picture(3));
  assert.ok(diffNativeSnapshots(old.doc, live.doc).hashes.includes(picture(1).sha256));
  for (const [marker, expected] of [[before, original], [after, edited], [before, original]] as const) {
    const update = prepareNativeHistoryRestore(state(live.doc), marker).update;
    assert.ok(update);
    Y.applyUpdate(live.doc, update);
    assert.equal(live.roots.meta.get("format"), 2);
    assert.equal(galleryReturnStatus(state(live.doc), state(old.doc)), "covered");
    assert.ok([...live.roots.beats.values()].every(beat => !beat.has("gallery")));
    assert.deepEqual(live.reader.document(), expected);
  }
});

test("an edit on a transferred component refreshes the owner's cached picture and references", t => {
  const source = seed({}, { imageRef: picture(1) }), peer = open(source, 24);
  t.after(() => { peer.close(); source.close(); });
  peer.join();
  peer.split();
  const reader = peer.script.reader;
  assert.deepEqual(reader.document().rows[0]?.imageRef, picture(1));
  const target = peer.view("A").tiles[0]?.target;
  assert.ok(target);
  assert.equal(peer.edit(target, { kind: "replace", ref: picture(2), name: "new" }).kind, "written");
  assert.deepEqual(reader.document().rows[0]?.imageRef, picture(2));
  assert.deepEqual(reader.pictureReferences().required, [picture(2).sha256]);
  assert.equal(reader.document().rows[1]?.imageRef, null);
});

for (const items of [false, true]) test("a caption and pictures commit together with item galleries " + items, t => {
  const script = convertedScript(structureScript({ A: "one" }));
  const bytes = state(script.doc);
  const peer = session(items ? convertGalleryHead(bytes, []).state : bytes);
  t.after(() => { peer.close(); script.close(); });
  const stamp = { by: "Sam", at: "2026-11-19T10:00:00.000Z" };
  const paste = (images: { ref: ReturnType<typeof picture>; name: string }[], runs = [{ text: "Desk", marks: {} }]) =>
    peer.commands.writerEdit({
      splices: [{ id: "A", name: false, from: 1, to: 2, insert: [{ runs }] }], pastedPictures: images,
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, stamp);
  const original = peer.document();
  const before = state(peer.ydoc);
  let updates = 0;
  peer.ydoc.on("update", () => { updates++; });
  const good = { ref: picture(1), name: "one" };
  assert.equal(paste([good], []).kind, "refused");
  assert.equal(paste([good], [{ text: "", marks: {} }]).kind, "refused");
  for (const bad of [[], [good, { ref: { ...picture(2), sha256: "" }, name: "two" }],
    Array.from({ length: 62 }, (_, i) => ({ ref: picture(i), name: "full" }))]) {
    assert.equal(paste(bad).kind, "refused");
    assert.deepEqual(state(peer.ydoc), before);
    assert.equal(updates, 0);
  }
  assert.equal(peer.commands.undo().kind, "unchanged");
  assert.equal(paste([good, { ref: picture(2), name: "two" }]).kind, "written");
  assert.equal(updates, 1);
  const pasted = peer.document();
  assert.equal(pasted.rows[0]?.audioText, "oDeske");
  assert.deepEqual(pasted.rows[0]?.imageRef, picture(1));
  assert.deepEqual(rowSlots(pasted.rows[0])[1]?.ref, picture(2));
  const fresh = session(state(peer.ydoc), 1103);
  t.after(() => fresh.close());
  assert.deepEqual(fresh.document(), pasted);
  assert.equal(peer.commands.undo().kind, "written");
  assert.deepEqual(peer.document(), { ...original, rows: original.rows.map(row => ({ ...row, updatedAt: stamp.at, updatedBy: stamp.by })) });
  assert.equal(peer.commands.redo().kind, "written");
  assert.deepEqual(peer.document(), pasted);
});

for (const items of [false, true]) test("pictures pasted with several beats commit in one step with item galleries " + items, t => {
  const script = convertedScript(structureScript({ A: "one" }));
  const bytes = state(script.doc);
  const peer = session(items ? convertGalleryHead(bytes, []).state : bytes);
  t.after(() => { peer.close(); script.close(); });
  const stamp = { by: "Sam", at: "2026-11-19T10:00:00.000Z" };
  const paste = (into: string) => peer.commands.writerEdit({
    splices: [{ id: "A", name: false, from: 3, to: 3, insert: [{ runs: [{ text: " Desk", marks: { b: true } }] }, { boundary: "B", runs: [{ text: "Two", marks: {} }] }] }],
    pastedPictures: [{ ref: picture(1), name: "one" }], pastedInto: into,
    marks: [], create: [{ id: "B", parent: "A", narration: [], visual: [], fields: {} }], order: [{ kind: "beat", id: "A" }, { kind: "beat", id: "B" }],
    paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A", "B"]
  }, stamp);
  const before = state(peer.ydoc);
  assert.equal(paste("missing").kind, "refused");
  assert.deepEqual(state(peer.ydoc), before);
  assert.equal(paste("A").kind, "written");
  assert.deepEqual(peer.document().rows.map(row => [row.audioText, rowSlots(row).length]), [["one<strong> Desk</strong>", 1], ["Two", 0]]);
  assert.equal(peer.commands.undo().kind, "written");
  assert.deepEqual(peer.document().rows.map(row => [row.audioText, rowSlots(row).length]), [["one", 0]]);
});

for (const items of [false, true]) for (const empty of [false, true]) {
  test("a joined caption appends after both albums, empty " + empty + ", item galleries " + items, t => {
    const script = convertedScript(structureScript({ A: "one", B: "two" }));
    if (!empty) for (const [id, n] of [["A", 1], ["B", 2]] as const) {
      script.roots.beats.get(id)?.set("gallery", encodeNativeGallery({ imageRef: picture(n) }));
    }
    const bytes = state(script.doc);
    const peer = session(items ? convertGalleryHead(bytes, []).state : bytes);
    t.after(() => { peer.close(); script.close(); });
    assert.equal(peer.commands.joinRow("B", "A", " / ").kind, "written");
    const refs = () => rowSlots(peer.document().rows[0]).map(slot => slot.ref);
    const initial = refs();
    const paste = (from: number, to: number, extra = 0) => peer.commands.writerEdit({
      splices: [{ id: "A", name: false, from, to, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }],
      pastedPictures: [{ ref: picture(1), name: "existing" }, { ref: picture(3), name: "three" },
        ...Array.from({ length: extra }, (_, i) => ({ ref: picture(4 + i), name: "full" }))],
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, { by: "Sam", at: "2026-11-19T10:00:00.000Z" });
    const old = state(peer.ydoc);
    assert.equal(paste(1, 99).kind, "refused");
    assert.deepEqual(paste(2, 7, 60), { kind: "refused", reason: "gallery-full" });
    assert.deepEqual(state(peer.ydoc), old);
    assert.equal(paste(2, 7).kind, "written");
    assert.deepEqual(refs(), empty ? [picture(1), picture(3)] : [picture(1), picture(2), picture(3)]);
    assert.equal(peer.document().rows[0]?.audioText, "onDeskwo");
    const fresh = session(state(peer.ydoc), 1103);
    t.after(() => fresh.close());
    assert.deepEqual(fresh.document(), peer.document());
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(refs(), initial);
    assert.equal(peer.document().rows[0]?.audioText, "one / two");
    assert.equal(peer.commands.redo().kind, "written");
    assert.deepEqual(fresh.document(), peer.document());
  });
}

for (const items of [false, true]) for (const setup of ["links-first", "links-last", "only-links", "both-links"]) {
  test("a joined caption fills the cover without moving links, " + setup + ", item galleries " + items, t => {
    const script = convertedScript(structureScript({ A: "one", B: "two" }));
    const link = (id: string) => ({ href: "https://example.test/" + id });
    const album = { imageRef: picture(1) };
    const links = (id: string) => ({ imageRef: null, imageLinks: [link(id)] });
    script.roots.beats.get("A")?.set("gallery", encodeNativeGallery(setup === "links-last" ? album : links("a")));
    if (setup !== "only-links") {
      script.roots.beats.get("B")?.set("gallery", encodeNativeGallery(setup === "links-first" ? album : links("b")));
    }
    const bytes = state(script.doc);
    const peer = session(items ? convertGalleryHead(bytes, []).state : bytes);
    t.after(() => { peer.close(); script.close(); });
    assert.equal(peer.commands.joinRow("B", "A", " / ").kind, "written");
    const original = peer.document().rows[0];
    const before = rowSlots(original);
    const linksBefore = before[0]?.links;
    assert.deepEqual(linksBefore, setup === "both-links" ? [link("a"), link("b")] : [link(setup === "links-last" ? "b" : "a")]);
    let updates = 0;
    peer.ydoc.on("update", () => { updates++; });
    assert.equal(peer.commands.writerEdit({
      splices: [{ id: "A", name: false, from: 2, to: 7, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }],
      pastedPictures: [2, 3].map(n => ({ ref: picture(n), name: "shot" + n })),
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, { by: "Sam", at: "2026-11-19T10:00:00.000Z" }).kind, "written");
    assert.equal(updates, 1);
    const pasted = peer.document(), slots = rowSlots(pasted.rows[0]);
    assert.equal(pasted.rows[0]?.audioText, "onDeskwo");
    const ids = setup === "links-first" ? [2, 1, 3] : setup === "links-last" ? [1, 2, 3] : [2, 3];
    assert.deepEqual(slots.map(slot => slot.ref), ids.map(n => picture(n)));
    assert.deepEqual(slots[0]?.links, linksBefore);
    assert.deepEqual(slots.slice(1).flatMap(slot => slot.links), []);
    const fresh = session(state(peer.ydoc), 1103);
    t.after(() => fresh.close());
    assert.deepEqual(fresh.document(), pasted);
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(rowSlots(peer.document().rows[0]), before);
    assert.equal(peer.document().rows[0]?.audioText, original?.audioText);
    assert.equal(peer.commands.redo().kind, "written");
    assert.deepEqual(peer.document(), pasted);
  });
}

for (const items of [false, true]) for (const change of ["insert", "delete", "gallery", "duplicate"]) {
  test("caption paste checks transaction entry, peer " + change + ", item galleries " + items, t => {
    const script = convertedScript(structureScript({ A: "Hello" }));
    const original = state(script.doc);
    const bytes = items ? convertGalleryHead(original, []).state : original;
    const writer = session(bytes), peer = session(bytes, 1103);
    t.after(() => { writer.close(); peer.close(); script.close(); });
    const selected = anchor(writer, 1, 3);
    if (change === "gallery") {
      assert.equal(peer.commands.setField({ kind: "gallery", id: "A" }, { imageRef: picture(2) }).kind, "written");
    } else if (change !== "duplicate") {
      const end = change === "delete" ? 1 : 0;
      assert.equal(peer.commands.replaceText(anchor(peer, 0, end), end ? [] : [{ text: "Z", marks: {} }]).kind, "written");
    }
    const update = state(peer.ydoc);
    writer.ydoc.once("beforeTransaction", () => { Y.applyUpdate(writer.ydoc, update, "remote"); });
    const step = writer.commands.writerEdit.withSelection(selected, {
      splices: [{ id: "A", name: false, from: 1, to: 3, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }],
      pastedPictures: [{ ref: picture(1), name: "desk" }],
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, { by: "Sam", at: "2026-11-19T10:00:00.000Z" });
    if (change === "duplicate") {
      assert.equal(step.result.kind, "written");
      assert.equal(writer.document().rows[0]?.audioText, "HDesklo");
      assert.deepEqual(writer.document().rows[0]?.imageRef, picture(1));
    } else {
      assert.deepEqual(writer.document(), peer.document());
      assert.deepEqual(state(writer.ydoc), update);
      assert.deepEqual(step.result, { kind: "refused", reason: "range" });
    }
  });
}

test("the editor updates individual items and Undo restores the previous cover", t => {
  const script = convertedScript(structureScript({ A: "one" }));
  const peer = session(convertGalleryHead(state(script.doc), []).state);
  t.after(() => { peer.close(); script.close(); });
  assert.ok(peer.isStoredScript());
  const field = { kind: "gallery", id: "A" } as const;
  const album = (n: number, other: number) => ({ imageRef: picture(n), moreImages: [{ imageRef: picture(other) }] });
  const beat = peer.ydoc.getMap<Y.Map<unknown>>("beats").get("A");
  assert.ok(beat);
  const set = (value: object) => {
    assert.equal(peer.commands.setField(field, value).kind, "written");
    assert.equal(beat.has("gallery"), false);
    assert.deepEqual(peer.document().rows[0]?.imageRef, Reflect.get(value, "imageRef"));
  };
  set(album(1, 2));
  const keys = [...beat.keys()].filter(key => key.startsWith("g:p"));
  assert.equal(keys.length, 2);
  set(album(2, 1));
  set(album(3, 1));
  set({ imageRef: picture(1) });
  assert.equal(peer.commands.undo().kind, "written");
  assert.deepEqual(peer.document().rows[0]?.imageRef, picture(3));
  assert.deepEqual([...beat.keys()].filter(key => key.startsWith("g:p")), keys);
  assert.equal(peer.commands.redo().kind, "written");
  assert.deepEqual(peer.document().rows[0]?.imageRef, picture(1));
  const imageLinks = [{ name: "slides.pdf", size: 100 }];
  set({ imageRef: picture(1), imageLinks });
  set({ imageRef: null, imageLinks });
  assert.deepEqual(peer.document().rows[0]?.imageLinks, imageLinks);
});

test("a pre-conversion restore retains later item records without showing the new beat or losing its image", t => {
  const original = convertedScript(structureScript({ A: "first" }));
  const old = cut(original.doc), peer = session(convertGalleryHead(state(original.doc), [old]).state);
  t.after(() => { peer.close(); original.close(); });
  const made = peer.commands.splitRow(anchor(peer, 2));
  assert.equal(made.kind, "written");
  assert.ok(made.created);
  assert.equal(peer.commands.setField({ kind: "gallery", id: made.created }, { imageRef: picture(4) }).kind, "written");
  const later = cut(peer.ydoc);
  const restore = (marker: Uint8Array) => {
    const update = prepareNativeHistoryRestore(peer.encodeState(), marker).update;
    assert.ok(update);
    Y.applyUpdate(peer.ydoc, update);
    assert.equal(peer.ydoc.getMap("meta").get("format"), 2);
  };
  restore(old);
  assert.deepEqual(peer.document().rows.map(row => row.id), ["A"]);
  assert.deepEqual(peer.pictureReferences().required, []);
  assert.ok(peer.pictureReferences().tracked.includes(picture(4).sha256));
  restore(later);
  assert.deepEqual(peer.document().rows[1]?.imageRef, picture(4));
});

test("the editor replaces a joined cover and Undo restores the contributor", t => {
  for (const birth of ["A", "B"]) {
    const original = convertedScript(structureScript({ A: "upper", B: "lower" }));
    original.roots.beats.get(birth)?.set("gallery", encodeNativeGallery({ imageRef: picture(1) }));
    const peer = session(convertGalleryHead(state(original.doc), []).state);
    t.after(() => { peer.close(); original.close(); });
    assert.equal(peer.commands.joinRow("B", "A", " ").kind, "written");
    assert.equal(peer.commands.setField({ kind: "gallery", id: "A" }, { imageRef: picture(2) }).kind, "written");
    assert.deepEqual(peer.document().rows[0]?.imageRef, picture(2));
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(peer.document().rows[0]?.imageRef, picture(1));
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(peer.document().rows.find(row => row.id === birth)?.imageRef, picture(1));
  }
});

test("removed beats track original, replacement and annotation bytes after reopen", t => {
  const original = convertedScript(structureScript({ A: "upper", B: "lower" }));
  original.roots.beats.get("A")?.set("gallery", encodeNativeGallery({ imageRef: picture(1) }));
  const peer = session(convertGalleryHead(state(original.doc), []).state);
  t.after(() => { peer.close(); original.close(); });
  const target = { kind: "gallery", id: "A" } as const;
  const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }];
  assert.equal(peer.commands.setField(target, { imageRef: picture(2) }).kind, "written");
  assert.equal(peer.commands.setField(target, { imageRef: picture(3), imageAnnotation: { imageRef: picture(2), marks } }).kind, "written");
  assert.equal(peer.commands.removeRows(["A"]).kind, "written");
  const reopened = session(peer.encodeState(), 1132);
  t.after(() => reopened.close());
  for (const copy of [peer, reopened]) {
    const refs = copy.pictureReferences();
    assert.deepEqual(refs.required, []);
    assert.deepEqual(refs.tracked.sort(), [1, 2, 3].map(n => picture(n).sha256));
  }
  assert.equal(peer.commands.undo().kind, "written");
  assert.deepEqual(peer.document().rows[0]?.imageRef, picture(3));
});

test("putting back one joined member recovers its own picture and links once", t => {
  const original = convertedScript(structureScript({ A: "top", B: "bottom", C: "end" }));
  const imageLinks = [{ href: "https://example.test/clip" }];
  original.roots.beats.get("B")?.set("gallery", encodeNativeGallery({ imageRef: picture(6), imageLinks }));
  const peer = session(convertGalleryHead(state(original.doc), []).state);
  t.after(() => { peer.close(); original.close(); });
  assert.equal(peer.commands.joinRow("B", "A", " ").kind, "written");
  const saved = peer.historyOutline().flatMap(entry => "beat" in entry ? [entry.beat] : []);
  assert.ok(!saved[0]?.fields.imageRef);
  const beat = saved.find(entry => entry.id === "B");
  assert.ok(beat);
  assert.deepEqual(beat.fields.imageRef, picture(6));
  assert.deepEqual(beat.fields.imageLinks, imageLinks);
  const result = peer.commands.putBack(beat);
  assert.equal(result.kind, "written");
  const restored = peer.document().rows.find(row => row.id === result.created);
  assert.deepEqual(restored?.imageRef, picture(6));
  assert.deepEqual(restored?.imageLinks, imageLinks);
});

test("chained joins put the original gallery back with its birth beat", t => {
  const original = convertedScript(structureScript({ A: "top", B: "middle", C: "bottom", D: "end" }));
  const imageLinks = [{ href: "https://example.test/clip" }];
  original.roots.beats.get("C")?.set("gallery", encodeNativeGallery({ imageRef: picture(3), imageLinks }));
  const peer = session(convertGalleryHead(state(original.doc), []).state);
  t.after(() => { peer.close(); original.close(); });
  assert.equal(peer.commands.joinRow("C", "B", " ").kind, "written");
  assert.equal(peer.commands.joinRow("B", "A", " ").kind, "written");
  const saved = peer.historyOutline().flatMap(entry => "beat" in entry ? [entry.beat] : []);
  assert.deepEqual(saved.filter(beat => beat.fields.imageRef).map(beat => beat.id), ["C"]);
  const beat = saved.find(entry => entry.id === "C");
  assert.ok(beat);
  const result = peer.commands.putBack(beat);
  assert.equal(result.kind, "written");
  const restored = peer.document().rows.find(row => row.id === result.created);
  assert.deepEqual(restored?.imageRef, picture(3));
  assert.deepEqual(restored?.imageLinks, imageLinks);
});

for (const items of [false, true]) for (const joined of [false, true]) {
  test("pasted video links and caption are atomic, item galleries " + items + ", joined " + joined, t => {
    const script = convertedScript(structureScript({ A: "one", B: "two" }));
    script.roots.beats.get("B")?.set("gallery", encodeNativeGallery({ imageRef: picture(2) }));
    const bytes = state(script.doc);
    const peer = session(items ? convertGalleryHead(bytes, []).state : bytes);
    t.after(() => { peer.close(); script.close(); });
    if (joined) assert.equal(peer.commands.joinRow("B", "A", " / ").kind, "written");
    const before = peer.document(), original = state(peer.ydoc);
    const urls = ["https://example.org/desk.mp4", "https://vimeo.com/123"];
    const paste = (links: string[], caption = true) => peer.commands.writerEdit({
      splices: caption ? [{ id: "A", name: false, from: 1, to: joined ? 7 : 2, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }] : [],
      pastedVideos: links,
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, { by: "Sam", at: "2026-11-19T10:00:00.000Z" });
    for (const invalid of [[], [...urls, "not-a-link"], ["file:///desk.mp4"]]) assert.equal(paste(invalid).kind, "refused");
    assert.deepEqual(paste(Array.from({ length: 62 }, (_, i) => "https://vimeo.com/" + i)), { kind: "refused", reason: "gallery-full" });
    assert.deepEqual(state(peer.ydoc), original);
    assert.equal(paste([...urls, ...urls]).kind, "written");
    const after = peer.document();
    assert.equal(after.rows[0]?.audioText, joined ? "oDeskwo" : "oDeske");
    assert.deepEqual(rowSlots(after.rows[0]).flatMap(slot => slot.links), urls.map(href => ({ href, poster: true })));
    const saved = state(peer.ydoc);
    assert.equal(paste(urls, false).kind, "unchanged");
    assert.deepEqual(state(peer.ydoc), saved);
    const fresh = session(saved, 1103);
    t.after(() => fresh.close());
    assert.deepEqual(fresh.document(), after);
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(peer.document(), { ...before, rows: before.rows.map(row => row.id === "A"
      ? { ...row, updatedAt: "2026-11-19T10:00:00.000Z", updatedBy: "Sam" } : row) });
    assert.equal(peer.commands.redo().kind, "written");
    assert.deepEqual(peer.document(), after);
  });
}

for (const items of [false, true]) for (const caption of [false, true]) {
  test("pasting a video keeps both joined link contributors, items " + items + ", caption " + caption, t => {
    const script = convertedScript(structureScript({ A: "one", B: "two" }));
    const links = [{ href: "https://example.org/first" }, { href: "https://example.org/second" }];
    for (const [i, id] of ["A", "B"].entries()) {
      script.roots.beats.get(id)?.set("gallery", encodeNativeGallery({ imageLinks: [links[i]] }));
    }
    const bytes = state(script.doc);
    const peer = session(items ? convertGalleryHead(bytes, []).state : bytes);
    t.after(() => { peer.close(); script.close(); });
    assert.equal(peer.commands.joinRow("B", "A", " / ").kind, "written");
    const before = peer.document().rows[0], video = { href: "https://example.org/desk.mp4", poster: true };
    const other = session(state(peer.ydoc), 1103);
    t.after(() => other.close());
    assert.equal(peer.commands.writerEdit({
      splices: caption ? [{ id: "A", name: false, from: 0, to: 3, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }] : [],
      pastedVideos: [video.href],
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, { by: "Sam", at: "2026-11-19T10:00:00.000Z" }).kind, "written");
    const after = peer.document(), slots = rowSlots(after.rows[0]);
    assert.equal(after.rows[0]?.audioText, caption ? "Desk / two" : "one / two");
    assert.equal(slots.length, 1);
    assert.deepEqual(slots[0]?.links.filter(link => !link.poster), links);
    assert.deepEqual(slots[0]?.links.filter(link => link.poster), [video]);
    Y.applyUpdate(other.ydoc, state(peer.ydoc));
    assert.deepEqual(other.document(), after);
    const fresh = session(state(peer.ydoc), 1104);
    t.after(() => fresh.close());
    assert.deepEqual(fresh.document(), after);
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(rowSlots(peer.document().rows[0]), rowSlots(before));
    assert.equal(peer.document().rows[0]?.audioText, before?.audioText);
    assert.equal(peer.commands.redo().kind, "written");
    assert.deepEqual(peer.document(), after);
    assert.deepEqual(peer.historyOutline().flatMap(entry => "beat" in entry
      ? [rowSlots(entry.beat.fields).flatMap(slot => slot.links.filter(link => !link.poster))] : []), links.map(link => [link]));
    assert.equal(peer.commands.unjoinRow("B").kind, "written");
    assert.deepEqual(peer.document().rows.map(row => rowSlots(row).flatMap(slot => slot.links.filter(link => !link.poster))),
      items ? [links, []] : links.map(link => [link]));
  });
}
