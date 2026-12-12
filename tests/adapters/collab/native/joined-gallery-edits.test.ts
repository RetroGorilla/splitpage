import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import {
  MAX_MORE, addGalleryPicture, annotateGallerySlot, foldGallerySlots, moveGallerySlot, removeGalleryLink, removeGallerySlot, replaceGalleryPicture,
  rowSlots, setRowSlots, setVideoThumbnail, videoLinkKey
} from "../../../../src/core/document/gallery.ts";
import type { GalleryRow } from "../../../../src/core/document/gallery.ts";
import { NATIVE_GALLERY_ORDER, setNativeField } from "../../../../src/adapters/collab/native/record-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { joinNativeRow, unjoinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { nativeGalleryOf } from "../../../../src/adapters/collab/native/values.ts";
import { IMAGE, freshRecordRead, recordCopies, recordRead, recordSnapshot, recordUndo, unchangedRecord } from "./record-harness.ts";

const WRITTEN = { kind: "written" };
const picture = (char: string) => ({ ...IMAGE, sha256: char.repeat(64) });
const POSTER = { href: "https://example.test/watch", poster: true };
const LINK = { href: "https://example.test/reference" };
const MARKS = [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 1] }];
const UPPER = { imageRef: picture("a"), imageName: "Alpha", moreImages: [{ imageRef: picture("7"), name: "Seven" }] };
const LOWER = { imageRef: picture("b"), imageName: "Bravo", imageLinks: [LINK], moreImages: [{ links: [POSTER] }, { imageRef: picture("c") }] };

type Edit = (row: GalleryRow) => boolean;

const EDITS: readonly { readonly name: string; readonly edit: Edit; readonly touches: readonly string[] }[] = [
  { name: "add a picture", edit: row => addGalleryPicture(row, picture("d"), "Delta") !== -1, touches: ["B"] },
  { name: "remove the lower member's picture", edit: row => removeGallerySlot(row, 2), touches: ["B"] },
  { name: "remove the upper member's cover", edit: row => removeGallerySlot(row, 0), touches: ["A"] },
  { name: "reorder inside the lower member", edit: row => moveGallerySlot(row, 4, 2), touches: ["B"] },
  { name: "make the cover from the upper member", edit: row => moveGallerySlot(row, 1, 0), touches: ["A"] },
  { name: "replace a lower member's picture", edit: row => replaceGalleryPicture(row, 4, picture("e"), "Echo"), touches: ["B"] },
  { name: "annotate a lower member's picture", edit: row => annotateGallerySlot(row, 2, picture("f"), picture("b"), MARKS), touches: ["B"] },
  { name: "annotate the cover", edit: row => annotateGallerySlot(row, 0, picture("8"), picture("a"), MARKS), touches: ["A"] },
  { name: "set a video thumbnail", edit: row => setVideoThumbnail(row, videoLinkKey(POSTER), picture("9")), touches: ["B"] },
  { name: "remove a video link", edit: row => removeGalleryLink(row, 3, videoLinkKey(POSTER)), touches: ["B"] },
  { name: "remove a picture link", edit: row => removeGalleryLink(row, 2, videoLinkKey(LINK)), touches: ["B"] }
];

const MOVES: readonly { readonly name: string; readonly edit: Edit }[] = [
  { name: "make a lower member's picture the cover", edit: row => moveGallerySlot(row, 2, 0) },
  { name: "move an upper picture past a lower one", edit: row => moveGallerySlot(row, 1, 3) },
  { name: "move a lower picture before an upper one", edit: row => moveGallerySlot(row, 4, 1) }
];

function joinedCopies(ids: readonly number[] = [4, 9], upper: object = UPPER, lower: object = LOWER) {
  const copies = recordCopies(ids), [writer] = copies.scripts;
  assert.ok(writer);
  assert.deepEqual(setNativeField(writer, { kind: "gallery", id: "A" }, upper), WRITTEN);
  assert.deepEqual(setNativeField(writer, { kind: "gallery", id: "B" }, lower), WRITTEN);
  assert.deepEqual(joinNativeRow(writer, "B", "A", " "), WRITTEN);
  copies.net.settle();
  return copies;
}

function soloJoined(): GalleryRow {
  const merged: GalleryRow = { imageRef: null };
  setRowSlots(merged, foldGallerySlots(rowSlots(structuredClone(UPPER)).concat(rowSlots(structuredClone(LOWER)))));
  return merged;
}

function shownRow(script: NativeScript, index = 0): GalleryRow {
  const row = script.reader.document().rows[index];
  assert.ok(row);
  return structuredClone(row) as GalleryRow;
}

function editRow(script: NativeScript, edit: Edit) {
  const row = shownRow(script);
  assert.ok(edit(row));
  return setNativeField(script, { kind: "gallery", id: "A" }, nativeGalleryOf(row));
}

const stored = (script: NativeScript, id: string) => script.roots.beats.get(id)?.get("gallery");
const shas = (script: NativeScript) => new Set(script.reader.document().rows.flatMap(row => rowSlots(row).map(slot => slot.ref?.sha256[0])));

function agreed(scripts: readonly NativeScript[]): void {
  const [first] = scripts;
  assert.ok(first);
  for (const script of scripts) {
    assert.deepEqual(recordSnapshot(script), recordSnapshot(first));
    assert.deepEqual(recordRead(script), recordRead(first));
    assert.deepEqual(recordRead(script), freshRecordRead(script));
    assert.deepEqual(script.reader.problems(), []);
  }
}

test("a joined row shows the gallery a solo join makes", () => {
  const { scripts } = joinedCopies();
  try {
    for (const script of scripts) assert.deepEqual(rowSlots(shownRow(script)), rowSlots(soloJoined()));
  } finally { for (const script of scripts) script.doc.destroy(); }
});

for (const { name, edit, touches } of EDITS) test("joined row gallery edit matches solo and writes only its own member: " + name, () => {
  const { scripts, net } = joinedCopies(), [writer, receiver] = scripts;
  assert.ok(writer && receiver);
  try {
    const solo = soloJoined();
    assert.ok(edit(solo));
    const history = recordUndo(writer), before = recordRead(writer);
    const kept = Object.fromEntries(["A", "B"].map(id => [id, stored(writer, id)]));
    assert.deepEqual(editRow(writer, edit), WRITTEN);
    for (const id of ["A", "B"]) assert.equal(stored(writer, id) !== kept[id], touches.includes(id), id);
    net.settle();
    agreed(scripts);
    for (const script of scripts) {
      assert.deepEqual(rowSlots(shownRow(script)), rowSlots(solo));
      assert.deepEqual(migrateRows(structuredClone(script.reader.document())).rows[0], script.reader.document().rows[0]);
    }
    assert.ok(history.undo());
    net.settle();
    agreed(scripts);
    for (const script of scripts) assert.deepEqual(recordRead(script), before);
    assert.ok(history.redo());
    net.settle();
    agreed(scripts);
    for (const script of scripts) assert.deepEqual(rowSlots(shownRow(script)), rowSlots(solo));
  } finally { for (const script of scripts) script.doc.destroy(); }
});

for (const { name, edit } of MOVES) test("a joined row refuses to move a picture between members: " + name, () => {
  const { scripts: [script] } = joinedCopies([5]);
  assert.ok(script);
  try {
    unchangedRecord(script, () => editRow(script, edit), NATIVE_GALLERY_ORDER);
  } finally { script.doc.destroy(); }
});

test("an unjoin after a joined gallery edit leaves each member's pictures with its own beat", () => {
  const { scripts: [script] } = joinedCopies([5]);
  assert.ok(script);
  try {
    assert.deepEqual(editRow(script, row => moveGallerySlot(row, 4, 2)), WRITTEN);
    assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
    assert.deepEqual(rowSlots(shownRow(script, 0)).map(slot => slot.ref?.sha256[0]), ["a", "7"]);
    assert.deepEqual(rowSlots(shownRow(script, 1)).map(slot => slot.ref?.sha256[0] ?? "video"), ["c", "b", "video"]);
    assert.deepEqual(script.reader.problems(), []);
  } finally { script.doc.destroy(); }
});

test("a joined gallery edit that changes nothing writes nothing", () => {
  const { scripts: [script] } = joinedCopies([5]);
  assert.ok(script);
  try {
    unchangedRecord(script, () => setNativeField(script, { kind: "gallery", id: "A" }, nativeGalleryOf(shownRow(script))));
  } finally { script.doc.destroy(); }
});

test("a joined gallery edit is refused while a concurrent join hides pictures past the limit", () => {
  const { scripts, net } = recordCopies(), [left, right] = scripts;
  assert.ok(left && right);
  try {
    const refs = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ ...IMAGE, sha256: (from + i).toString(16).padStart(64, "0") }));
    const gallery = (pictures: readonly typeof IMAGE[]) => ({ imageRef: pictures[0], moreImages: pictures.slice(1).map(imageRef => ({ imageRef })) });
    const half = Math.ceil((MAX_MORE + 1) / 2);
    assert.deepEqual(setNativeField(left, { kind: "gallery", id: "A" }, gallery(refs(1, half))), WRITTEN);
    assert.deepEqual(setNativeField(left, { kind: "gallery", id: "B" }, gallery(refs(1000, MAX_MORE + 1 - half))), WRITTEN);
    net.settle();
    assert.deepEqual(joinNativeRow(left, "B", "A", " "), WRITTEN);
    assert.deepEqual(setNativeField(right, { kind: "gallery", id: "B" }, gallery(refs(1000, MAX_MORE + 2 - half))), WRITTEN);
    net.settle();
    for (const script of scripts) {
      assert.equal(rowSlots(shownRow(script)).length, MAX_MORE + 1);
      unchangedRecord(script, () => editRow(script, row => moveGallerySlot(row, 1, 0)), "value");
    }
  } finally { for (const script of scripts) script.doc.destroy(); }
});

for (const ids of [[4, 9], [9, 4]]) {
  test("edits to different members' pictures at once both survive " + ids.join(">"), () => {
    const { scripts, net } = joinedCopies(ids), [left, right] = scripts;
    assert.ok(left && right);
    try {
      assert.deepEqual(editRow(left, row => moveGallerySlot(row, 1, 0)), WRITTEN);
      assert.deepEqual(editRow(right, row => removeGallerySlot(row, 4)), WRITTEN);
      net.settle();
      agreed(scripts);
      for (const script of scripts) assert.deepEqual(rowSlots(shownRow(script)).map(slot => slot.ref?.sha256[0] ?? "video"), ["7", "a", "b", "video"]);
    } finally { for (const script of scripts) script.doc.destroy(); }
  });

  test("edits to the same member's pictures at once keep one whole member gallery " + ids.join(">"), () => {
    const { scripts, net } = joinedCopies(ids), [left, right] = scripts;
    assert.ok(left && right);
    try {
      assert.deepEqual(editRow(left, row => addGalleryPicture(row, picture("d"), "Delta") !== -1), WRITTEN);
      assert.deepEqual(editRow(right, row => removeGallerySlot(row, 2)), WRITTEN);
      const winner = left.doc.clientID > right.doc.clientID ? left : right, winning = stored(winner, "B");
      net.settle();
      agreed(scripts);
      for (const script of scripts) assert.equal(stored(script, "B"), winning);
    } finally { for (const script of scripts) script.doc.destroy(); }
  });

  for (const peerFirst of ["join", "unjoin"]) test(`a co-writer's picture added to the lower beat survives a joined edit (${peerFirst}) ` + ids.join(">"), () => {
    const { scripts, net } = recordCopies(ids), [author, peer] = scripts;
    assert.ok(author && peer);
    try {
      assert.deepEqual(setNativeField(author, { kind: "gallery", id: "A" }, { imageRef: picture("a") }), WRITTEN);
      assert.deepEqual(setNativeField(author, { kind: "gallery", id: "B" }, { imageRef: picture("b") }), WRITTEN);
      if (peerFirst === "unjoin") assert.deepEqual(joinNativeRow(author, "B", "A", " "), WRITTEN);
      net.settle();
      if (peerFirst === "join") assert.deepEqual(joinNativeRow(author, "B", "A", " "), WRITTEN);
      else assert.deepEqual(unjoinNativeRow(peer, "B"), WRITTEN);
      unchangedRecord(author, () => editRow(author, row => moveGallerySlot(row, 1, 0)), NATIVE_GALLERY_ORDER);
      assert.deepEqual(editRow(author, row => annotateGallerySlot(row, 0, picture("8"), picture("a"), MARKS)), WRITTEN);
      assert.deepEqual(setNativeField(peer, { kind: "gallery", id: "B" }, { imageRef: picture("b"), moreImages: [{ imageRef: picture("e") }] }), WRITTEN);
      net.settle();
      agreed(scripts);
      for (const script of scripts) {
        assert.deepEqual([...shas(script)].sort(), ["8", "b", "e"]);
        assert.deepEqual(script.reader.document().rows.flatMap(row => rowSlots(row).map(slot => slot.annotation?.imageRef.sha256[0] ?? "")), ["a", "", ""]);
      }
    } finally { for (const script of scripts) script.doc.destroy(); }
  });

  for (const { name, edit, undone, after } of [
    { name: "annotates the cover", edit: (row: GalleryRow) => annotateGallerySlot(row, 0, picture("8"), picture("a"), MARKS), undone: true, after: ["a", "b", "d"] },
    { name: "adds a picture", edit: (row: GalleryRow) => addGalleryPicture(row, picture("e"), "Echo") !== -1, undone: false, after: ["a", "b", "d", "e"] }
  ]) test(`an author's undo after a peer unjoins and adds a picture keeps every picture (author ${name}) ` + ids.join(">"), () => {
    const { scripts, net } = joinedCopies(ids, { imageRef: picture("a") }, { imageRef: picture("b") }), [author, peer] = scripts;
    assert.ok(author && peer);
    try {
      const history = recordUndo(author);
      assert.deepEqual(editRow(author, edit), WRITTEN);
      net.settle();
      assert.deepEqual(unjoinNativeRow(peer, "B"), WRITTEN);
      const lower = shownRow(peer, 1);
      assert.ok(addGalleryPicture(lower, picture("d"), "Delta") !== -1);
      assert.deepEqual(setNativeField(peer, { kind: "gallery", id: "B" }, nativeGalleryOf(lower)), WRITTEN);
      net.settle();
      assert.equal(history.undo() !== null, undone);
      net.settle();
      agreed(scripts);
      for (const script of scripts) assert.deepEqual([...shas(script)].sort(), after);
    } finally { for (const script of scripts) script.doc.destroy(); }
  });
}
