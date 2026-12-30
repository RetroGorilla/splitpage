import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { archiveAt, archivedBeats, restoreArchived } from "../../../../src/core/document/archive.ts";
import type { ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { openLive } from "../format4/fixtures.ts";
import { sharedState } from "./helpers.ts";
import { anchor, written } from "./restore-harness.ts";
import { structureScript } from "./structure-harness.ts";

after(() => { dom.window.close(); });

const target = { kind: "editor-beat", id: "B", field: "beatArchived" } as const;
type Copy = ReturnType<typeof openLive>;

function copies(document: ValidatedDocument): [Copy, Copy, () => void] {
  const state = sharedState(document), a = openLive(state, 2), b = openLive(state, 3);
  return [a, b, () => {
    const left = a.encodeState(), right = b.encodeState();
    Y.applyUpdate(a.ydoc, right, "peer");
    Y.applyUpdate(b.ydoc, left, "peer");
    assert.deepEqual(a.document(), b.document());
  }];
}

const scene = { id: "H", name: "Ending", before: "B" };

test("archiving keeps a concurrent edit and restoring on the other copy returns the same beat", () => {
  const [a, b, settle] = copies(structureScript({ A: "a", B: "b", C: "c" }, {}, [scene]));
  written(a.commands.setField(target, true));
  written(b.commands.typeText(anchor(b, 1, 1, "B"), "x", {}));
  settle();
  for (const copy of [a, b]) {
    const doc = copy.document();
    assert.deepEqual(doc.rows.map(row => row.id), ["A", "C"]);
    assert.equal(archivedBeats(doc)[0]?.audioText, "bx");
  }
  written(b.commands.clearField(target));
  settle();
  for (const copy of [a, b]) {
    const doc = copy.document();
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
  const copy = openLive(sharedState(doc), 2);
  assert.deepEqual(copy.document().rows.map(row => row.id), ["A"]);
  assert.equal(archivedBeats(copy.document()).length, 2);
  assert.doesNotMatch(JSON.stringify(copy.ydoc.getMap("meta")), /archivedBeats/);
  written(copy.commands.clearField(target));
  written(copy.commands.clearField({ ...target, id: "C" }));
  assert.deepEqual(copy.document().rows.map(row => row.id), ["A", "B", "C"]);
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
  const a = openLive(sharedState(structureScript({ B: "b" })), 2);
  written(a.commands.setField(target, true));
  written(a.commands.createFirstBeat("new"));
  assert.equal(a.document().rows[0]?.audioText, "new");
  written(a.commands.undo());
  assert.equal(a.document().rows.length, 0);
  assert.equal(archivedBeats(a.document())[0]?.audioText, "b");
  written(a.commands.redo());
  assert.equal(a.document().rows.length, 1);
  a.close();
});

test("visible neighbors join across an archive and undo together on both copies", () => {
  const [a, b, settle] = copies(structureScript({ A: "a", B: "b", C: "c" }));
  written(a.commands.setField(target, true));
  written(a.commands.joinRow("C", "A", " "));
  settle();
  assert.deepEqual(b.document().rows.map(row => row.audioText), ["a c"]);
  written(a.commands.undo());
  settle();
  assert.deepEqual(b.document().rows.map(row => row.id), ["A", "C"]);
  written(a.commands.redo());
  settle();
  written(b.commands.clearField(target));
  settle();
  for (const copy of [a, b]) {
    assert.deepEqual(copy.document().rows.map(row => row.audioText), ["a c", "b"]);
    copy.close();
  }
});

test("moving to the visible opening preserves its archived lead and undoes as one edit", () => {
  const a = openLive(sharedState(structureScript({ A: "a", B: "b", C: "c" }, {}, [{ ...scene, before: "C" }])), 2);
  const lead = { ...target, id: "A" };
  written(a.commands.setField(lead, true));
  written(a.commands.moveHeading("H", { kind: "beat", id: "B" }, "O"));
  assert.deepEqual(a.document().rows.map(row => row.id), ["C", "B"]);
  written(a.commands.undo());
  assert.deepEqual(a.document().rows.map(row => row.id), ["B", "C"]);
  written(a.commands.redo());
  written(a.commands.clearField(lead));
  assert.deepEqual(a.document().rows.map(row => row.id), ["C", "A", "B"]);
  a.close();
});

test("typing reuses the archive until an archived row or its placement changes", () => {
  const [a, b, settle] = copies(structureScript({ A: "a", B: "b", C: "c" }, {}, [scene]));
  written(a.commands.setField(target, true));
  const original = a.document();
  written(a.commands.typeText(anchor(a, 1), "x", {}));
  const edited = a.document();
  assert.equal(edited.rows[0]?.audioText, "ax");
  assert.equal(edited.archivedBeats, original.archivedBeats);
  written(b.commands.typeText(anchor(b, 1, 1, "B"), "y", {}));
  settle();
  assert.equal(archivedBeats(a.document())[0]?.audioText, "by");
  assert.equal(archivedBeats(original)[0]?.audioText, "b");
  a.close();
  b.close();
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
