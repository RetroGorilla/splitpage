import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openEditor, settle, splitCell } from "./_solo-format4.mjs";
import { beforeinput, keydown, root, select } from "./_shared-writer.mjs";
import { deleteBeatCommand } from "../application/commands/rows.ts";
import { removeSceneCommand } from "../application/commands/scenes.ts";
import { currentDocument, liveSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { breakUndoGroup, sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beatPos, headingPos } from "../core/flow/flow.ts";
import { deleteSelectedBeats } from "../features/clipboard/beat-select.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const SCENES = [["Intro", "One two"], ["Hidden A"], ["Garden", "Three four", "Five six"], ["Hidden B"], ["Shed", "Seven eight"], ["Hidden C"]];
function script(hidden) {
  const rows = [], sections = [];
  for (const [index, [name, ...beats]] of SCENES.entries()) {
    if (!beats.length && !hidden) continue;
    sections.push({ id: "s" + index, name, firstSceneId: "b" + index + "0" });
    for (const [at, audioText] of (beats.length ? beats : ["gone"]).entries()) rows.push({ id: "b" + index + at, audioText, visualText: "" });
  }
  return { schema: 5, title: "Hidden scenes", paragraphsDecided: true, rows, sections };
}
const HIDDEN = ["b10", "b30", "b50"];

function layout() {
  const doc = currentDocument(), names = new Map((doc.sections ?? []).map(scene => [scene.firstSceneId, scene.name]));
  return doc.rows.map(row => (names.has(row.id) ? "[" + names.get(row.id) + "] " : "") + row.audioText.replace(/<[^>]*>/g, ""));
}
function agreed() {
  if (!sharedSession()) return;
  const { app, peer } = window.__sharedTest.read();
  assert.deepEqual(app, peer);
}
async function replay(direction) {
  assert.equal(sharedUndoRoute().actions[direction]().ok, true);
  await settle();
  agreed();
}

async function run(t, mode, hidden, edit) {
  await openEditor(t, mode, script(hidden), { beforeLeave: () => writerControls().closeWriter() });
  const full = layout(), seen = [];
  if (hidden) for (const id of HIDDEN) {
    breakUndoGroup();
    assert.equal(liveSession().run(deleteBeatCommand(id)).kind, "applied");
  }
  await settle();
  breakUndoGroup();
  const before = layout();
  const steps = await edit() ?? 1;
  await settle();
  breakUndoGroup();
  agreed();
  const after = layout();
  seen.push(after);
  if (JSON.stringify(after) === JSON.stringify(before)) return ["refused"];
  for (let step = 0; step < steps; step++) await replay("undo");
  assert.deepEqual(layout(), before);
  for (let step = 0; step < steps; step++) await replay("redo");
  assert.deepEqual(layout(), after);
  const headers = (currentDocument().sections ?? []).map(scene => scene.id).reverse();
  for (const id of headers) {
    breakUndoGroup();
    assert.equal(liveSession().run(removeSceneCommand(id)).kind, "applied");
    await settle();
    seen.push(layout());
  }
  agreed();
  if (hidden) {
    for (let step = 0; step < headers.length + steps + HIDDEN.length; step++) await replay("undo");
    assert.deepEqual(layout(), full);
  }
  return seen;
}
async function sameWithHiddenScenes(t, mode, name, edit) {
  const seen = [];
  for (const hidden of [false, true]) await t.test(name + (hidden ? ", with hidden scenes" : ""), async t => { seen.push(await run(t, mode, hidden, edit)); });
  assert.deepEqual(seen[1], seen[0], name);
}

function clipboard(target, type, board) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], items: [], get types() { return [...board.keys()]; },
    getData: name => board.get(name) ?? "", setData: (name, value) => { board.set(name, value); }
  } });
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}
function compose(text) {
  root().dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  beforeinput("insertCompositionText", text);
  const range = document.getSelection().getRangeAt(0), node = document.createTextNode(text);
  range.deleteContents();
  range.insertNode(node);
  document.getSelection().collapse(node, text.length);
  root().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: text }));
  root().dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: text }));
}

const POINTS = [beatPos("b00", 4), headingPos("s2", 0), beatPos("b20", 6), beatPos("b40", 0), beatPos("b40", 11)];
const RANGES = POINTS.flatMap((from, i) => POINTS.slice(i + 1).map(to => [from, to]));
const place = point => (point.rowId ?? point.sceneId) + ":" + point.offset;
const WRITE = {
  "typing": () => { beforeinput("insertText", "new"); },
  "composing": () => { compose("new"); },
  "Backspace": () => { if (!keydown("Backspace")) beforeinput("deleteContentBackward"); },
  "cut": () => { clipboard(root(), "cut", new Map()); },
  "pasting two paragraphs": () => { clipboard(root(), "paste", new Map([["text/plain", "New one\n\nNew two"]])); }
};

for (const mode of ["solo", "shared"]) {
  for (const [name, change] of Object.entries(WRITE)) test(`${mode}: ${name} over a selection in Write gives the same scenes with hidden scenes between`, async t => {
    for (const [from, to] of RANGES) await sameWithHiddenScenes(t, mode, place(from) + " to " + place(to), async () => {
      writerControls().openWriter();
      await settle();
      select(from, to);
      change();
      await new Promise(resolve => { setTimeout(resolve, 0); });
    });
  });

  test(`${mode}: deleting or cutting selected beats in Split and pasting them gives the same scenes with hidden scenes between`, async t => {
    for (const ids of [["b20", "b21"], ["b40"], ["b00", "b20", "b21"]]) for (const how of ["delete", "cut", "cut and paste"]) {
      await sameWithHiddenScenes(t, mode, how + " " + ids.join(" "), async () => {
        window.__sceneSelectTest.clear();
        for (const id of ids) for (const type of ["mousedown", "mouseup", "click"]) {
          splitCell(id).dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ctrlKey: true, detail: 1 }));
        }
        assert.deepEqual(window.__sceneSelectTest.ids(), ids);
        if (how === "delete") { deleteSelectedBeats(); return 1; }
        const board = new Map();
        clipboard(document.body, "cut", board);
        await settle();
        if (how === "cut") return 1;
        const last = currentDocument().rows.at(-1).id;
        splitCell(last).focus();
        window.__sceneSelectTest.clear();
        clipboard(splitCell(last), "paste", board);
        return 2;
      });
    }
  });
}
