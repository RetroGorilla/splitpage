import { test } from "node:test";
import assert from "node:assert/strict";
import { enterPeerTyping, written } from "./_peer-typing.mjs";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { readSelection } from "../features/common/cell-dom.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.scrollTo = () => {};
const ROWS = [["r1", "first"], ["r2", "opening words four five six", "Desk lamp"], ["r3", "last"]];

function find() {
  assert.equal(appActions.invoke("find", "shortcut").kind, "ran");
  assert.equal(document.activeElement.id, "find-input");
}

function escape() {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(document.getElementById("findbar").hidden, true);
}

async function during(f, change) {
  find();
  for (const step of [change].flat()) {
    written(step(f.peer.commands));
    f.send(f.peer, f.local);
    await Promise.resolve();
  }
  escape();
}

const at = (commands, beat, offset, to) => commands.anchorText({ beat, cell: "narration" }, offset, to).range;
const type = (beat, offset, text) => commands => commands.typeText(at(commands, beat, offset), text, {});
const split = commands => commands.splitRow(at(commands, "r2", 13));

for (const [name, change, landed] of [
  ["types before the caret", type("r2", 0, "The "), { row: 1, anchor: 23 }],
  ["deletes the words at the caret", commands => commands.deleteText(at(commands, "r2", 14, 23)), { row: 1, anchor: 14 }],
  ["splits the beat above the caret", split, { row: 2, anchor: 6 }],
  ["splits the beat, then types in its upper half", [split, type("r2", 13, " more")], { row: 2, anchor: 6 }],
  ["deletes the beat", commands => commands.removeRows(["r2"]), { row: 0, anchor: 5 }],
  ["joins the beat to the one above", commands => commands.joinRow("r2", "r1", " "), { row: 0, anchor: 25 }]
]) test(`shared Writer Find: Esc after a co-writer ${name} lands on the nearest place`, async t => {
  const f = await enterPeerTyping(t, "Writer", ROWS);
  f.place("r2", 19);
  await during(f, change);
  assert.equal(document.activeElement.id, "writer-doc");
  const caret = f.caret();
  assert.deepEqual({ row: caret.row, anchor: caret.anchor }, landed);
  const before = f.local.document().rows[landed.row].audioText;
  f.type("!");
  await Promise.resolve();
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(f.local.document().rows[landed.row].audioText, before.slice(0, landed.anchor) + "!" + before.slice(landed.anchor));
});

test("shared Writer Find: Esc returns to a Visual box whose words a co-writer changed, and to the narration when its beat is gone", async t => {
  const f = await enterPeerTyping(t, "Writer", ROWS);
  const cell = () => document.querySelector(".wr-flow-visual-text");
  writerControls().writerFlowControl().openVisual("r2");
  setCellSelection(cell(), 4);
  await during(f, commands => commands.typeText(commands.anchorText({ beat: "r2", cell: "visual" }, 0).range, "Old ", {}));
  assert.equal(document.activeElement, cell());
  assert.equal(readSelection(cell(), document.getSelection()).anchor, 8);
  await during(f, commands => commands.removeRows(["r2"]));
  assert.equal(document.querySelector(".wr-flow-visual-box").hidden, true);
  assert.equal(document.activeElement.id, "writer-doc");
  assert.equal(f.caret().row, 0);
});
