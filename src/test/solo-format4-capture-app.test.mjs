import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { compose, openSolo, splitCell, standaloneCapabilities, textOf, typeAt } from "./_solo-format4.mjs";
import { useDesktopForTest, restoreDesktop } from "../adapters/desktop/desktop-port.ts";
import { headingPos } from "../core/flow/flow.ts";
import { captureExportDocument } from "../bootstrap/wiring/export-capture.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { flushDraftNow } from "../bootstrap/wiring/recovery-owners.ts";
import { noteSaveChange, saveDoc, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture, settleDocumentInput } from "../bootstrap/wiring/settle-document-input.ts";
import { activeBackend } from "../bootstrap/wiring/shared-session.ts";
import { keepSnapshot } from "../bootstrap/wiring/transition-owners.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const PENDING = "native-input-pending";
const source = () => ({
  title: "Capture", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "Hello", visualText: "Wide" },
    { id: "r2", audioText: "There", visualText: "", paragraphStart: true }
  ],
  sections: [{ id: "s1", name: "Two", firstSceneId: "r2" }]
});

const captures = {
  async Save() {
    const file = createHeldFileHandle({ name: "Capture.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Capture.splitpage" });
    await saveDoc({ force: true });
    assert.equal(unsavedChanges(), false);
    return JSON.parse(file.text());
  },
  Export: () => captureExportDocument().document,
  async Draft() {
    const writes = [];
    useDesktopForTest({
      writeDraft: async payload => { writes.push(JSON.parse(payload.stateJson)); return { ok: true, seq: payload.seq }; },
      discardDraft: async () => ({ ok: true }), setDocumentState: () => {}, draftRestoreDone: () => {},
      openFileDialog: async () => null, listRecents: async () => []
    });
    try {
      assert.equal((await flushDraftNow({ keep: true })).ok, true);
      assert.equal(writes.length, 1);
      return writes[0];
    } finally { restoreDesktop(); }
  },
  async History() {
    const ticket = keepSnapshot("Captured");
    await ticket.done;
    return JSON.parse((await historyOwner().getHistorySnapshot({ id: ticket.id, docId: ticket.docId })).stateJson);
  }
};

const row = doc => doc.rows.find(item => item.id === "r1").audioText;

for (const [name, capture] of Object.entries(captures)) {
  for (const writer of [false, true]) {
    test(`${name} captures ${writer ? "Writer" : "Split"} typing still buffered in solo Format 4`, async t => {
      openSolo(t, source());
      if (writer) writerControls().openWriter();
      const cell = writer ? document.querySelector('#writer-doc .wr-beat[data-id="r1"]') : splitCell();
      if (writer) document.getElementById("writer-doc").focus();
      typeAt(cell, 5, "x");
      assert.equal(textOf(), "Hello", "the letter is still buffered");
      const captured = await capture();
      assert.equal(row(captured), "Hellox");
      assert.equal(textOf(), "Hellox");
      assert.equal(sharedUndoRoute().actions.undo().ok, true);
      assert.equal(textOf(), "Hello");
      assert.equal(sharedUndoRoute().actions.undo().empty, true);
    });
  }
}

test("a capture flush leaves the caret where the next letter belongs", t => {
  openSolo(t, source());
  const cell = splitCell();
  typeAt(cell, 2, "x");
  settleBeforeCapture();
  assert.equal(textOf(), "Hexllo");
  assert.equal(document.activeElement, splitCell());
  const selection = document.getSelection();
  assert.equal(selection.isCollapsed, true);
  const before = document.createRange();
  before.selectNodeContents(splitCell());
  before.setEnd(selection.anchorNode, selection.anchorOffset);
  assert.equal(before.toString(), "Hex");
});

const writerRoot = () => document.getElementById("writer-doc");
const heading = () => writerRoot().querySelector('.wr-heading[data-scene="s1"]');
const names = (doc = currentDocument()) => (doc.sections ?? []).map(scene => scene.name);

function selectHeading(from, to = from) {
  writerRoot().focus();
  writerControls().writerFlowControl().place({ anchor: headingPos("s1", from), head: headingPos("s1", to) });
  document.dispatchEvent(new window.Event("selectionchange"));
}

function headingInput(inputType, data = null) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  const range = document.getSelection().getRangeAt(0).cloneRange();
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  writerRoot().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

function emptyHeading(t) {
  openSolo(t, source());
  writerControls().openWriter();
  selectHeading(0, 3);
  headingInput("deleteContentBackward");
  assert.equal(heading().textContent, "");
  assert.deepEqual(names(), ["Two"]);
}

test("settleBeforeCapture keeps a heading the writer has emptied to rename", t => {
  emptyHeading(t);
  settleBeforeCapture();
  assert.deepEqual(names(), ["Two"]);
  assert.equal(heading().textContent, "");
  for (const letter of "New") headingInput("insertText", letter);
  assert.deepEqual(names(), ["New"]);
});

for (const [name, capture] of Object.entries(captures)) {
  test(`${name} keeps a heading the writer has emptied to rename`, async t => {
    emptyHeading(t);
    noteSaveChange();
    assert.deepEqual(names(await capture()), ["Two"]);
    assert.deepEqual(names(), ["Two"]);
    assert.equal(heading().textContent, "");
    for (const letter of "New") headingInput("insertText", letter);
    assert.deepEqual(names(), ["New"]);
  });
}

test("settling for a document change, unlike a capture, removes the emptied heading", t => {
  emptyHeading(t);
  assert.equal(settleDocumentInput(), null);
  assert.deepEqual(names(), []);
});

for (const [name, capture] of Object.entries(captures)) {
  test(`${name} during a composition succeeds quietly with the text from before it`, async t => {
    openSolo(t, source());
    const show = t.mock.method(notices, "show", () => {});
    const cell = splitCell();
    typeAt(cell, 5, "x");
    settleBeforeCapture();
    const end = compose(splitCell(), "!");
    assert.equal(activeBackend().flushForCapture(), PENDING);
    assert.equal(row(await capture()), "Hellox");
    assert.equal(textOf(), "Hellox");
    assert.equal(splitCell().textContent, "Hellox!", "the composition is still on screen");
    assert.deepEqual(show.mock.calls.filter(call => /compos|finish typing|pending/i.test(String(call.arguments[0]))), []);
    end();
    settleBeforeCapture();
    assert.equal(textOf(), "Hellox!");
  });
}

test("a capture during a heading composition is quiet, while settling for a document change says why it waits", t => {
  openSolo(t, source());
  const show = t.mock.method(notices, "show", () => {});
  writerControls().openWriter();
  selectHeading(3);
  heading().dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  assert.equal(activeBackend().flushForCapture(), PENDING);
  assert.doesNotThrow(settleBeforeCapture);
  assert.equal(show.mock.callCount(), 0);
  assert.equal(settleDocumentInput(), PENDING);
  assert.equal(show.mock.callCount(), 1);
  heading().dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "!" }));
  assert.deepEqual(names(), ["Two!"]);
});

test("a capture that stops the input, and every later one, returns quietly and still saves and drafts", async t => {
  let editable = true;
  openSolo(t, source(), { capability: standaloneCapabilities(() => editable ? { allowed: true } : { allowed: false, reason: "Editing is paused." }) });
  const show = t.mock.method(notices, "show", () => {});
  typeAt(splitCell(), 5, "x");
  editable = false;
  assert.doesNotThrow(settleBeforeCapture);
  const stopped = activeBackend().flushForCapture();
  assert.equal(typeof stopped, "string");
  assert.doesNotThrow(settleBeforeCapture);
  assert.equal(activeBackend().flushForCapture(), stopped);
  assert.equal(show.mock.callCount(), 0);
  assert.equal(splitCell().textContent, "Hellox", "the unsent letter stays in the editor");
  for (const capture of Object.values(captures)) {
    noteSaveChange();
    assert.equal(row(await capture()), "Hello");
  }
});
