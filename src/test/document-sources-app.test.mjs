import "./_dom.mjs";
import { soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
import { historyOwner } from "../bootstrap/wiring/history.ts";
const listDocHistory = (...args) => historyOwner().listDocHistory(...args);
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { parseProjectFileState } = await import("../adapters/formats/project-file.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { documentSources, openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");

after(closeApp);

function script(title, digit) {
  return migrateRows({ title: title, docId: "d" + digit.repeat(32), rows: [{ id: "r1", visualText: "", audioText: title + ".", status: "todo" }] });
}

function splitpageFile(doc, name) {
  return new File([buildSplitpageFile(exportDocumentOf(doc))], name, { lastModified: 1 });
}

test("the built-in document sources are the project file and the import, newest first", () => {
  assert.deepEqual(documentSources().ids(), ["import", "project-file"]);
});

testOnBothEditors("opening a project file through the sources keeps the document it replaces in that document's history", async () => {
  const before = script("Before", soloFormat4Enabled() ? "a" : "3");
  openSoloDocument(before);
  replaceNarration("Edited before opening.");
  assert.equal(await openDocument({ kind: "file", file: splitpageFile(script("After", "4"), "after.splitpage"), handle: null, options: { silent: true } }), true);
  assert.equal(currentDocument().title, "After");
  const listed = await listDocHistory(before.docId);
  assert.ok(listed.entries.some((entry) => entry.label === "Before opening after.splitpage"), "the replaced document was kept");
});

testOnBothEditors("skipSnapshot opens without keeping the document it replaces", async () => {
  const before = script("Unkept", soloFormat4Enabled() ? "b" : "5");
  openSoloDocument(before);
  replaceNarration("Edited before opening.");
  await openDocument({ kind: "file", file: splitpageFile(script("Next", "6"), "next.splitpage"), handle: null, options: { skipSnapshot: true, silent: true } });
  const listed = await listDocHistory(before.docId);
  assert.ok(!listed.entries.some((entry) => entry.label === "Before opening next.splitpage"));
});

testOnBothEditors("a file opening that is already parsed adopts within the call, before its promise settles", async () => {
  openSoloDocument(script("Live", "7"));
  const file = splitpageFile(script("Parsed", "8"), "parsed.splitpage");
  const parsed = await parseProjectFileState(file);
  const opening = openDocument({ kind: "file", file: file, handle: null, parsed: parsed, options: { skipSnapshot: true, silent: true } });
  assert.equal(currentDocument().title, "Parsed", "the document was replaced before the call returned");
  assert.equal(await opening, true);
});

testOnBothEditors("an opening no source takes answers false and leaves the document alone", async () => {
  openSoloDocument(script("Stays", "9"));
  assert.equal(await openDocument({ kind: "nowhere" }), false);
  assert.equal(currentDocument().title, "Stays");
});
