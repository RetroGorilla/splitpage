import "./_dom.mjs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { bootApp, closeApp } from "./_app-boot.mjs";

window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { currentDocument, projectedSession } = await import("../bootstrap/wiring/session-owner.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { saveDoc, unsavedChanges } = await import("../bootstrap/wiring/save-owners.ts");
const { documentToFormat4 } = await import("../adapters/collab/format4/convert.ts");
const { setCellSelection } = await import("../features/common/cell-selection.ts");
const { settleBeforeCapture } = await import("../bootstrap/wiring/settle-document-input.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { scriptCellOf } = await import("../bootstrap/richtext.ts");
const { applyMerge } = await import("../bootstrap/wiring/document-merge.ts");

const damaged = JSON.stringify({ schema: 3, docId: "d" + "5".repeat(32), title: "Repeats", rows: [{ id: "r1", audioText: "one", visualText: "" }],
  people: [{ id: "a", name: "Ann" }, { id: "a", name: "Bob" }],
  comments: [{ id: "c", rowId: "r1", body: "first" }, { id: "c", rowId: "r1", body: "second" }],
  brollShots: [{ id: "s", name: "Steam", origin: "list" }, { id: "s", name: "Hands", origin: "list" }] });

function handleFor(text) {
  const writes = [];
  const file = new File([text], "repeats.splitpage", { lastModified: 1 });
  const handle = { kind: "file", name: file.name, getFile: async () => file, queryPermission: async () => "granted", requestPermission: async () => "granted",
    isSameEntry: async other => other === handle,
    createWritable: async () => { writes.push(1); return { write: async () => {}, close: async () => {} }; } };
  return { file, handle, writes };
}

test("a file with repeated ids opens on the native editor without a write, and saves after an edit a file that needs no repair", async () => {
  const errors = [];
  console.error = error => errors.push(String(error));
  const { file, handle, writes } = handleFor(damaged);
  assert.ok(await openDocument({ kind: "file", file, handle, options: { skipSnapshot: true } }));
  await new Promise(resolve => setTimeout(resolve, 2000));
  assert.deepEqual(errors, []);
  assert.ok(projectedSession(), "the native editor runs");
  assert.equal(writes.length, 0);
  assert.ok(!unsavedChanges(), "not marked edited");
  assert.equal(currentDocument().people.length, 2);
  document.querySelector("#rows .cell-editable[data-field=\"audioText\"]").focus();
  const cell = document.activeElement;
  setCellSelection(cell, 0, 0);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const typed = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Z" });
  Object.defineProperty(typed, "getTargetRanges", { value: () => [range] });
  cell.dispatchEvent(typed);
  settleBeforeCapture();
  assert.ok(unsavedChanges(), "the edit marks it edited");
  assert.equal(currentDocument().rows[0].audioText, "Zone");
  const saved = buildSplitpageFile(exportDocumentOf(currentDocument()));
  assert.ok(await openDocument({ kind: "file", file: new File([saved], "again.splitpage", { lastModified: 2 }), handle: null, options: { skipSnapshot: true } }));
  assert.ok(projectedSession(), "the saved file opens on the native editor");
  assert.deepEqual(errors, []);
  assert.equal(buildSplitpageFile(exportDocumentOf(currentDocument())), saved);
  const again = migrateRows(JSON.parse(saved));
  for (const list of ["people", "comments", "brollShots"]) {
    assert.equal(new Set(again[list].map(item => item.id)).size, 2, list);
  }
  assert.ok(documentToFormat4(migrateRows(JSON.parse(damaged)), scriptCellOf), "a shared script made from the file converts");
});

async function until(found, what) {
  for (let tries = 0; tries < 200; tries++) {
    const value = found();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail("never happened: " + what);
}

function diskFile(document) {
  const disk = { text: JSON.stringify(document), stamp: 1 };
  disk.handle = { kind: "file", name: "merge.splitpage", queryPermission: async () => "granted", requestPermission: async () => "granted",
    getFile: async () => new File([disk.text], "merge.splitpage", { lastModified: disk.stamp }),
    isSameEntry: async other => other === disk.handle,
    createWritable: async () => {
      const parts = [];
      return { write: async part => { parts.push(part); },
        close: async () => { disk.text = await new Blob(parts).text(); disk.stamp++; } };
    } };
  disk.changeOutside = change => {
    const next = JSON.parse(disk.text);
    change(next);
    disk.text = JSON.stringify(next);
    disk.stamp += 10;
  };
  return disk;
}

function typeZ() {
  document.querySelector("#rows .cell-editable[data-field=\"audioText\"]").focus();
  const cell = document.activeElement;
  setCellSelection(cell, 0, 0);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const typed = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Z" });
  Object.defineProperty(typed, "getTargetRanges", { value: () => [range] });
  cell.dispatchEvent(typed);
  settleBeforeCapture();
}

let scripts = 0;

async function editThenMerge(content, change) {
  const disk = diskFile({ schema: 3, docId: "d" + String(++scripts).padStart(32, "6"), title: "Merge", ...content });
  const file = await disk.handle.getFile();
  assert.ok(await openDocument({ kind: "file", file, handle: disk.handle, options: { skipSnapshot: true } }));
  assert.ok(projectedSession(), "the native editor runs");
  typeZ();
  disk.changeOutside(change);
  const before = disk.text;
  await saveDoc();
  const offer = await until(() => { const button = document.getElementById("file-conflict-merge"); return !button.hidden && button; }, "Merge them offered");
  offer.click();
  await until(() => !document.getElementById("merge-review-modal").hidden, "the review");
  const review = document.getElementById("merge-review-list").textContent;
  document.getElementById("merge-review-confirm").click();
  await until(() => currentDocument().rows[0].audioText.startsWith("Z") && currentDocument().title === JSON.parse(before).title, "merged");
  return { disk, review, saved: async () => {
    const stamp = disk.stamp;
    await saveDoc();
    await until(() => disk.stamp > stamp, "the merged file written");
    return migrateRows(JSON.parse(disk.text));
  } };
}

const KEYED = "<span class=\"broll-key\" data-broll-id=\"s\" contenteditable=\"false\">B-roll:</span> Hands";
const twoShots = () => ({ rows: [{ id: "r1", audioText: "one", visualText: KEYED }],
  brollShots: [{ id: "s", name: "Steam", notes: "a", origin: "list" }, { id: "s", name: "Hands", notes: "b", origin: "list" }] });
const notesByName = doc => doc.brollShots.map(shot => shot.name + " " + shot.notes).sort();

for (const [name, hands, change] of [
  ["after an unrelated outside change", "Hands", next => { next.title = "Renamed outside"; }],
  ["when the file on disk was repaired meanwhile", "Hands", next => {
    next.title = "Repaired outside";
    next.brollShots[0].id = "s-1";
  }],
  ["when the line was renamed outside", "Palms", next => {
    next.title = "Line renamed outside";
    next.rows[0].visualText = next.rows[0].visualText.replace("Hands", "Palms");
  }]
]) {
  test("two shots with one id keep their own notes through a merge " + name, async () => {
    const merged = await editThenMerge(twoShots(), change);
    assert.deepEqual(notesByName(currentDocument()), [hands + " b", "Steam a"]);
    assert.equal(currentDocument().brollShots.find(shot => shot.id === "s").notes, "b", "the line keeps its shot");
    assert.deepEqual(notesByName(await merged.saved()), [hands + " b", "Steam a"]);
  });
}

const twoThreads = () => ({ rows: [{ id: "r1", audioText: "one", visualText: "" }], comments: [
  { id: "c", rowId: "r1", body: "first", replies: [{ id: "p", body: "reply one" }, { id: "p", body: "reply two" }] },
  { id: "c", rowId: "r1", body: "second" }
] });
const words = doc => doc.comments.filter(comment => comment.kind !== "conflict")
  .map(comment => [comment.body, ...(comment.replies ?? []).map(reply => reply.body)]).sort();

for (const [what, change, expected] of [
  ["comment", next => { next.comments[0].body = "first, edited outside"; },
    [["first, edited outside", "reply one", "reply two"], ["second"]]],
  ["reply", next => { next.comments[0].replies[0].body = "reply one, edited outside"; },
    [["first", "reply one, edited outside", "reply two"], ["second"]]]
]) {
  test("an outside edit to the first repeated " + what + " survives a merge", async () => {
    const merged = await editThenMerge(twoThreads(), next => { next.title = "Edited " + what; change(next); });
    assert.match(merged.review, /edited outside/);
    assert.deepEqual(words(currentDocument()), expected);
    assert.deepEqual(words(await merged.saved()), expected);
  });
}

for (const [edited, note, expected] of [
  ["deleted", "a2", ["s Palms b", "s-1 Steam a2"]],
  ["renamed", "b2", ["s Palms b2"]]
]) {
  test(`a merge after one shot of a pair was deleted and the line's shot renamed keeps an outside edit to the ${edited} one`, () => {
    const script = content => ({ schema: 3, docId: "d" + "8".repeat(32), title: "Pair", ...content });
    const theirs = twoShots();
    theirs.brollShots[edited === "deleted" ? 0 : 1].notes = note;
    const mine = { rows: [{ id: "r1", audioText: "one", visualText: KEYED.replace("Hands", "Palms") }],
      brollShots: [{ id: "s", name: "Palms", notes: "b", origin: "list" }] };
    const merged = applyMerge({ base: script(twoShots()), mine: script(mine), theirs: script(theirs), mergeOnly: true }).state;
    assert.deepEqual(merged.brollShots.map(shot => [shot.id, shot.name, shot.notes].join(" ")).sort(), expected);
    assert.deepEqual(merged.comments, []);
  });
}
