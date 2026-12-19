import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const peer = shared.nativePeer;
const audio = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
const visual = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
const writer = () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
const dir = text => `<span class="stage-dir">${text}</span>`;
const shown = html => html.replace(/\u200b/g, "").replace(/&nbsp;|\u00a0/g, " ");

async function enter(t, audioText, { next = "Next beat", visualText = "", legacy = false } = {}) {
  adoptReplacement(migrateRows({ title: "Stage directions", paragraphsDecided: true,
    rows: [{ id: "r1", audioText, visualText }, { id: "r2", audioText: next }] }));
  assert.deepEqual(await (legacy ? shared.enterFrom(legacyNativeState()) : shared.enter()), { ok: true });
  t.after(() => {
    writerControls().closeWriter();
    assert.deepEqual(shared.leave(), { ok: true });
  });
}

function type(cell, text) {
  for (const data of text) {
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    assert.equal(cell().dispatchEvent(event), false);
  }
}

function history(cell, redo = false) {
  const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "z", ctrlKey: true, shiftKey: redo });
  assert.equal(cell().dispatchEvent(event), false);
}

function place(cell, from, to = from) {
  cell().focus();
  setCellSelection(cell(), from, to);
}

function press(cell) {
  cell().closest(".field-wrap").querySelector('[data-cmd="direction"]').click();
}

async function check(cell, expected, field = "audioText") {
  window.dispatchEvent(new window.Event("pagehide"));
  for (let i = 0; i < 6; i++) await Promise.resolve();
  const read = shared.read();
  assert.equal(shown(read.app.rows[0][field]), expected);
  assert.deepEqual(read.peer, read.app);
  assert.equal(shown(cell().innerHTML), expected);
}

test("typing ((words)) in Split Audio makes a stage direction that undoes to the typed brackets", async t => {
  await enter(t, "Hi ");
  place(audio, 3);
  type(audio, "((beat)");
  await check(audio, "Hi ((beat)");
  type(audio, ")");
  await check(audio, "Hi " + dir("beat"));
  assert.deepEqual(cellSelection(audio()), { from: 7, to: 7 });
  type(audio, " Today");
  await check(audio, "Hi " + dir("beat") + " Today");
  history(audio);
  await check(audio, "Hi " + dir("beat") + " ");
  history(audio);
  await check(audio, "Hi " + dir("beat"));
  history(audio);
  await check(audio, "Hi ((beat))");
  assert.deepEqual(cellSelection(audio()), { from: 11, to: 11 });
  history(audio, true);
  await check(audio, "Hi " + dir("beat"));
});

test("typing ((words)) in the Writer makes a stage direction", async t => {
  await enter(t, "Next ");
  const controls = writerControls();
  controls.openWriter();
  controls.writerFlowControl().caret("r1", 5);
  type(writer, "((quiet))");
  await check(writer, "Next " + dir("quiet"));
  history(writer);
  await check(writer, "Next ((quiet))");
  history(writer, true);
  await check(writer, "Next " + dir("quiet"));
  type(writer, " voice");
  await check(writer, "Next " + dir("quiet") + " voice");
});

test("a second direction typed straight after one stays separate", async t => {
  await enter(t, "Hi ");
  place(audio, 3);
  type(audio, "((wave))((nod)) there");
  await check(audio, "Hi " + dir("wave") + " " + dir("nod") + " there");
});

test("a direction typed straight before one stays separate", async t => {
  await enter(t, "Hi ");
  place(audio, 3);
  type(audio, "((nod))");
  await check(audio, "Hi " + dir("nod"));
  place(audio, 3);
  type(audio, "((wave))");
  await check(audio, "Hi " + dir("wave") + " " + dir("nod"));
});

test("spaces inside the brackets stay outside the direction", async t => {
  await enter(t, "a");
  place(audio, 1);
  type(audio, "(( beat ))");
  await check(audio, "a " + dir("beat") + " ");
});

test("single brackets and Visual text stay as typed", async t => {
  await enter(t, "Pour ", { visualText: "Wide " });
  place(audio, 5);
  type(audio, "(a (b))");
  await check(audio, "Pour (a (b))");
  place(visual, 5);
  type(visual, "((dawn))");
  await check(visual, "Wide ((dawn))", "visualText");
});

test("a direction whose brackets span joined beats converts in one undo step", async t => {
  await enter(t, "Say ((soft", { next: "voice) now", legacy: true });
  assert.equal(peer.join("r2", "r1").kind, "written");
  await check(audio, "Say ((soft voice) now");
  place(audio, 17);
  type(audio, ")");
  await check(audio, "Say " + dir("soft") + " " + dir("voice") + " now");
  history(audio);
  await check(audio, "Say ((soft voice)) now");
  history(audio, true);
  await check(audio, "Say " + dir("soft") + " " + dir("voice") + " now");
});

test("a co-writer's words inside the brackets join the direction", async t => {
  await enter(t, "((beat) end");
  place(audio, 7);
  assert.equal(peer.type("r1", 6, "s").kind, "written");
  await Promise.resolve();
  type(audio, ")");
  await check(audio, dir("beats") + " end");
});

test("the Direction button leaves outer spaces as narration and takes a direction off at a caret", async t => {
  await enter(t, "Now hold up the mug.");
  place(audio, 4, 16);
  press(audio);
  await check(audio, "Now " + dir("hold up the") + " mug.");
  assert.deepEqual(cellSelection(audio()), { from: 4, to: 15 });
  press(audio);
  await check(audio, "Now hold up the mug.");
  history(audio);
  await check(audio, "Now " + dir("hold up the") + " mug.");
  place(audio, 8);
  press(audio);
  await check(audio, "Now hold up the mug.");
  assert.deepEqual(cellSelection(audio()), { from: 8, to: 8 });
  press(audio);
  await check(audio, "Now hold up the mug.");
  assert.ok([...document.querySelectorAll(".toast")].some(toast => toast.textContent.includes("((like this))")));
});
