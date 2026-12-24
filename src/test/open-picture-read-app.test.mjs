import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { documentTransitions, openDocument } from "../bootstrap/wiring/transition-owners.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=";
let next = 0;

function script(title, visualImage) {
  const docId = "d" + (++next).toString(16).padStart(32, "0");
  return { schema: 2, paragraphsDecided: true, docId, title, rows: [{ id: "r1", audioText: title, visualImage }] };
}

function project(title, text = JSON.stringify(script(title, PNG))) {
  return new File([text], title + ".splitpage");
}

function holdRead(file) {
  const read = file.text.bind(file);
  const { promise: arrived, resolve: arrive } = Promise.withResolvers();
  const { promise: released, resolve: release } = Promise.withResolvers();
  Object.defineProperty(file, "text", { value: async () => { arrive(); await released; return read(); } });
  return { arrived, release };
}

function open(file) {
  return openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
}

localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

testOnBothEditors("the order of competing opens still follows completion of their reads", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const slow = project("Slow");
  const read = holdRead(slow);
  t.after(read.release);
  const first = open(slow);
  await read.arrived;
  assert.equal(await open(project("Fast")), true);
  assert.equal(currentDocument().title, "Fast");
  read.release();
  assert.equal(await first, true);
  assert.equal(currentDocument().title, "Slow");
  assert.ok(currentDocument().rows[0].imageRef);
});

testOnBothEditors("edits made while reading a broken project stay in the live script", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const file = project("Broken", "{");
  const read = holdRead(file);
  t.after(read.release);
  const opening = open(file);
  await read.arrived;
  replaceNarration("Words typed while reading");
  read.release();
  assert.equal(await opening, false);
  assert.equal(currentDocument().rows[0].audioText, "Words typed while reading");
  assert.match(document.getElementById("toast-host").textContent, /Broken\.splitpage doesn't look like a Splitpage file/);
});

testOnBothEditors("a restore can land while a file is still being read", async t => {
  const original = migrateRows(script("Current"));
  openSoloDocument(original);
  const file = project("From file");
  const read = holdRead(file);
  t.after(read.release);
  const opening = open(file);
  await read.arrived;
  documentTransitions().restore({ from: { raw: { ...original, title: "Restored" } } });
  assert.equal(currentDocument().title, "Restored");
  read.release();
  assert.equal(await opening, true);
  assert.equal(currentDocument().title, "From file");
});
