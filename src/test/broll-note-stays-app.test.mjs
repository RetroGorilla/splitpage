import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentBrollRecords } from "../bootstrap/wiring/broll.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { posToDom } from "../features/common/cell-dom.ts";
import { closeBrollPage, openBrollPanel, runBrollRefresh } from "../features/broll/panel.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const peer = hook.nativePeer;
const NOTE = "Shoot at dawn";
const BOAT = "B-roll: Boat", CAR = "B-roll: Car";

async function openScript(shared, rows) {
  adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Notes",
    rows: ["r1", "r2"].map(id => ({ id, audioText: "Narration", visualText: "" })) }));
  if (!shared) return;
  assert.deepEqual(await hook.enter(), { ok: true });
  for (const [id, words] of Object.entries(rows)) assert.equal(peer.type(id, 0, words, "visualText").kind, "written");
  await delay(20);
}

const places = {
  "the B-roll panel": {
    tells: true,
    keeps: true,
    async open(id) {
      openBrollPanel();
      runBrollRefresh();
      await delay(20);
      document.querySelector(`#broll-panel [data-action="broll-expand"][data-id="${id}"]`).click();
      await delay(20);
    },
    box: id => document.querySelector(`#broll-panel .broll-notes-input[data-id="${id}"]`),
    close: () => closeBrollPage()
  },
  "the B-roll table": {
    tells: true,
    async open() {
      document.querySelector("#btn-production").click();
      await delay(20);
      document.querySelector('#workspace .sheet-tab[data-view-id="broll"]').click();
      await delay(20);
    },
    box: id => document.querySelector(`#workspace .broll-sheet-notes-input[data-id="${id}"]`),
    close: closeWorkspace
  },
  "the shot's details beside the table": {
    async open(id) {
      await places["the B-roll table"].open();
      document.querySelector(`#workspace tr.srow[data-id="${id}"] td`).click();
      await delay(20);
    },
    box: id => document.querySelector(`.broll-insp-notes[data-id="${id}"]`),
    close: closeWorkspace
  }
};

const put = (from, to, text, row = "r1") => peer.replaceHtml({ beat: row, cell: "visual" }, from, to, text);
const add = (at, text, row = "r1") => peer.type(row, at, text, "visualText");
const cut = (from, to, row = "r1") => peer.delete(row, from, to, "visualText");
function together(...writes) {
  peer.hold();
  for (const write of writes) assert.equal(write().kind, "written");
  peer.deliver();
}

const kept = [
  { name: "a letter is added to the name", from: BOAT, act: () => add(12, "s"), now: "Boats" },
  { name: "a letter is taken off the name", from: BOAT, act: () => cut(11, 12), now: "Boa" },
  { name: "the whole name is replaced", from: BOAT, act: () => put(8, 12, "Harbour"), now: "Harbour" },
  { name: "a line is added above", from: BOAT, act: () => add(0, CAR + "\n"), now: "Boat" },
  { name: "a line with the same name is added above", from: BOAT, act: () => add(0, BOAT + "\n"), now: "Boat", at: 1 },
  { name: "the line above is removed", from: CAR + "\n" + BOAT, note: 1, act: () => cut(0, 12), now: "Boat" },
  { name: "the line above, with the same name, is removed", from: BOAT + "\n" + BOAT, note: 1, act: () => cut(0, 13), now: "Boat" },
  { name: "a line is added above and the name changes", from: BOAT, act: () => together(() => add(12, "s"), () => add(0, CAR + "\n")), now: "Boats" },
  { name: "the line above takes the old name", from: CAR + "\n" + BOAT, note: 1, act: () => add(11, "t"), now: "Boat" },
  { name: "the beat is split", from: BOAT, act: () => peer.split("r1", 4), now: "Boat" },
  { name: "the co-writer undoes a new letter", from: BOAT, act: async () => { put(12, 12, "s"); await refreshed(); return peer.undoPeer(); }, now: "Boat" },
  { name: "the co-writer undoes a line added above", from: BOAT, act: async () => { put(0, 0, CAR + "<br>"); await refreshed(); return peer.undoPeer(); }, now: "Boat" },
  { name: "the co-writer deletes the line and undoes that before either arrives", from: BOAT, act: () => together(() => put(0, 12, ""), () => peer.undoPeer()), now: "Boat" }
];

const lost = [
  { name: "the line is deleted", from: BOAT, act: () => cut(0, 12) },
  { name: "the first of two lines with the same name is deleted", from: BOAT + "\n" + BOAT, act: () => cut(0, 13) },
  { name: "the line is deleted and a line with another name follows it", from: BOAT + "\n" + CAR, act: () => cut(0, 13) },
  { name: "a deletion runs from its name into the next line's name", from: BOAT + "\n" + CAR, act: () => cut(7, 20) },
  { name: "a pasted line takes over its label", from: BOAT, act: () => add(8, "Car\nB-roll: ") },
  { name: "two lines swap names", from: BOAT + "\n" + CAR, act: () => together(() => put(8, 12, "Car"), () => put(20, 23, "Boat")) },
  { name: "its beat is joined to the one above, which copies its words", from: { r2: BOAT }, act: () => peer.join("r2", "r1") }
];

async function writeNote(t, place, { from, note = 0 }) {
  const show = t.mock.method(notices, "show", () => ({ dismiss() {} }));
  t.after(() => { place.close(); if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  await openScript(true, typeof from === "string" ? { r1: from } : from);
  const id = currentBrollRecords().brollEntries()[note].id;
  await place.open(id);
  const box = place.box(id);
  assert.ok(box);
  assert.deepEqual(currentDocument().brollShots, []);
  box.focus();
  box.value = NOTE;
  box.setSelectionRange(3, 5);
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  return { id, told: () => show.mock.calls.map(({ arguments: [words] }) => words).filter(words => words.includes("was removed")) };
}

async function refreshed() {
  await delay(40);
  runBrollRefresh();
  await delay(20);
}

for (const [where, place] of Object.entries(places)) {
  for (const { name, act, now, at, ...script } of kept) {
    test(`${where}: a note being written stays with its shot when ${name}`, async t => {
      const { id, told } = await writeNote(t, place, script);
      await act();
      await refreshed();
      const box = place.box(id);
      assert.ok(box, "the note box closed");
      assert.deepEqual([box.value, box.selectionStart, box.selectionEnd, document.activeElement === box, told()], [NOTE, 3, 5, true, []]);
      assert.deepEqual(currentDocument().brollShots, []);
      const entries = currentBrollRecords().brollEntries(), entry = entries.find(shot => shot.id === id);
      assert.equal(entry.name, now);
      if (at !== undefined) assert.equal(entries.indexOf(entry), at);
      box.blur();
      await delay(20);
      assert.deepEqual(currentDocument().brollShots.map(shot => [shot.id, shot.name, shot.notes]), [[id, now, NOTE]]);
      assert.deepEqual(told(), []);
    });
  }

  for (const { name, act, ...script } of lost) {
    test(`${where}: a note is not moved to another shot when ${name}`, async t => {
      const { id, told } = await writeNote(t, place, script);
      await act();
      await refreshed();
      assert.equal(place.box(id), null);
      if (place.tells) assert.equal(told().length, 1);
      if (place.keeps) assert.equal(document.querySelector("#broll-panel .typed-unsaved-text")?.value, NOTE);
      assert.deepEqual(currentBrollRecords().brollEntries().filter(shot => shot.notes), []);
    });
  }
}

for (const shared of [false, true]) {
  test(`${shared ? "shared" : "own script"}: your own edits to the name and a line you add above keep the open shot`, async t => {
    const panel = places["the B-roll panel"];
    t.after(() => { panel.close(); if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
    await openScript(shared, {});
    const cell = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const input = (inputType, data) => {
      const event = new window.InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true });
      Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
      assert.equal(document.activeElement.dispatchEvent(event), false);
    };
    const type = (at, characters) => {
      cell().focus();
      const point = posToDom(cell(), at);
      document.getSelection().setBaseAndExtent(point.node, point.offset, point.node, point.offset);
      for (const data of characters) data === "\n" ? input("insertLineBreak", null) : input("insertText", data);
      settleBeforeCapture();
    };
    type(0, BOAT);
    const id = currentBrollRecords().brollEntries()[0].id;
    await panel.open(id);
    cell().focus();
    type(12, "s");
    await refreshed();
    assert.equal(currentBrollRecords().brollEntries()[0].name, "Boats");
    assert.ok(panel.box(id));
    type(0, "\n");
    type(0, CAR);
    await refreshed();
    assert.deepEqual(currentBrollRecords().brollEntries().map(shot => [shot.name, shot.id === id]), [["Car", false], ["Boats", true]]);
    assert.ok(panel.box(id));
    assert.deepEqual(currentDocument().brollShots, []);
  });
}
