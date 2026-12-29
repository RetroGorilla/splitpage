import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import assert from "node:assert/strict";
import { openSoloDocument, replay, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { readSelection } from "../features/common/cell-dom.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { beatPos, caretAt, headingPos } from "../core/flow/flow.ts";
import { render } from "../features/rows/render.ts";

window.scrollTo = () => {};
window.Element.prototype.getClientRects = () => [{ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 }];
window.Range.prototype.getClientRects = window.Element.prototype.getClientRects;
await bootApp(undefined, { onboarded: true });
after(closeApp);

const flow = () => writerControls().writerFlowControl();
const visualCell = () => document.querySelector(".wr-flow-visual-text");

function open(t, heading = "The desk") {
  openSoloDocument(migrateRows({ title: "Find and back", paragraphsDecided: true,
    sections: [{ id: "s", name: heading, firstSceneId: "r3" }],
    rows: [
      { id: "r1", audioText: "one one", visualText: "Wide" }, { id: "r2", audioText: "two two", visualText: "Close" },
      { id: "r3", audioText: "three three", visualText: "Desk lamp" }, { id: "r4", audioText: "four four", visualText: "" }
    ] }));
  writerControls().openWriter();
  t.after(() => { document.getElementById("find-close").click(); writerControls().closeWriter(); });
}

function find(words = "") {
  assert.equal(appActions.invoke("find", "shortcut").kind, "ran");
  const input = document.getElementById("find-input");
  assert.equal(document.activeElement, input);
  search(words);
}

function search(words) {
  const input = document.getElementById("find-input");
  input.value = words;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function escape() {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(document.getElementById("findbar").hidden, true);
}

testOnBothEditors("Writer Find advances past an unchanged heading match without adding an undo step", t => {
  open(t, "Red red");
  find("red");
  const count = () => document.getElementById("find-count").textContent;
  const heading = () => currentDocument().sections[0].name;
  const replace = () => document.getElementById("find-replace").click();
  assert.equal(count(), "1 of 2");
  document.getElementById("replace-input").value = "Red";
  replace();
  assert.equal(heading(), "Red red");
  assert.equal(count(), "2 of 2");
  replace();
  assert.equal(heading(), "Red Red");
  escape();
  replay("undo");
  assert.equal(heading(), "Red red");
});

function place(range) {
  flow().place(range);
  document.dispatchEvent(new window.Event("selectionchange"));
}

for (const [where, range] of [["narration", caretAt(beatPos("r4", 3))], ["a heading", caretAt(headingPos("s", 4))],
  ["a held word", { anchor: beatPos("r3", 0), head: beatPos("r3", 5) }]]) {
  for (const words of ["", "zzqq"]) testOnBothEditors(`Writer Find: Esc ${words ? "with no match" : "with nothing typed"} goes back to ${where}`, t => {
    open(t);
    place(range);
    find(words);
    escape();
    assert.equal(document.activeElement.id, "writer-doc");
    assert.deepEqual(flow().selection(), range);
  });
}

testOnBothEditors("Writer Find: the close button goes back to the caret", t => {
  open(t);
  place(caretAt(beatPos("r4", 3)));
  find();
  document.getElementById("find-close").focus();
  document.getElementById("find-close").click();
  assert.equal(document.activeElement.id, "writer-doc");
  assert.deepEqual(flow().selection(), caretAt(beatPos("r4", 3)));
});

testOnBothEditors("Writer Find: Esc goes back to the Visual box and its caret, also after Find showed another visual", t => {
  open(t);
  for (const detour of [false, true]) {
    flow().openVisual("r3");
    setCellSelection(visualCell(), 4);
    find();
    if (detour) {
      document.getElementById("find-visuals").click();
      search("wide");
      assert.equal(visualCell().dataset.id, "r1");
      search("wide zz");
    }
    escape();
    assert.equal(document.activeElement, visualCell());
    assert.equal(document.querySelector(".wr-flow-visual-box").hidden, false);
    assert.equal(visualCell().dataset.id, "r3");
    const { anchor, head } = readSelection(visualCell(), document.getSelection());
    assert.deepEqual([anchor, head], [4, 4]);
  }
  document.getElementById("find-visuals").click();
});

testOnBothEditors("Writer Find: a visual shown on the way does not move the narration caret", t => {
  open(t);
  place(caretAt(beatPos("r4", 3)));
  find();
  document.getElementById("find-visuals").click();
  search("wide");
  search("wide zz");
  escape();
  assert.equal(document.activeElement.id, "writer-doc");
  assert.deepEqual(flow().selection(), caretAt(beatPos("r4", 3)));
  assert.equal(document.querySelector(".wr-flow-visual-box").hidden, true);
  find();
  document.getElementById("find-visuals").click();
});

testOnBothEditors("Writer Find: Esc goes back to the title", t => {
  open(t);
  place(caretAt(beatPos("r2", 1)));
  const title = document.getElementById("writer-title");
  title.focus();
  title.setSelectionRange(4, 4);
  find("zzqq");
  escape();
  assert.equal(document.activeElement, title);
  assert.equal(title.selectionStart, 4);
});

testOnBothEditors("Writer Find: Esc goes to where you last were when you left the open Find for another beat", t => {
  open(t);
  place(caretAt(beatPos("r4", 3)));
  find("zzqq");
  place(caretAt(beatPos("r2", 2)));
  document.getElementById("find-input").focus();
  escape();
  assert.deepEqual(flow().selection(), caretAt(beatPos("r2", 2)));
});

testOnBothEditors("Writer Find: Esc on a match still selects the match", t => {
  open(t);
  place(caretAt(beatPos("r1", 1)));
  find("four");
  escape();
  assert.deepEqual(flow().selection(), { anchor: beatPos("r4", 0), head: beatPos("r4", 4) });
});

function replaceAll(words, value) {
  search(words);
  document.getElementById("replace-input").value = value;
  document.getElementById("find-replace-all").click();
}

for (const closed of [true, false]) {
  const when = closed ? "after Find closed" : "while Find is open";
  testOnBothEditors(`Writer Find: an undo and redo ${when} keep the caret at the change, not where Find opened`, t => {
    open(t);
    place(caretAt(beatPos("r4", 3)));
    find();
    replaceAll("one one", "six");
    const text = () => currentDocument().rows[0].audioText;
    assert.equal(text(), "six");
    if (closed) document.getElementById("find-close").click();
    document.activeElement.blur();
    for (const [direction, words] of [["undo", "one one"], ["redo", "six"]]) {
      replay(direction);
      assert.equal(text(), words);
      if (!closed) document.getElementById("find-close").click();
      assert.equal(document.activeElement.id, "writer-doc");
      assert.equal(flow().selection().head.rowId, "r1", direction);
    }
  });

  testOnBothEditors(`Writer Find: an undo ${when} of a replaced visual shows it in its box on Format 4`, t => {
    t.after(() => { flow().find.setVisuals(false); });
    open(t);
    place(caretAt(beatPos("r4", 3)));
    find();
    document.getElementById("find-visuals").click();
    replaceAll("wide", "near");
    if (closed) document.getElementById("find-close").click();
    document.activeElement.blur();
    replay("undo");
    assert.equal(currentDocument().rows[0].visualText, "Wide");
    if (!closed) document.getElementById("find-close").click();
    if (!projectedSession()) return;
    assert.equal(document.querySelector(".wr-flow-visual-box").hidden, false);
    assert.equal(document.activeElement, visualCell());
    assert.equal(document.getSelection().toString(), "Wide");
  });
}

function editTag(words) {
  const tag = document.querySelector('#writer-doc .wr-beat[data-id="r1"] .tag-anchor');
  const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
  if (tag.dispatchEvent(down)) {
    document.getElementById("writer-doc").focus();
    document.getSelection().collapse(tag.firstChild, 1);
  }
  tag.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, detail: 1 }));
  document.dispatchEvent(new window.Event("selectionchange"));
  document.getElementById("tag-edit-action").click();
  const open = document.querySelector("[data-tag-editing]");
  open.textContent = words;
  setCellSelection(open, words.length);
  open.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: words.at(-1) }));
}

const tagged = 'Beta <span class="tag-anchor" data-tag-cat="prop" data-tag-name="mug">mug</span> two';

for (const [how, leave] of [["Esc", escape], ["the close button after no match", () => {
  search("zzqq");
  document.getElementById("find-close").focus();
  document.getElementById("find-close").click();
}]]) testOnBothEditors(`Writer Find: opened during Edit tag, ${how} goes back to the place after the tag`, t => {
  openSoloDocument(migrateRows({ schema: 5, title: "Find in Edit tag", productionTags: [], paragraphsDecided: true,
    rows: [{ id: "r1", audioText: tagged, visualText: "Wide" }] }));
  render();
  writerControls().openWriter();
  t.after(() => { document.getElementById("find-close").click(); writerControls().closeWriter(); });
  place(caretAt(beatPos("r1", 1)));
  editTag("cup");
  find();
  leave();
  assert.equal(document.activeElement.id, "writer-doc");
  assert.deepEqual(flow().selection(), caretAt(beatPos("r1", 8)));
});
