import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import {
  addGalleryPicture, annotateGallerySlot, foldGallerySlots, moveGallerySlot, removeGalleryLink, removeGallerySlot, replaceGalleryPicture,
  rowSlots, setRowSlots, setVideoThumbnail, videoLinkKey
} from "../../../../src/core/document/gallery.ts";
import type { GalleryRow } from "../../../../src/core/document/gallery.ts";
import { setNativeField } from "../../../../src/adapters/collab/native/record-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { joinNativeRow, unjoinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { nativeGalleryOf } from "../../../../src/adapters/collab/native/values.ts";
import { MAX_MORE } from "../../../../src/core/document/gallery.ts";
import { IMAGE, freshRecordRead, recordCopies, recordRead, recordSnapshot, recordUndo, unchangedRecord } from "./record-harness.ts";

const WRITTEN = { kind: "written" };
const picture = (char: string) => ({ ...IMAGE, sha256: char.repeat(64) });
const POSTER = { href: "https://example.test/watch", poster: true };
const LINK = { href: "https://example.test/reference" };
const MARKS = [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 1] }];
const UPPER = { imageRef: picture("a"), imageName: "Alpha" };
const LOWER = { imageRef: picture("b"), imageName: "Bravo", imageLinks: [LINK], moreImages: [{ links: [POSTER] }, { imageRef: picture("c") }] };

type Edit = (row: GalleryRow) => boolean;

const EDITS: readonly { readonly name: string; readonly edit: Edit }[] = [
  { name: "add a picture", edit: row => addGalleryPicture(row, picture("d"), "Delta") !== -1 },
  { name: "remove the lower member's picture", edit: row => removeGallerySlot(row, 1) },
  { name: "remove the upper member's picture", edit: row => removeGallerySlot(row, 0) },
  { name: "reorder", edit: row => moveGallerySlot(row, 3, 1) },
  { name: "make a lower member's picture the cover", edit: row => moveGallerySlot(row, 1, 0) },
  { name: "replace a lower member's picture", edit: row => replaceGalleryPicture(row, 3, picture("e"), "Echo") },
  { name: "annotate a lower member's picture", edit: row => annotateGallerySlot(row, 1, picture("f"), picture("b"), MARKS) },
  { name: "set a video thumbnail", edit: row => setVideoThumbnail(row, videoLinkKey(POSTER), picture("9")) },
  { name: "remove a video link", edit: row => removeGalleryLink(row, 2, videoLinkKey(POSTER)) },
  { name: "remove a picture link", edit: row => removeGalleryLink(row, 1, videoLinkKey(LINK)) }
];

function joinedCopies(ids: readonly number[] = [4, 9]) {
  const copies = recordCopies(ids), [writer] = copies.scripts;
  assert.ok(writer);
  assert.deepEqual(setNativeField(writer, { kind: "gallery", id: "A" }, UPPER), WRITTEN);
  assert.deepEqual(setNativeField(writer, { kind: "gallery", id: "B" }, LOWER), WRITTEN);
  assert.deepEqual(joinNativeRow(writer, "B", "A", " "), WRITTEN);
  copies.net.settle();
  return copies;
}

function soloJoined(): GalleryRow {
  const upper: GalleryRow = { ...structuredClone(UPPER) }, lower: GalleryRow = { ...structuredClone(LOWER) };
  const merged: GalleryRow = { imageRef: null };
  setRowSlots(merged, foldGallerySlots(rowSlots(upper).concat(rowSlots(lower))));
  return merged;
}

function shownRow(script: NativeScript): GalleryRow {
  const row = script.reader.document().rows[0];
  assert.ok(row);
  return structuredClone(row) as GalleryRow;
}

function editRow(script: NativeScript, edit: Edit) {
  const row = shownRow(script);
  assert.ok(edit(row));
  return setNativeField(script, { kind: "gallery", id: "A" }, nativeGalleryOf(row));
}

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

for (const { name, edit } of EDITS) test("joined row gallery edit matches solo: " + name, () => {
  const { scripts, net } = joinedCopies(), [writer, receiver] = scripts;
  assert.ok(writer && receiver);
  try {
    const solo = soloJoined();
    assert.ok(edit(solo));
    const history = recordUndo(writer), before = recordRead(writer);
    assert.deepEqual(editRow(writer, edit), WRITTEN);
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

test("an unjoin after a joined gallery edit leaves the pictures with the upper beat, as a solo split does", () => {
  const { scripts: [script] } = joinedCopies([5]);
  assert.ok(script);
  try {
    assert.deepEqual(editRow(script, row => moveGallerySlot(row, 1, 0)), WRITTEN);
    const edited = rowSlots(shownRow(script));
    assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
    assert.deepEqual(rowSlots(script.reader.document().rows[0]), edited);
    assert.deepEqual(rowSlots(script.reader.document().rows[1]), []);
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

test("two writers editing one joined gallery at once keep one whole gallery on every copy", () => {
  for (const ids of [[4, 9], [9, 4]]) {
    const { scripts, net } = joinedCopies(ids), [left, right] = scripts;
    assert.ok(left && right);
    try {
      assert.deepEqual(editRow(left, row => addGalleryPicture(row, picture("d"), "Delta") !== -1), WRITTEN);
      assert.deepEqual(editRow(right, row => removeGallerySlot(row, 1)), WRITTEN);
      const winner = left.doc.clientID > right.doc.clientID ? left : right;
      const winning = rowSlots(shownRow(winner));
      net.settle();
      agreed(scripts);
      for (const script of scripts) assert.deepEqual(rowSlots(shownRow(script)), winning);
    } finally { for (const script of scripts) script.doc.destroy(); }
  }
});

test("a joined gallery edit against a concurrent unjoin loses no picture", () => {
  for (const ids of [[4, 9], [9, 4]]) {
    const { scripts, net } = joinedCopies(ids), [left, right] = scripts;
    assert.ok(left && right);
    try {
      assert.deepEqual(editRow(left, row => moveGallerySlot(row, 1, 0)), WRITTEN);
      assert.deepEqual(unjoinNativeRow(right, "B"), WRITTEN);
      net.settle();
      agreed(scripts);
      const shown = new Set(left.reader.document().rows.flatMap(row => rowSlots(row).map(slot => slot.ref?.sha256 ?? JSON.stringify(slot.links))));
      for (const slot of rowSlots(soloJoined())) assert.ok(shown.has(slot.ref?.sha256 ?? JSON.stringify(slot.links)));
    } finally { for (const script of scripts) script.doc.destroy(); }
  }
});
