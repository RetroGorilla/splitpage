import { joinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { moveNativeHeading } from "../../../../src/adapters/collab/native/move-commands.ts";
import { createFirstNativeBeat } from "../../../../src/adapters/collab/native/insert-commands.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { archiveAt, archivedBeats, restoreArchived } from "../../../../src/core/document/archive.ts";
import { clearNativeField, setNativeField } from "../../../../src/adapters/collab/native/record-commands.ts";
import { typeNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { caret, copiesOf, structureScript } from "./structure-harness.ts";

after(() => { dom.window.close(); });

const target = { kind: "editor-beat", id: "B", field: "beatArchived" } as const;
const scene = { id: "H", name: "Ending", before: "B" };

test("archiving keeps a concurrent edit and restoring on the other copy returns the same beat", () => {
  const { net, all: [a, b] } = copiesOf(structureScript({ A: "a", B: "b", C: "c" }, {}, [scene]));
  assert.ok(a && b);
  assert.equal(setNativeField(a, target, true).kind, "written");
  assert.equal(typeNativeText(b, caret(b, "B", 1), "x", {}).kind, "written");
  net.settle();
  for (const copy of [a, b]) {
    const doc = copy.reader.document();
    assert.deepEqual(doc.rows.map(row => row.id), ["A", "C"]);
    assert.equal(archivedBeats(doc)[0]?.audioText, "bx");
  }
  assert.equal(clearNativeField(b, target).kind, "written");
  net.settle();
  for (const copy of [a, b]) {
    const doc = copy.reader.document();
    assert.deepEqual(doc.rows.map(row => row.id), ["A", "B", "C"]);
    assert.equal(doc.rows[1]?.audioText, "bx");
    assert.equal(doc.archivedBeats, undefined);
    assert.deepEqual(doc.sections, [{ id: "H", name: "Ending", firstSceneId: "B" }]);
    copy.close();
  }
});

test("a saved archive becomes restorable shared beats without duplicating them in metadata", () => {
  const doc = structureScript({ A: "a", B: "b", C: "c" }, {}, [scene]);
  archiveAt(doc, 1);
  archiveAt(doc, 1);
  const { all: [copy] } = copiesOf(doc, [2]);
  assert.ok(copy);
  assert.deepEqual(copy.reader.document().rows.map(row => row.id), ["A"]);
  assert.equal(archivedBeats(copy.reader.document()).length, 2);
  assert.doesNotMatch(String(copy.roots.meta.get("extra")), /archivedBeats/);
  assert.equal(clearNativeField(copy, target).kind, "written");
  assert.equal(clearNativeField(copy, { ...target, id: "C" }).kind, "written");
  assert.deepEqual(copy.reader.document().rows.map(row => row.id), ["A", "B", "C"]);
  assert.deepEqual(doc.rows.map(row => row.id), ["A"]);
  copy.close();
});

test("restoring falls back to the previous beat when the next beat was deleted", () => {
  const doc = structureScript({ A: "a", B: "b", C: "c", D: "d" });
  archiveAt(doc, 1);
  doc.rows.splice(1, 1);
  restoreArchived(doc, "B");
  assert.deepEqual(doc.rows.map(row => row.id), ["A", "B", "D"]);
  assert.equal(doc.archivedBeats, undefined);
});

function permutations(ids: string[]): string[][] {
  return ids.length ? ids.flatMap(id => permutations(ids.filter(other => other !== id)).map(rest => [id, ...rest])) : [[]];
}

test("adjacent archives restore in any order with their original scene boundaries", () => {
  const orders = permutations(["A", "B", "C", "D"]);
  for (const hide of orders) for (const show of orders) {
    const doc = structureScript({ A: "a", B: "b", C: "c", D: "d" }, {}, [scene, { id: "J", name: "Final", before: "D" }]);
    const sections = doc.sections;
    for (const id of hide) archiveAt(doc, doc.rows.findIndex(row => row.id === id));
    for (const id of show) restoreArchived(doc, id);
    assert.deepEqual(doc.rows.map(row => row.id), ["A", "B", "C", "D"], hide + " then " + show);
    assert.deepEqual(doc.sections, sections);
  }
});

test("a shared script with only archived beats accepts an undoable first beat", () => {
  const { all: [a], undo: [undo] } = copiesOf(structureScript({ B: "b" }), [2]);
  assert.ok(a && undo);
  assert.equal(setNativeField(a, target, true).kind, "written");
  assert.equal(createFirstNativeBeat(a, "new").kind, "written");
  assert.equal(a.reader.document().rows[0]?.audioText, "new");
  undo.undo();
  assert.equal(a.reader.document().rows.length, 0);
  assert.equal(archivedBeats(a.reader.document())[0]?.audioText, "b");
  undo.redo();
  assert.equal(a.reader.document().rows.length, 1);
  a.close();
});

test("visible neighbors join across an archive and undo together on both copies", () => {
  const { net, all: [a, b], undo: [undo] } = copiesOf(structureScript({ A: "a", B: "b", C: "c" }));
  assert.ok(a && b && undo);
  assert.equal(setNativeField(a, target, true).kind, "written");
  assert.equal(joinNativeRow(a, "C", "A", " ").kind, "written");
  net.settle();
  assert.deepEqual(b.reader.document().rows.map(row => row.audioText), ["a c"]);
  undo.undo();
  net.settle();
  assert.deepEqual(b.reader.document().rows.map(row => row.id), ["A", "C"]);
  undo.redo();
  net.settle();
  assert.equal(clearNativeField(b, target).kind, "written");
  net.settle();
  for (const copy of [a, b]) {
    assert.deepEqual(copy.reader.document().rows.map(row => row.audioText), ["a c", "b"]);
    copy.close();
  }
});

test("moving to the visible opening preserves its archived lead and undoes as one edit", () => {
  const { all: [a], undo: [undo] } = copiesOf(structureScript({ A: "a", B: "b", C: "c" }, {}, [{ ...scene, before: "C" }]), [2]);
  assert.ok(a && undo);
  const lead = { ...target, id: "A" };
  assert.equal(setNativeField(a, lead, true).kind, "written");
  assert.equal(moveNativeHeading(a, "H", { kind: "beat", id: "B" }, "O").kind, "written");
  assert.deepEqual(a.reader.document().rows.map(row => row.id), ["C", "B"]);
  undo.undo();
  assert.deepEqual(a.reader.document().rows.map(row => row.id), ["B", "C"]);
  undo.redo();
  assert.equal(clearNativeField(a, lead).kind, "written");
  assert.deepEqual(a.reader.document().rows.map(row => row.id), ["C", "A", "B"]);
  a.close();
});

test("typing reuses the archive until an archived row or its placement changes", () => {
  const { all: [a] } = copiesOf(structureScript({ A: "a", B: "b", C: "c" }, {}, [scene]), [2]);
  assert.ok(a);
  assert.equal(setNativeField(a, target, true).kind, "written");
  const original = a.reader.document();
  assert.equal(JSON.stringify(a.reader.document()), JSON.stringify(original));
  assert.equal(typeNativeText(a, caret(a, "A", 1), "x", {}).kind, "written");
  const edited = a.reader.document();
  assert.equal(edited.rows[0]?.audioText, "ax");
  assert.equal(edited.archivedBeats, original.archivedBeats);
  assert.equal(typeNativeText(a, caret(a, "B", 1), "y", {}).kind, "written");
  assert.equal(archivedBeats(a.reader.document())[0]?.audioText, "by");
  assert.equal(archivedBeats(original)[0]?.audioText, "b");
  a.close();
});

test("an archived lead follows edits to the visible heading while a fully hidden heading survives", () => {
  for (const change of ["remove", "rename", "hide"]) {
    const doc = structureScript({ A: "a", B: "b", C: "c" }, {}, [{ ...scene, before: "A" }]);
    archiveAt(doc, 0);
    if (change === "remove") delete doc.sections;
    else if (change === "rename") doc.sections = [{ id: "H", name: "Edited", firstSceneId: "B" }];
    else archiveAt(doc, 0);
    archiveAt(doc, doc.rows.length - 1);
    if (change === "remove") assert.equal(doc.sections, undefined);
    restoreArchived(doc, "A");
    assert.deepEqual(doc.sections, change === "remove" ? undefined :
      [{ id: "H", name: change === "rename" ? "Edited" : "Ending", firstSceneId: "A" }]);
  }
});
