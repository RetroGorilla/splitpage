import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { startDocumentChrome } from "../../../src/features/title/document-chrome.ts";
import type { DocumentChromeControl, DocumentChromePorts } from "../../../src/features/title/ports.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeDocument, fakeEdits, fakeNotices } from "../fakes.ts";
import { PERSON_COLORS } from "../../../src/core/document/person-colors.ts";

function setup() {
  document.body.innerHTML = '<button id="identity-chip"><span class="identity-dot"></span><span id="identity-name"></span></button><button id="runtime-chip"></button><button id="length-status"></button>';
  let name = "";
  let colour = "";
  const edits = fakeEdits();
  const notices = fakeNotices();
  const doc = migrateRows({ title: "Test", wordsPerMinute: 120, targetSeconds: 60, rows: [] }, fakeMigration().ports);
  const reader = fakeDocument(doc);
  const ports: DocumentChromePorts = {
    document: reader.document,
    preferences: {
      commentAuthor: () => name, myColor: () => colour,
      setCommentAuthor: (value) => { name = value; }, setMyColor: (value) => { colour = value || ""; },
      nameOf: () => "commentAuthor"
    },
    personColors: { personColor: () => PERSON_COLORS[0] ?? "" },
    edits: edits.edits, notices: notices.notices, documentSetting: () => null
  };
  const owner: DocumentChromeControl = startDocumentChrome(ports);
  return { owner, edits, notices, reader, name: () => name, colour: () => colour };
}

test("the identity chip, name and colour controls read and change their named ports", () => {
  const f = setup();
  f.owner.updateIdentityChip();
  assert.equal(document.getElementById("identity-name")?.textContent, "Set your name");
  assert.ok(document.getElementById("identity-chip")?.classList.contains("unnamed"));
  f.owner.promptForName();
  const input = document.getElementById("identity-input") as HTMLInputElement;
  input.value = "  Ann  ";
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(f.name(), "Ann");
  assert.equal(document.getElementById("identity-editor"), null);
  f.owner.updateIdentityChip();
  assert.equal(document.getElementById("identity-name")?.textContent, "Ann");
  f.owner.promptForName();
  const swatch = document.querySelector('input[name="person-color"]') as HTMLInputElement;
  swatch.checked = true;
  swatch.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(f.colour(), swatch.value);
  f.owner.dispose();
  assert.equal(document.getElementById("identity-editor"), null);
  assert.equal(document.getElementById("identity-chip")?.getAttribute("aria-expanded"), "false");
  assert.throws(() => f.owner.promptForName(), /not started/);
});

test("WPM and target popovers dispatch the existing commands", () => {
  const f = setup();
  f.owner.promptForWpm();
  const input = document.getElementById("wpm-input") as HTMLInputElement;
  assert.equal(input.value, "120");
  input.value = "180";
  (document.getElementById("wpm-save") as HTMLButtonElement).click();
  assert.deepEqual(f.edits.ran.map((command) => command.name), ["set-words-per-minute"]);
  f.owner.promptForTarget();
  assert.equal(document.activeElement?.id, "target-input");
  (document.querySelector('[data-target-seconds="120"]') as HTMLButtonElement).click();
  assert.deepEqual(f.edits.ran.map((command) => command.name), ["set-words-per-minute", "set-target-length"]);
  f.owner.promptForWpm();
  f.owner.dispose();
  assert.equal(document.getElementById("wpm-editor"), null);
  const remounted = setup();
  remounted.owner.promptForName();
  assert.equal(document.querySelectorAll("#identity-editor").length, 1);
  remounted.owner.dispose();
});

test("a reading speed outside 60 to 400 keeps the popover open, says so and runs nothing", () => {
  const f = setup();
  f.owner.promptForWpm();
  for (const value of ["450", "59", "0", "", "59.9", "400.1"]) {
    const input = document.getElementById("wpm-input") as HTMLInputElement;
    input.value = value;
    (document.getElementById("wpm-save") as HTMLButtonElement).click();
    assert.ok(document.getElementById("wpm-editor"), value);
    assert.equal(input.getAttribute("aria-invalid"), "true", value);
    assert.deepEqual(f.edits.ran, [], value);
  }
  assert.deepEqual(f.notices.shown.map((n) => [n.message, n.kind]), Array(6).fill(["Reading speed unchanged — use 60 to 400 words a minute.", "error"]));
  const input = document.getElementById("wpm-input") as HTMLInputElement;
  input.value = "400";
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.deepEqual(f.edits.ran.map((command) => command.name), ["set-words-per-minute"]);
  assert.equal(document.getElementById("wpm-editor"), null);
  f.owner.dispose();
});

test("another script opening closes the reading speed box without writing into it", () => {
  const f = setup();
  f.owner.promptForWpm();
  const input = document.getElementById("wpm-input") as HTMLInputElement;
  input.value = "300";
  f.reader.replace(migrateRows({ title: "Other", docId: "d" + "2".repeat(32), rows: [] }, fakeMigration().ports));
  assert.equal(document.getElementById("wpm-editor"), null);
  assert.equal(document.getElementById("runtime-chip")?.getAttribute("aria-expanded"), "false");
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.deepEqual(f.edits.ran, []);
  f.owner.dispose();
  f.reader.replace(null);
});