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
const { unsavedChanges } = await import("../bootstrap/wiring/save-owners.ts");
const { documentToFormat4 } = await import("../adapters/collab/format4/convert.ts");
const { setCellSelection } = await import("../features/common/cell-selection.ts");
const { settleBeforeCapture } = await import("../bootstrap/wiring/settle-document-input.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { scriptCellOf } = await import("../bootstrap/richtext.ts");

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
