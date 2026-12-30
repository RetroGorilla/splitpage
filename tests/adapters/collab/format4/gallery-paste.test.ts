import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { openLive } from "./fixtures.ts";
import { rowSlots } from "../../../../src/core/document/gallery.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { sharedState } from "../native/helpers.ts";
import { anchor, open as session } from "../native/restore-harness.ts";
import { structureScript } from "../native/structure-harness.ts";

type Galleries = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

function source(rows: Record<string, string>, galleries: Galleries = {}): Uint8Array {
  const document = structureScript(rows);
  return sharedState(migrateRows({ ...document, rows: document.rows.map(row => ({ ...row, ...galleries[row.id] })) }));
}

const picture = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
const state = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);

test("a caption and pictures commit together", t => {
  const peer = session(source({ A: "one" }));
  t.after(() => peer.close());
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
  assert.deepEqual(paste(Array.from({ length: 62 }, (_, i) => ({ ref: picture(i), name: "full" }))), { kind: "refused", reason: "gallery-full" });
  assert.deepEqual(state(peer.ydoc), before);
  assert.equal(updates, 0);
  assert.equal(peer.commands.undo().kind, "unchanged");
  assert.equal(paste([good, { ref: { ...picture(3), sha256: "" }, name: "broken" }, { ref: picture(2), name: "two" }]).kind, "written");
  assert.equal(updates, 1);
  const pasted = peer.document();
  assert.equal(pasted.rows[0]?.audioText, "oDeske");
  assert.deepEqual(pasted.rows[0]?.imageRef, picture(1));
  assert.deepEqual(rowSlots(pasted.rows[0]).map(slot => slot.ref), [picture(1), picture(2)]);
  const fresh = session(state(peer.ydoc), 1103);
  t.after(() => fresh.close());
  assert.deepEqual(fresh.document(), pasted);
  assert.equal(peer.commands.undo().kind, "written");
  assert.deepEqual(peer.document(), { ...original, rows: original.rows.map(row => ({ ...row, updatedAt: stamp.at, updatedBy: stamp.by })) });
  assert.equal(peer.commands.redo().kind, "written");
  assert.deepEqual(peer.document(), pasted);
});

test("pictures pasted with several beats commit in one step", t => {
  const peer = session(source({ A: "one" }));
  t.after(() => peer.close());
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

for (const empty of [false, true]) {
  test("a joined caption appends after both albums, empty " + empty, t => {
    const peer = session(source({ A: "one", B: "two" }, empty ? {} : { A: { imageRef: picture(1) }, B: { imageRef: picture(2) } }));
    t.after(() => peer.close());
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

for (const setup of ["links-first", "links-last", "only-links", "both-links"]) {
  test("a joined caption fills the cover without moving links, " + setup, t => {
    const link = (id: string) => ({ href: "https://example.test/" + id });
    const album = { imageRef: picture(1) };
    const links = (id: string) => ({ imageRef: null, imageLinks: [link(id)] });
    const peer = session(source({ A: "one", B: "two" }, {
      A: setup === "links-last" ? album : links("a"),
      ...setup !== "only-links" && { B: setup === "links-first" ? album : links("b") }
    }));
    t.after(() => peer.close());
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

for (const change of ["insert", "delete", "gallery"]) {
  test("a caption paste and a co-writer's change at the same moment both stay, " + change, t => {
    for (const [one, two] of [[4, 9], [9, 4]] as const) {
      const bytes = source({ A: "Hello" }), writer = openLive(bytes, one), peer = openLive(bytes, two);
      t.after(() => { writer.close(); peer.close(); });
      if (change === "gallery") {
        assert.equal(peer.commands.setField({ kind: "gallery", id: "A" }, { imageRef: picture(2) }).kind, "written");
      } else {
        const end = change === "delete" ? 1 : 0;
        assert.equal(peer.commands.replaceText(anchor(peer, 0, end), end ? [] : [{ text: "Z", marks: {} }]).kind, "written");
      }
      assert.equal(writer.commands.writerEdit.withSelection(anchor(writer, 1, 3), {
        splices: [{ id: "A", name: false, from: 1, to: 3, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }],
        pastedPictures: [{ ref: picture(1), name: "desk" }],
        marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
      }, { by: "Sam", at: "2026-11-19T10:00:00.000Z" }).result.kind, "written");
      const left = state(writer.ydoc), right = state(peer.ydoc);
      Y.applyUpdate(writer.ydoc, right, "peer");
      Y.applyUpdate(peer.ydoc, left, "peer");
      assert.deepEqual(writer.document(), peer.document());
      const row = writer.document().rows[0];
      assert.equal(row?.audioText, change === "insert" ? "ZHDesklo" : change === "delete" ? "Desklo" : "HDesklo");
      assert.deepEqual(rowSlots(row).map(slot => slot.ref?.sha256).sort(), (change === "gallery" ? [1, 2] : [1]).map(n => picture(n).sha256));
    }
  });
}

test("the editor updates individual items and Undo restores the previous cover", t => {
  const peer = session(source({ A: "one" }));
  t.after(() => peer.close());
  const field = { kind: "gallery", id: "A" } as const;
  const album = (n: number, other: number) => ({ imageRef: picture(n), moreImages: [{ imageRef: picture(other) }] });
  const fields = peer.ydoc.getMap("fields"), items = () => [...fields].flatMap(([key, value]) => key.endsWith("/owner") && value === "A" ? [key] : []).sort();
  const set = (value: object) => {
    assert.equal(peer.commands.setField(field, value).kind, "written");
    assert.deepEqual(peer.document().rows[0]?.imageRef, Reflect.get(value, "imageRef"));
  };
  set(album(1, 2));
  const keys = items();
  assert.equal(keys.length, 2);
  set(album(2, 1));
  assert.deepEqual(items(), keys, "swapping the cover keeps both pictures' records");
  set(album(3, 1));
  const replaced = items();
  set({ imageRef: picture(1) });
  assert.equal(peer.commands.undo().kind, "written");
  assert.deepEqual(peer.document().rows[0]?.imageRef, picture(3));
  assert.deepEqual(items(), replaced);
  assert.equal(peer.commands.redo().kind, "written");
  assert.deepEqual(peer.document().rows[0]?.imageRef, picture(1));
  const imageLinks = [{ name: "slides.pdf", size: 100 }];
  set({ imageRef: picture(1), imageLinks });
  set({ imageRef: null, imageLinks });
  assert.deepEqual(peer.document().rows[0]?.imageLinks, imageLinks);
});

test("the editor replaces a joined cover and Undo restores the contributor", t => {
  for (const birth of ["A", "B"]) {
    const peer = session(source({ A: "upper", B: "lower" }, { [birth]: { imageRef: picture(1) } }));
    t.after(() => peer.close());
    assert.equal(peer.commands.joinRow("B", "A", " ").kind, "written");
    assert.equal(peer.commands.setField({ kind: "gallery", id: "A" }, { imageRef: picture(2) }).kind, "written");
    assert.deepEqual(peer.document().rows[0]?.imageRef, picture(2));
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(peer.document().rows[0]?.imageRef, picture(1));
    assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(peer.document().rows.find(row => row.id === birth)?.imageRef, picture(1));
  }
});

test("undoing the removal of a beat brings back its drawn-on picture", t => {
  const peer = session(source({ A: "upper", B: "lower" }, { A: { imageRef: picture(1) } }));
  t.after(() => peer.close());
  const target = { kind: "gallery", id: "A" } as const;
  const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }];
  assert.equal(peer.commands.setField(target, { imageRef: picture(2) }).kind, "written");
  assert.equal(peer.commands.setField(target, { imageRef: picture(3), imageAnnotation: { imageRef: picture(2), marks } }).kind, "written");
  assert.equal(peer.commands.removeRows(["A"]).kind, "written");
  assert.deepEqual(peer.pictureReferences().required, []);
  assert.equal(peer.commands.undo().kind, "written");
  assert.deepEqual(peer.document().rows[0]?.imageRef, picture(3));
  assert.deepEqual(peer.document().rows[0]?.imageAnnotation, { imageRef: picture(2), marks });
});

for (const joined of [false, true]) {
  test("pasted video links and caption are atomic, joined " + joined, t => {
    const peer = session(source({ A: "one", B: "two" }, { B: { imageRef: picture(2) } }));
    t.after(() => peer.close());
    if (joined) assert.equal(peer.commands.joinRow("B", "A", " / ").kind, "written");
    const before = peer.document(), original = state(peer.ydoc);
    const urls = ["https://example.org/desk.mp4", "https://vimeo.com/123"];
    const paste = (links: string[], caption = true) => peer.commands.writerEdit({
      splices: caption ? [{ id: "A", name: false, from: 1, to: joined ? 7 : 2, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }] : [],
      pastedVideos: links,
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, { by: "Sam", at: "2026-11-19T10:00:00.000Z" });
    assert.deepEqual(paste(Array.from({ length: 62 }, (_, i) => "https://vimeo.com/" + i)), { kind: "refused", reason: "gallery-full" });
    assert.deepEqual(state(peer.ydoc), original);
    assert.equal(paste([...urls, "not-a-link", "file:///desk.mp4", ...urls]).kind, "written");
    const after = peer.document();
    assert.equal(after.rows[0]?.audioText, joined ? "oDeskwo" : "oDeske");
    assert.deepEqual(rowSlots(after.rows[0]).flatMap(slot => slot.links), urls.map(href => ({ href, poster: true })));
    const saved = state(peer.ydoc);
    paste(urls, false);
    assert.deepEqual(peer.document(), after);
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

for (const caption of [false, true]) {
  test("pasting a video keeps the links of both joined beats, caption " + caption, t => {
    const links = [{ href: "https://example.org/first" }, { href: "https://example.org/second" }];
    const peer = session(source({ A: "one", B: "two" }, { A: { imageLinks: [links[0]] }, B: { imageLinks: [links[1]] } }));
    t.after(() => peer.close());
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
    for (let i = 0; i < 2; i++) assert.equal(peer.commands.undo().kind, "written");
    assert.deepEqual(peer.document().rows.map(row => rowSlots(row).flatMap(slot => slot.links)), links.map(link => [link]));
  });
}
