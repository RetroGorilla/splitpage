import { bootApp, closeApp } from "./_app-boot.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { soloUndo } from "./_solo-undo.mjs";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { posToDom } from "../features/common/cell-dom.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { captureExportDocument } from "../bootstrap/wiring/export-capture.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const cellOf = (field, rowId = "r1") => {
  const cell = document.querySelector(`#rows .cell-editable[data-id="${rowId}"][data-field="${field}"]`);
  assert.ok(cell); return cell;
};
function type(cell, at, characters) {
  cell.focus();
  const point = posToDom(cell, at);
  document.getSelection().setBaseAndExtent(point.node, point.offset, point.node, point.offset);
  for (const character of characters) {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    const before = new window.InputEvent("beforeinput", { inputType: "insertText", data: character, bubbles: true, cancelable: true });
    Object.defineProperty(before, "getTargetRanges", { value: () => [range.cloneRange()] });
    if (!cell.dispatchEvent(before)) continue;
    range.deleteContents();
    const text = document.createTextNode(character); range.insertNode(text);
    document.getSelection().setBaseAndExtent(text, character.length, text, character.length);
    cell.dispatchEvent(new window.InputEvent("input", { inputType: "insertText", data: character, bubbles: true }));
  }
}
function read() {
  const doc = currentDocument(), ids = new Map();
  const named = id => { if (!ids.has(id)) ids.set(id, "ID" + ids.size); return ids.get(id); };
  const plain = html => html.replace(/data-broll-id="([^"]+)"/g, (_, id) => 'data-broll-id="' + named(id) + '"');
  return { rows: doc.rows.map(row => [plain(row.visualText), plain(row.audioText)]),
    shots: doc.brollShots.map(shot => [named(shot.id), shot.name, shot.origin ?? null, shot.audioRef ?? null]) };
}

const KEY = (text, id = "ID0") => '<span class="broll-key" data-broll-id="' + id + '" contenteditable="false">' + text + "</span>";
const OTHER = ["Wide", "Other"];
const ROWS = [
  { name: "a line typed at the start of a visual cell", visual: "Close up", field: "visualText", at: 0, typed: "B-roll: ",
    left: { rows: [[KEY("B-roll:") + " Close up", "Pour the coffee"], OTHER], shots: [["ID0", "Close up", "script", "Pour the coffee"]] },
    undone: { rows: [["Close up", "Pour the coffee"], OTHER], shots: [] } },
  { name: "a dashed marker typed at the start of a visual cell", visual: "Mug", field: "visualText", at: 0, typed: "b roll - ",
    left: { rows: [[KEY("b roll-") + " Mug", "Pour the coffee"], OTHER], shots: [["ID0", "Mug", "script", "Pour the coffee"]] },
    undone: { rows: [["Mug", "Pour the coffee"], OTHER], shots: [] } },
  { name: "a marker typed on the second line of a visual cell", visual: "Wide<br>Steam", field: "visualText", at: 5, typed: "B-roll: ",
    left: { rows: [["Wide<br>" + KEY("B-roll:") + " Steam", "Pour the coffee"], OTHER], shots: [["ID0", "Steam", "script", "Pour the coffee"]] },
    undone: { rows: [["Wide<br>Steam", "Pour the coffee"], OTHER], shots: [] } },
  { name: "an inline marker in a visual cell", visual: "VFX rain / Steam", field: "visualText", at: 11, typed: "B-roll: ",
    left: { rows: [["VFX rain / " + KEY("B-roll:") + " Steam", "Pour the coffee"], OTHER], shots: [["ID0", "Steam", "script", "Pour the coffee"]] },
    undone: { rows: [["VFX rain / Steam", "Pour the coffee"], OTHER], shots: [] } },
  { name: "a marker typed in a narration cell", visual: "Wide", field: "audioText", at: 0, typed: "B-roll: ",
    left: { rows: [["Wide", "B-roll: Pour the coffee"], OTHER], shots: [] }, undone: { rows: [["Wide", "Pour the coffee"], OTHER], shots: [] } },
  { name: "a visual cell with nothing to key", visual: "Wide", field: "visualText", at: 4, typed: " shot",
    left: { rows: [["Wide shot", "Pour the coffee"], OTHER], shots: [] }, undone: { rows: [["Wide", "Pour the coffee"], OTHER], shots: [] } },
  { name: "a nameless marker typed in a visual cell", visual: "", field: "visualText", at: 0, typed: "B-roll: ",
    left: { rows: [[KEY("B-roll:") + " ", "Pour the coffee"], OTHER], shots: [] }, undone: { rows: [["", "Pour the coffee"], OTHER], shots: [] } }
];

for (const legacy of [false, true]) {
  const engine = legacy ? "legacy" : "Format 4";
  function selectEngine(t) {
    if (legacy) {
      setSoloFormat4Enabled(false);
      t.after(() => setSoloFormat4Enabled(null));
    }
    return legacy ? undoOwner() : soloUndo;
  }

  for (const row of ROWS) test(`${engine} standalone leave: ${row.name}`, async t => {
    const undo = selectEngine(t);
    writerControls().closeWriter();
    adoptReplacement(migrateRows({ schema: 2, title: "Standalone leave", paragraphsDecided: true, rows: [
      { id: "r1", audioText: "Pour the coffee", visualText: row.visual, status: "todo" }, { id: "r2", audioText: "Other", visualText: "Wide", status: "todo" }
    ] }));
    undo.flush();
    const before = undo.sizes();
    type(cellOf(row.field), row.at, row.typed);
    cellOf("audioText", "r2").focus();
    await Promise.resolve();
    undo.flush();
    const left = read(), after = undo.sizes();
    const entries = legacy || row.field === "audioText" ? 1 : row.typed === "b roll - " ? 4 : 2;
    assert.equal(after.undo - before.undo, entries);
    for (let i = 0; i < entries; i++) {
      undo.undo();
      undo.flush();
    }
    assert.deepEqual({ left, undone: read() }, { left: row.left, undone: row.undone });
  });

  for (const breaks of [1, 2]) test(`${engine} standalone leave: a name below an empty key with ${breaks} line break(s) round-trips inline`, async t => {
    selectEngine(t);
    adoptReplacement(migrateRows({ title: "Standalone B-roll", paragraphsDecided: true, rows: [
      { id: "r1", audioText: "Pour the coffee" }, { id: "r2", audioText: "Other" }
    ] }));
    const other = cellOf("audioText", "r2"), visual = () => cellOf("visualText");
    type(visual(), 0, "B-roll: ");
    other.focus();
    await Promise.resolve();
    visual().focus();
    const point = posToDom(visual(), 2);
    document.getSelection().setBaseAndExtent(point.node, point.offset, point.node, point.offset);
    const event = new window.InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true });
    Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
    if (legacy) {
      assert.equal(visual().dispatchEvent(event), true);
      for (let i = 0; i < breaks; i++) document.getSelection().getRangeAt(0).insertNode(document.createElement("br"));
      visual().dispatchEvent(new window.InputEvent("input", { inputType: "insertLineBreak", bubbles: true }));
    } else {
      for (let i = 0; i < breaks; i++) assert.equal(visual().dispatchEvent(event), false);
      assert.equal(visual().querySelectorAll("br").length, breaks + 1);
    }
    type(visual(), 2 + breaks, "Desk");
    other.focus();
    await Promise.resolve();
    const stored = parseSplitpageFile(buildSplitpageFile(captureExportDocument()));
    const reopened = migrateRows(structuredClone(stored));
    const expected = KEY("B-roll:", visual().querySelector(".broll-key").dataset.brollId) + " Desk" + "<br>".repeat(legacy ? breaks - 1 : breaks);
    assert.deepEqual({
      editor: currentDocument().rows[0].visualText,
      saved: stored.rows[0].visualText,
      reopened: reopened.rows[0].visualText,
      names: reopened.brollShots.map(shot => shot.name)
    }, { editor: expected, saved: expected, reopened: expected, names: ["Desk"] });
  });

}

for (const [label, marker] of [["bold", "<strong>" + KEY("B-roll:", "bs1") + "</strong>"], ["typed prefix", "B-roll: " + KEY("B-roll:", "bs1")]]) {
  test("standalone script edit keeps the filmed shot with " + label + " markup", async () => {
    adoptReplacement(migrateRows({ schema: 2, title: "Gulls", paragraphsDecided: true, rows: [
      { id: "r1", audioText: "Sea", visualText: marker + " gulls" }, { id: "r2", audioText: "Other" }
    ], brollShots: [{ id: "bs1", name: "gulls", status: "shot", notes: "Dawn", origin: "script" }] }));
    const visual = cellOf("visualText");
    type(visual, visual.textContent.length - "B-roll:".length + 1, "!");
    cellOf("audioText", "r2").focus();
    await Promise.resolve();
    soloUndo.flush();
    assert.deepEqual(currentDocument().brollShots.map(({ id, name, status, notes }) => [id, name, status, notes]),
      [["bs1", "gulls!", "shot", "Dawn"]]);
    assert.equal(currentDocument().rows[0].visualText, marker + " gulls!");
  });
}

test("leaving a duplicate B-roll key keeps its formatting and the first shot's history", async () => {
  const key = KEY("B-roll:", "bs1");
  adoptReplacement(migrateRows({ schema: 2, title: "Twins", rows: [
    { id: "r1", audioText: "Sea", visualText: key + " gulls" },
    { id: "r2", audioText: "Sky", visualText: "<strong>" + key + "</strong> clouds" }
  ], brollShots: [{ id: "bs1", name: "gulls", status: "shot", notes: "Dawn", origin: "script" }] }));
  cellOf("visualText", "r2").focus();
  cellOf("audioText").focus();
  await Promise.resolve();
  soloUndo.flush();
  const { rows, brollShots } = currentDocument();
  assert.equal(brollShots.length, 2);
  const second = brollShots.find(shot => shot.name === "clouds");
  assert.ok(second && second.id !== "bs1");
  assert.equal(rows[1].visualText, "<strong>" + KEY("B-roll:", second.id) + "</strong> clouds");
  assert.equal(rows[0].visualText, key + " gulls");
  assert.equal(brollShots.find(shot => shot.id === "bs1").notes, "Dawn");
});
