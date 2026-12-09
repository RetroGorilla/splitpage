import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { adoptReplacement, currentDocument, noteDiskUpdate, noteRecovery, noteReload, runCommand, sharedSession } = await import("../bootstrap/wiring/session-owner.ts");
const { forceLeaveSharedSession } = await import("../bootstrap/wiring/shared-session.ts");
const { setAutoSaveEnabled } = await import("../bootstrap/wiring/save-owners.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { titleCommand } = await import("../application/commands/title.ts");
const { keepSnapshot } = await import("../bootstrap/wiring/transition-owners.ts");
const { restoreSnapshotFromCard } = await import("../bootstrap/wiring/history-panel.ts");
const { writerControls } = await import("../bootstrap/wiring/writer.ts");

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

const sameTitle = {
  ...Object.fromEntries(Object.entries({
    "opening another script": () => adoptReplacement(script("Script A")),
    "a change on disk": () => noteDiskUpdate(script("Script A")),
    "a recovered draft": () => noteRecovery(script("Script A")),
    "a reload from disk": () => noteReload({ title: "Script A", rows: [{ id: "r1", visualText: "Wide", audioText: "Hello Script A." }] })
  }).map(([name, replace]) => [name, async () => replace()])),
  "restoring a version from history": async () => {
    const ticket = keepSnapshot("Before typing", script("Script A"));
    await ticket.done;
    const button = document.createElement("button");
    button.setAttribute("data-id", ticket.id);
    assert.equal(await restoreSnapshotFromCard(button), "restored");
  }
};

for (const writer of [false, true]) {
  const surface = writer ? "the Writer's title box" : "the title box";
  for (const [name, replace] of Object.entries(sameTitle)) {
    test(name + " with the same title after typing into " + surface + " shows the incoming title", async (t) => {
      startOn("Script A");
      let box = titleBox();
      if (writer) {
        t.after(() => writerControls().closeWriter());
        writerControls().openWriter();
        box = document.getElementById("writer-title");
        box.focus();
        assert.equal(box.value, "Script A");
      }
      typeInto(box, " in progress");
      assert.equal(currentDocument().title, "Script A in progress");
      await replace();
      assert.equal(currentDocument().title, "Script A");
      assert.equal(box.value, "Script A");
      typeInto(box, "!");
      assert.equal(currentDocument().title, "Script A!");
    });
  }
}

test("typing in the title box and then entering and leaving a shared session keeps the typed title and its selection", async (t) => {
  t.after(() => { if (sharedSession()) forceLeaveSharedSession(); });
  const box = startOn("Script A");
  typeInto(box, " in progress");
  box.setSelectionRange(2, 6, "backward");
  const verify = () => {
    assert.equal(document.activeElement, box);
    assert.equal(box.value, "Script A in progress");
    assert.equal(currentDocument().title, "Script A in progress");
    assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [2, 6, "backward"]);
  };
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.equal(sharedSession(), true);
  verify();
  assert.deepEqual(window.__sharedTest.leave(), { ok: true });
  assert.equal(sharedSession(), false);
  verify();
});

test("an ordinary redraw leaves the focused title box as typed", () => {
  const box = startOn("Script A");
  box.value = "Script A typed";
  assert.equal(runCommand(titleCommand("Other")).kind, "applied");
  assert.equal(box.value, "Script A typed");
});
