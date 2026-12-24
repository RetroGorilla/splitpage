import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "../../src/test/_app-boot.mjs";
import { migrateRows } from "../../src/bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, noteMerged, noteReload } from "../../src/bootstrap/wiring/session-owner.ts";
import { historyOwner } from "../../src/bootstrap/wiring/history.ts";
import { restoreMergeSnapshot } from "../../src/bootstrap/wiring/session-merge.ts";
import { promptForWpm } from "../../src/bootstrap/wiring/title-chrome.ts";

await bootApp();
after(closeApp);

const id = "d" + "1".repeat(32);
const script = (title = "Speed box", docId = id) => migrateRows({ title, docId, wordsPerMinute: 150, rows: [
  { id: "r1", visualText: "", audioText: "This script stays open." }
] });
const box = () => document.getElementById("wpm-input") as HTMLInputElement | null;
const current = () => currentDocument() as unknown as { docId: string; title: string; wordsPerMinute: number };

function typeSpeed(): void {
  adoptReplacement(script());
  promptForWpm();
  const input = box();
  assert.ok(input);
  input.value = "200";
}

function setStillWrites(): void {
  assert.equal(current().docId, id);
  assert.equal(box()?.value, "200");
  document.getElementById("wpm-save")?.click();
  assert.equal(current().wordsPerMinute, 200);
}

test("a project reloaded from its own file keeps the reading speed box", () => {
  typeSpeed();
  adoptReplacement(script("Read again"), undefined, true);
  setStillWrites();
});

test("a merge from disk keeps the reading speed box", () => {
  typeSpeed();
  noteMerged("disk", script("Merged on disk"));
  setStillWrites();
});

test("imported text reloaded keeps the reading speed box", () => {
  typeSpeed();
  noteReload({ title: "Reloaded import", rows: script().rows });
  setStillWrites();
});

test("a version restore keeps the reading speed box", async () => {
  const saved = script("Saved version");
  adoptReplacement(saved);
  const ticket = historyOwner().captureSnapshot("Version", saved, { allowSeedSkip: false });
  assert.ok(ticket);
  assert.equal((await ticket.done).stored, true);
  typeSpeed();
  assert.equal(await restoreMergeSnapshot(ticket.id), "restored");
  assert.equal(current().title, "Saved version");
  setStillWrites();
});

test("another script closes the reading speed box without writing", () => {
  typeSpeed();
  adoptReplacement(script("Another", "d" + "2".repeat(32)));
  assert.equal(box(), null);
  assert.equal(current().wordsPerMinute, 150);
});
