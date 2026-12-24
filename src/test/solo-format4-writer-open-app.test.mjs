import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, standaloneCapabilities } from "./_solo-format4.mjs";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { saveDoc, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

test("Writer updates the open Visual box after Replace All", t => {
  openSolo(t, { schema: 2, title: "Find", paragraphsDecided: true, rows: [
    { id: "a", audioText: "Alpha", visualText: "Red sky" }, { id: "b", audioText: "Bravo", visualText: "Red view" }
  ] });
  writerControls().openWriter();
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  t.after(() => document.getElementById("find-close").click());
  const field = document.getElementById("find-input");
  field.value = "Red";
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = "Blue";
  document.getElementById("find-visuals").click();
  const shown = () => document.querySelector(".wr-flow-visual-text").textContent;
  assert.equal(shown(), "Red sky");
  const replace = document.getElementById("find-replace-all");
  replace.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
  replace.click();
  assert.equal(document.querySelector(".wr-flow-visual-box").hidden, false);
  assert.deepEqual(currentDocument().rows.map(row => row.visualText), ["Blue sky", "Blue view"]);
  assert.equal(shown(), "Blue sky");
});

const beats = () => [
  { id: "a", audioText: "A sentence.", visualText: "" },
  { id: "b", audioText: "A continuation", visualText: "" },
  { id: "c", audioText: "without a stop", visualText: "" }
];
const starts = () => currentDocument().rows.map(row => row.paragraphStart === true);
const shownParagraphs = () => document.querySelectorAll("#writer-doc .wr-par").length;

test("solo Format 4: a script with undecided paragraphs opens in the Writer split by sentence, with nothing to undo, and the split is saved", async t => {
  openSolo(t, { schema: 2, title: "Undecided", rows: beats() });
  const file = createHeldFileHandle({ name: "Undecided.splitpage", text: "" });
  setHome("file", { handle: file.handle, format: "splitpage", name: "Undecided.splitpage" });
  writerControls().openWriter();
  assert.deepEqual(starts(), [false, true, false]);
  assert.equal(currentDocument().paragraphsDecided, true);
  assert.equal(shownParagraphs(), 2);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
  assert.equal(unsavedChanges(), true);
  await saveDoc();
  const saved = JSON.parse(file.text());
  assert.equal(saved.paragraphsDecided, true);
  assert.deepEqual(saved.rows.map(row => row.paragraphStart === true), [false, true, false]);
  assert.equal(unsavedChanges(), false);
});

test("solo Format 4: paragraphs already decided stay as they were, and stay so after a save and reopen", async t => {
  openSolo(t, { schema: 2, title: "Decided", paragraphsDecided: true, rows: beats() });
  writerControls().openWriter();
  assert.deepEqual(starts(), [false, false, false]);
  assert.equal(shownParagraphs(), 1);
  const file = createHeldFileHandle({ name: "Decided.splitpage", text: "" });
  setHome("file", { handle: file.handle, format: "splitpage", name: "Decided.splitpage" });
  await saveDoc({ force: true });
  const saved = JSON.parse(file.text());
  assert.equal(saved.paragraphsDecided, true);
  openSolo(t, saved);
  writerControls().openWriter();
  assert.deepEqual(starts(), [false, false, false]);
});

test("solo Format 4: a script that cannot be edited keeps its undecided paragraphs", t => {
  const blocked = () => ({ allowed: false, reason: "read-only" });
  openSolo(t, { schema: 2, title: "Read only", rows: beats() }, { capability: standaloneCapabilities(blocked) });
  writerControls().openWriter();
  assert.deepEqual(starts(), [false, false, false]);
  assert.equal(currentDocument().paragraphsDecided, undefined);
});

test("solo Format 4: Replace all skips a scene name past its limit and still replaces narration", t => {
  openSolo(t, {
    schema: 2, title: "Long name", paragraphsDecided: true, sections: [{ id: "scene", name: "fox", firstSceneId: "a" }],
    rows: [{ id: "a", audioText: "fox", visualText: "" }]
  });
  writerControls().openWriter();
  t.after(() => document.getElementById("find-close").click());
  document.querySelectorAll("#toast-host .toast").forEach(toast => toast.remove());
  const before = JSON.stringify([currentDocument().sections, currentDocument().rows]);
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "f", code: "KeyF", ctrlKey: true, bubbles: true, cancelable: true }));
  const find = document.getElementById("find-input");
  find.value = "fox";
  find.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = "x".repeat(201);
  document.getElementById("find-replace-all").click();
  const said = [...document.querySelectorAll("#toast-host .toast")].map(toast => toast.textContent).join("\n");
  assert.equal(currentDocument().sections[0].name, "fox");
  assert.equal(currentDocument().rows[0].audioText, "x".repeat(201));
  assert.match(said, /Replaced 1 match · 1 left unchanged — A scene name can be up to 200 characters\./);
  document.getElementById("find-close").click();
  sharedUndoRoute().replay("undo");
  assert.equal(JSON.stringify([currentDocument().sections, currentDocument().rows]), before);
});

for (const pending of [false, true]) for (const committed of ["", "Word"]) {
  test(`Writer keeps a paste across composition with pending=${pending}, committed=${committed}`, t => {
    openSolo(t, { schema: 2, title: "Paste", paragraphsDecided: true, rows: [
      { id: "a", audioText: "Alpha", visualText: "" }
    ] });
    writerControls().openWriter();
    const root = document.getElementById("writer-doc");
    root.focus();
    const point = { kind: "beat", rowId: "a", offset: 5 };
    writerControls().writerFlowControl().place({ anchor: point, head: point });
    if (pending) {
      root.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "X" }));
      assert.equal(root.querySelector(".wr-beat").textContent, "AlphaX");
      assert.equal(currentDocument().rows[0].audioText, "Alpha");
    }
    root.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
    const paste = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: {
      types: ["text/plain"], files: [], getData: type => type === "text/plain" ? "Paste" : ""
    } });
    root.dispatchEvent(paste);
    assert.equal(paste.defaultPrevented, true);
    root.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: committed }));
    assert.equal(currentDocument().rows[0].audioText, "Alpha" + (pending ? "X" : "") + committed + "Paste");
  });
}
