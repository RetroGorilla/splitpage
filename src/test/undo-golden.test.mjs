import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION } from "../core/document/fields.ts";
import { STATE_FIELDS } from "../core/merge/state-fields.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { changedBetween } from "../application/editing/undo/history.ts";
import { assertGolden, goldenNames, jsonCopy } from "./golden-helpers.mjs";
import { loadTestDocument } from "./_document.mjs";
import { currentDocument, runCommand } from "../bootstrap/wiring/session-owner.ts";
import { ids } from "../bootstrap/wiring/ports/identity.ts";
import { updateTagsCommand } from "../application/commands/production-records.ts";
import { addTitleCommand, editTitleCommand } from "../application/commands/packaging.ts";
const flushEdits = () => undoOwner().flush();
const lastUndoEntry = () => undoOwner().last();
const noteEdit = () => undoOwner().noteEdit();
const undo = () => undoOwner().undo();
const undoSizes = () => undoOwner().sizes();

const at = (day) => "2026-04-" + String(day).padStart(2, "0") + "T09:00:00.000Z";

function fresh() {
  return migrateRows({
    schema: 2, title: "Undo", docId: "d" + "5".repeat(32), rev: 3, lastEditedBy: "Sam", lastEditedAt: at(1),
    wordsPerMinute: 150, personColors: { Sam: "#80BDFB" }, targetSeconds: 300,
    rows: [{ id: "r1", status: "todo", visualText: "Wide.", audioText: "Hello there.", updatedAt: at(1), updatedBy: "Sam" }],
    comments: [], people: [{ id: "p1", name: "Sam" }],
    productionTags: [{ id: "t_kettle", cat: "prop", name: "Kettle", owner: "", notes: "", status: "needed" }],
    brollShots: []
  });
}

const EDITS = [
  ["title", "changed", (s) => { s.title = "Undo, edited"; }],
  ["titleOrigin", "added", (s) => { s.titleOrigin = "file"; }],
  ["titleVersion", "added", (s) => { s.titleVersion = "v3"; }],
  ["docId", "changed", (s) => { s.docId = "d" + "6".repeat(32); }],
  ["rows", "a cell changed", (s) => { s.rows[0].audioText = "Hello again."; }],
  ["rows", "a row added", (s) => { s.rows.push({ id: "r2", status: "todo", visualText: "", audioText: "New.", imageRef: null, updatedAt: "", updatedBy: null }); }],
  ["comments", "one added", (s) => {
    s.comments.push({
      id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", quotedText: "", author: "Sam", body: "Look", resolved: false,
      resolvedBy: null, resolvedAt: null, assignee: "", createdAt: at(2), updatedAt: at(2), kind: "anchor", replies: []
    });
  }],
  ["people", "one added", (s) => { s.people.push({ id: "p2", name: "Ada" }); }],
  ["productionTags", "a status changed", (s) => { s.productionTags[0].status = "have"; }],
  ["brollShots", "one added", (s) => {
    s.brollShots.push({
      id: "bs_new", name: "Gulls", desc: "", status: "unshot", reshoot: false, notes: "", owner: "", audioRef: "",
      location: "", props: [], origin: "list"
    });
  }],
  ["wordsPerMinute", "changed", (s) => { s.wordsPerMinute = 180; }],
  ["rev", "changed", (s) => { s.rev = 4; }],
  ["lastEditedBy", "changed", (s) => { s.lastEditedBy = "Ada"; }],
  ["lastEditedAt", "changed", (s) => { s.lastEditedAt = at(3); }],
  ["personColors", "a colour changed", (s) => { s.personColors.Sam = "#F9B64F"; }],
  ["personColors", "removed", (s) => { delete s.personColors; }],
  ["targetSeconds", "changed", (s) => { s.targetSeconds = 420; }],
  ["targetSeconds", "removed", (s) => { delete s.targetSeconds; }],
  ["archivedBeats", "beat archived", (s) => { s.archivedBeats = [{ id: "old", audioText: "Earlier" }]; }],
  ["sections", "header added", (s) => { s.sections = [{ id: "s1", name: "Opening", firstSceneId: "r1" }]; }],
  ["paragraphsDecided", "sentence rule recorded", (s) => { s.paragraphsDecided = true; }],
  ["packaging", "a title added", (s) => { s.packaging = { thumbnails: [], titles: [{ id: "t1", text: "A title" }], pairs: [] }; }],
  ["schema", "changed", (s) => { s.schema = SCHEMA_VERSION + 1; }]
];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function unstamped(key, value) {
  if (key !== "rows" || !Array.isArray(value)) return value;
  return value.map((row) => Object.fromEntries(Object.entries(row).filter(([field]) => field !== "updatedAt" && field !== "updatedBy")));
}

test("undo golden: state-fields", () => {
  const out = EDITS.map(([key, label, edit]) => {
    loadTestDocument(fresh());
    const before = jsonCopy(currentDocument());
    edit(currentDocument());
    const touched = changedBetween(before, currentDocument());
    noteEdit();
    flushEdits();
    const entry = lastUndoEntry();
    const entries = undoSizes().undo;
    const r = undo();
    const after = currentDocument();
    return {
      key, edit: label, undoEntries: entries,
      steps: entry ? entry.steps.map((s) => s.op + (s.key ? ":" + s.key : "")) : [],
      undo: r.ok ? "applied" : r.empty ? "nothing to undo" : "refused: " + r.reason,
      restored: same(unstamped(key, after[key]), unstamped(key, before[key])),
      restamped: key === "rows" && !same(after[key], unstamped(key, after[key])) && !same(after[key], before[key]),
      changedBetween: { doc: Object.keys(touched.doc), rowFields: Object.keys(touched.rowFields), structure: touched.structure }
    };
  });
  const keys = STATE_FIELDS.map((f) => f.key);
  assert.deepEqual(keys.filter((k) => !EDITS.some((e) => e[0] === k)), [], "every STATE_FIELDS key has an edit");
  assertGolden("undo-state-fields", {
    undone: [...new Set(out.filter((o) => o.undoEntries).map((o) => o.key))],
    notUndone: [...new Set(out.filter((o) => !o.undoEntries).map((o) => o.key))],
    edits: out
  });
});

test("every undo fixture belongs to a test", () => {
  assert.deepEqual(goldenNames("undo-"), ["undo-state-fields"]);
});

test("a packaging command is one undo step, undone and redone", () => {
  loadTestDocument(fresh());
  const packaging = () => jsonCopy(currentDocument().packaging);
  assert.equal(runCommand(addTitleCommand("First idea", ids)).kind, "applied");
  flushEdits();
  const one = packaging();
  assert.equal(one.titles[0].text, "First idea");
  assert.equal(runCommand(editTitleCommand(one.titles[0].id, "Second idea")).kind, "applied");
  flushEdits();
  assert.equal(undo().ok, true);
  assert.deepEqual(packaging(), one);
  assert.equal(undo().ok, true);
  assert.equal("packaging" in currentDocument(), false);
  assert.equal(undoOwner().redo().ok, true);
  assert.deepEqual(packaging(), one);
  assert.equal(undoOwner().redo().ok, true);
  assert.equal(packaging().titles[0].text, "Second idea");
});

test("editing and clearing a tag path are undoable and redoable", () => {
  loadTestDocument(fresh());
  const tag = () => currentDocument().productionTags[0];
  const change = path => runCommand(updateTagsCommand([{ cat: "prop", name: "Kettle" }], { path }, ids));
  assert.equal(change("  assets/kettle.png  ").kind, "applied");
  assert.equal(tag().path, "assets/kettle.png");
  flushEdits();
  assert.equal(undo().ok, true);
  assert.equal(Object.hasOwn(tag(), "path"), false);
  assert.equal(undoOwner().redo().ok, true);
  assert.equal(tag().path, "assets/kettle.png");
  assert.equal(change(" ").kind, "applied");
  assert.equal(Object.hasOwn(tag(), "path"), false);
  flushEdits();
  assert.equal(undo().ok, true);
  assert.equal(tag().path, "assets/kettle.png");
  assert.equal(undoOwner().redo().ok, true);
  assert.equal(Object.hasOwn(tag(), "path"), false);
});
