import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { adoptReplacement, currentDocument, noteDiskUpdate, noteRecovery, noteReload, runCommand } = await import("../bootstrap/wiring/session-owner.ts");
const { setAutoSaveEnabled } = await import("../bootstrap/wiring/save-owners.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { titleCommand } = await import("../application/commands/title.ts");

setAutoSaveEnabled(false);

const titleBox = () => document.getElementById("doc-title");

function script(title) {
  return migrateRows({
    title,
    docId: "d" + "b".repeat(32),
    rows: [{ id: "r1", visualText: "Wide", audioText: "Hello " + title + ".", status: "todo" }]
  });
}

function startOn(title) {
  undoOwner().flush();
  adoptReplacement(script(title));
  undoOwner().flush();
  const box = titleBox();
  box.focus();
  assert.equal(document.activeElement, box);
  assert.equal(box.value, title);
  return box;
}

function typeInto(box, ch) {
  box.value += ch;
  box.dispatchEvent(new window.Event("input", { bubbles: true }));
}

const replacements = {
  "opening another script": () => adoptReplacement(script("Script B")),
  "a change on disk": () => noteDiskUpdate(script("Script B")),
  "a recovered draft": () => noteRecovery(script("Script B")),
  "a reload from disk": () => noteReload({ title: "Script B", rows: [{ id: "r1", visualText: "Wide", audioText: "Hello Script B." }] })
};

for (const [name, replace] of Object.entries(replacements)) {
  test(name + " while the title box has focus shows the new title, and the next keystroke extends it", () => {
    const box = startOn("Script A");
    replace();
    assert.equal(currentDocument().title, "Script B");
    assert.equal(box.value, "Script B");
    assert.equal(document.activeElement, box);
    typeInto(box, "!");
    assert.equal(currentDocument().title, "Script B!");
  });
}

test("an ordinary redraw leaves the focused title box as typed", () => {
  const box = startOn("Script A");
  box.value = "Script A typed";
  assert.equal(runCommand(titleCommand("Other")).kind, "applied");
  assert.equal(box.value, "Script A typed");
});
