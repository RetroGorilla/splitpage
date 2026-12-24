import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { breakUndoGroup, sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const tick = () => new Promise(resolve => setImmediate(resolve));
const ROWS = [
  { id: "r1", audioText: "One", visualText: "Wide" },
  { id: "r2", audioText: "Two", visualText: "Close" },
  { id: "r3", audioText: "Three", visualText: "Tall" }
];
const SCENES = [{ id: "s2", name: "Ending", firstSceneId: "r2" }];

const content = () => ({
  rows: currentDocument().rows.map(row => [row.id, row.audioText, row.visualText]),
  scenes: (currentDocument().sections ?? []).map(scene => [scene.id, scene.name])
});
const whole = { rows: ROWS.map(row => [row.id, row.audioText, row.visualText]), scenes: [["s2", "Ending"]] };
const unheaded = { rows: whole.rows, scenes: [] };
const hint = () => document.querySelector('#rows [data-section-id="s2"] .section-hint')?.textContent ?? "";
const held = key => `Press ${key} again to remove the scene header`;

async function settle() {
  for (let i = 0; i < 3; i++) { settleBeforeCapture(); await tick(); }
}

async function open(t, mode, { rows = ROWS, sections = SCENES } = {}) {
  const source = { schema: 5, title: "Edges", paragraphsDecided: true,
    rows: rows.map(row => ({ status: "todo", paragraphStart: true, ...row })), sections };
  if (mode === "solo") openSolo(t, source);
  else {
    adoptReplacement(migrateRows(source));
    assert.deepEqual(await shared.enter(), { ok: true });
    t.after(() => assert.deepEqual(shared.leave(), { ok: true }));
  }
  await settle();
  breakUndoGroup();
  const told = [];
  t.mock.method(notices, "show", (...args) => { told.push(args); });
  return told;
}

function press(key, id, at, options = {}, field = "audioText") {
  const cell = splitCell(id, field);
  cell.focus();
  setCellSelection(cell, at, at);
  return send(cell, key, options);
}

function send(target, key, options) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  if (!target.dispatchEvent(event)) return true;
  const modified = options.ctrlKey ? "Word" : "Content";
  const change = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true,
    inputType: "delete" + modified + (key === "Backspace" ? "Backward" : "Forward") });
  change.getTargetRanges = () => [];
  return !target.dispatchEvent(change);
}

async function undo() {
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  await settle();
}

const SOLE_BEAT_SCENE = [{ id: "s2", name: "Ending", firstSceneId: "r3" }];

async function warnBeforeMovingWriterBeat(t) {
  const controls = writerControls();
  controls.openWriter();
  t.after(controls.closeWriter);
  const root = document.getElementById("writer-doc");
  const spot = { kind: "beat", rowId: "r3", offset: 1 };
  controls.writerFlowControl().place({ anchor: spot, head: spot });
  const move = (repeat = false) => root.dispatchEvent(new window.KeyboardEvent("keydown", {
    key: "ArrowUp", altKey: true, bubbles: true, cancelable: true, repeat
  }));
  move();
  move(true);
  await settle();
  assert.deepEqual(content().rows.map(row => row[0]), ["r1", "r2", "r3"]);
  assert.equal(root.querySelector('.wr-heading[data-scene="s2"]').getAttribute("data-move-hint"), "Press again to remove the scene header");
  move();
  await settle();
  assert.deepEqual(content().rows.map(row => row[0]), ["r1", "r3", "r2"]);
  assert.deepEqual(content().scenes, []);
}

testOnBothEditors("solo: Alt+Up in Writer warns before removing the scene header", async t => {
  openSoloDocument(migrateRows({ schema: 5, title: "Writer move", paragraphsDecided: true, rows: ROWS, sections: SOLE_BEAT_SCENE }));
  await settle();
  await warnBeforeMovingWriterBeat(t);
});

test("shared: Alt+Up in Writer warns before removing the scene header", async t => {
  await open(t, "shared", { sections: SOLE_BEAT_SCENE });
  await warnBeforeMovingWriterBeat(t);
});

for (const mode of ["solo", "shared"]) {
  for (const [key, id, at] of [["Backspace", "r2", 0], ["Delete", "r1", 3]]) {
    test(`${mode}: two presses of ${key} at a Split scene header remove only the header`, async t => {
      const told = await open(t, mode);
      press(key, id, at);
      await settle();
      assert.deepEqual(content(), whole);
      assert.equal(hint(), held(key));
      press(key, id, at);
      await settle();
      assert.deepEqual(content(), unheaded);
      assert.deepEqual(told, []);
      await undo();
      assert.deepEqual(content(), whole);
    });

    test(`${mode}: a held ${key} or one with Ctrl does not remove a Split scene header`, async t => {
      const told = await open(t, mode);
      press(key, id, at);
      press(key, id, at, { repeat: true });
      await settle();
      assert.deepEqual(content(), whole);
      press(key, id, at, { ctrlKey: true });
      await settle();
      assert.equal(hint(), "");
      press(key, id, at);
      await settle();
      assert.deepEqual(content(), whole);
      assert.equal(hint(), held(key));
      assert.deepEqual(told, []);
    });
  }

  test(`${mode}: another key, another caret spot or the other delete key starts the two presses again`, async t => {
    await open(t, mode);
    press("Backspace", "r2", 0);
    send(splitCell("r2"), "ArrowRight", {});
    press("Backspace", "r2", 0);
    await settle();
    assert.deepEqual(content(), whole);
    press("Delete", "r1", 3);
    await settle();
    assert.deepEqual(content(), whole);
    assert.equal(hint(), held("Delete"));
    setCellSelection(splitCell("r1"), 1, 1);
    document.dispatchEvent(new window.Event("selectionchange"));
    assert.equal(hint(), "");
  });

  test(`${mode}: a formatting shortcut between the two presses starts them again`, async t => {
    await open(t, mode);
    press("Backspace", "r2", 0);
    assert.equal(hint(), held("Backspace"));
    send(splitCell("r2"), "b", { ctrlKey: true });
    assert.equal(hint(), "");
    press("Backspace", "r2", 0);
    await settle();
    assert.deepEqual(content(), whole);
    assert.equal(hint(), held("Backspace"));
  });

  test(`${mode}: a Backspace with nothing to join between two Deletes starts them again`, async t => {
    const rows = [{ ...ROWS[0], audioText: "" }, ROWS[1], ROWS[2]];
    await open(t, mode, { rows });
    press("Delete", "r1", 0);
    assert.equal(hint(), held("Delete"));
    press("Backspace", "r1", 0);
    assert.equal(hint(), "");
    press("Delete", "r1", 0);
    await settle();
    assert.deepEqual(content().scenes, [["s2", "Ending"]]);
    assert.equal(hint(), held("Delete"));
  });

  test(`${mode}: a held key or a bare modifier keeps the first press`, async t => {
    await open(t, mode);
    press("Backspace", "r2", 0);
    press("Backspace", "r2", 0, { repeat: true });
    send(splitCell("r2"), "Shift", { shiftKey: true });
    assert.equal(hint(), held("Backspace"));
    press("Backspace", "r2", 0);
    await settle();
    assert.deepEqual(content(), unheaded);
  });

  for (const [key, id, at] of [["Backspace", "r1", 0], ["Delete", "r3", 5]]) {
    test(`${mode}: ${key} at the edge of the script does nothing in Split`, async t => {
      const told = await open(t, mode, { sections: [] });
      for (const options of [{}, { ctrlKey: true }]) {
        press(key, id, at, options);
        const visual = splitCell(id, "visualText");
        press(key, id, key === "Backspace" ? 0 : visual.textContent.length, options, "visualText");
      }
      await settle();
      assert.deepEqual(content(), unheaded);
      assert.deepEqual(told, []);
    });

    test(`${mode}: ${key} at the edge of the script does nothing in the Writer`, async t => {
      const told = await open(t, mode, { sections: [] });
      const controls = writerControls();
      controls.openWriter();
      t.after(controls.closeWriter);
      const root = document.getElementById("writer-doc"), offset = at;
      for (const options of [{}, { ctrlKey: true }]) {
        root.focus();
        const spot = { kind: "beat", rowId: id, offset };
        controls.writerFlowControl().place({ anchor: spot, head: spot });
        send(root, key, options);
        const visual = document.querySelector(`.wr-flow-visual-text[data-id="${id}"]`);
        if (!visual) continue;
        visual.focus();
        const end = key === "Backspace" ? 0 : visual.textContent.length;
        setCellSelection(visual, end, end);
        send(visual, key, options);
      }
      await settle();
      assert.deepEqual(content(), unheaded);
      assert.deepEqual(told, []);
    });
  }

  test(`${mode}: the two presses also remove a header above the first beat`, async t => {
    const told = await open(t, mode, { sections: [{ id: "s2", name: "Ending", firstSceneId: "r1" }] });
    press("Backspace", "r1", 0);
    press("Backspace", "r1", 0);
    await settle();
    assert.deepEqual(content(), unheaded);
    assert.deepEqual(told, []);
  });
}

test("shared: Alt+Up moves the Split Visual beat", async t => {
  await open(t, "shared", { sections: [] });
  const cell = splitCell("r2", "visualText");
  cell.focus();
  setCellSelection(cell, 2, 2);
  const key = new window.KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true });
  assert.equal(cell.dispatchEvent(key), false);
  await settle();
  assert.deepEqual(content().rows.map(row => row[0]), ["r2", "r1", "r3"]);
  assert.equal(document.activeElement, splitCell("r2", "visualText"));
  assert.equal(window.getSelection().focusOffset, 2);
});

test("shared: a co-writer's edit between the two presses starts them again", async t => {
  await open(t, "shared");
  press("Backspace", "r2", 0);
  assert.equal(shared.nativePeer.type("r3", 0, "Peer ").kind, "written");
  await settle();
  press("Backspace", "r2", 0);
  await settle();
  assert.deepEqual(content().scenes, [["s2", "Ending"]]);
  assert.equal(hint(), held("Backspace"));
});

test("shared: the second press cannot remove a header that has left the caret's beat", async t => {
  await open(t, "shared");
  press("Backspace", "r2", 0);
  assert.equal(hint(), held("Backspace"));
  assert.equal(shared.nativePeer.removeBeat("r2").kind, "written");
  await settle();
  press("Backspace", "r3", 0);
  await settle();
  assert.deepEqual(content().scenes, [["s2", "Ending"]]);
});
