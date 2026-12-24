import assert from "node:assert/strict";
import test, { after } from "node:test";
import { addBeatCommand, deleteBeatCommand, moveBeatCommand } from "../application/commands/rows.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentDocument, runCommand, sessionStamps, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { fillCellToolbar } from "../features/common/editable-cell.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { checkRowsReference, settleRows } from "./_rows-reference.mjs";
import { splitCell, typeAt } from "./_solo-format4.mjs";
import { soloUndo } from "./_solo-undo.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
document.elementFromPoint = () => null;
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const row = id => document.querySelector('#rows > .row[data-id="' + id + '"]');
const header = id => document.querySelector('#rows > .section-header[data-section-id="' + id + '"]');
const NOTE = '<span class="cmt-anchor" data-cmt="c1">Wide</span> shot';

function open() {
  document.activeElement?.blur();
  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: "r" + (i + 1), audioText: "Two spoken words", visualText: i === 2 ? NOTE : "Wide shot", status: "todo"
  }));
  openSoloDocument(migrateRows({
    schema: 5, title: "Kept", paragraphsDecided: true, rows,
    sections: [{ id: "s1", firstSceneId: "r1", name: "One" }, { id: "s2", firstSceneId: "r5", name: "Two" }],
    comments: [{ id: "c1", sceneId: "r3", author: "Sam", body: "Done", resolved: true, createdAt: "2026-01-01T00:00:00.000Z" }]
  }));
  soloUndo.flush();
}

let made = 0;
const add = afterId => { runCommand(addBeatCommand(afterId, "new" + ++made, sessionStamps)); };
const remove = id => { runCommand(deleteBeatCommand(id)); };

const OWN = { add, remove, moveAfter: (id, target) => { runCommand(moveBeatCommand(id, target, true)); } };

function onOwnAndCoWriterEdits(title, run) {
  test(title, async parent => {
    await parent.test("own command in the old engine", async t => {
      setSoloFormat4Enabled(false);
      t.after(() => setSoloFormat4Enabled(null));
      open();
      await run(OWN);
    });
    // why: in Format 4 your own delete puts the caret in the next beat, so only a co-writer's edit leaves your place alone
    await parent.test("co-writer's edit in a shared script", async t => {
      const peer = await share(t);
      await run({
        add: id => { peer.split(id, 3); }, remove: id => { peer.removeBeat(id); },
        moveAfter: (id, target) => { peer.moveBeat(id, { kind: "beat", id: target, side: "after" }); }
      });
    });
  });
}

async function share(t) {
  open();
  const shared = window.__sharedTest;
  assert.deepEqual(await shared.enter(), { ok: true });
  t.after(() => { if (sharedSession()) shared.leave(); });
  await checkRowsReference("joined");
  return shared.nativePeer;
}

const press = (el, key) => el.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

async function keeps(node, edit, step) {
  const before = currentDocument().rows.map(beat => beat.id);
  window.__renderTest.reset();
  edit();
  await settleRows();
  assert.notDeepEqual(currentDocument().rows.map(beat => beat.id), before, step + " changed the beats");
  assert.deepEqual(window.__renderTest.work().fullPaints, {}, step + " did not paint the whole table");
  assert.ok(node.isConnected, step + " kept the element");
  await checkRowsReference(step);
}

onOwnAndCoWriterEdits("an open beat menu, link box and length box survive an edit to another beat", async edits => {
  const kept = row("r2"), more = kept.querySelector(".row-more");
  more.click();
  const items = kept.querySelector(".row-menu").childElementCount;
  assert.ok(items);
  await keeps(kept, () => edits.add("r6"), "open menu");
  assert.equal(more.getAttribute("aria-expanded"), "true");
  assert.ok(kept.matches(".has-menu-open"));
  assert.equal(kept.querySelector(".row-menu:not([hidden])").childElementCount, items);
  more.click();

  const cell = splitCell("r2", "visualText");
  cell.focus();
  setCellSelection(cell, 0, 4);
  fillCellToolbar(cell);
  kept.querySelector('.visual-cell [data-cmd="link"]').click();
  const link = kept.querySelector(".link-popover:not([hidden]) input");
  link.focus();
  link.value = "example.com/half";
  await keeps(link, () => edits.remove("r7"), "open link box");
  assert.equal(link.value, "example.com/half");
  kept.querySelector('[data-action="link-cancel"]').click();

  kept.querySelector(".row-read").click();
  const length = kept.querySelector(".row-read-input");
  length.value = "0:4";
  await keeps(length, () => edits.moveAfter("r8", "r5"), "open length box");
  assert.equal(length.value, "0:4");
  assert.ok(kept.matches(".is-setting-length"));
  press(length, "Escape");
  await checkRowsReference("closed length box");
});

onOwnAndCoWriterEdits("a beat that is only renumbered keeps its element, caret and typed text", async edits => {
  const kept = row("r4"), cell = splitCell("r4");
  typeAt(cell, 0, "New ");
  soloUndo.flush();
  setCellSelection(cell, 2, 6);
  const before = cellSelection(cell);
  await keeps(cell, () => edits.remove("r2"), "renumbered beat");
  assert.equal(row("r4"), kept);
  assert.equal(document.activeElement, cell);
  assert.deepEqual(cellSelection(cell), before);
  assert.equal(kept.querySelector(".row-num").textContent, "A.3");
  assert.match(kept.querySelector(".row-more").getAttribute("aria-label"), /3 actions$/);
});

testOnBothEditors("a scene name being typed survives a new beat in that scene and its count follows", async () => {
  open();
  const head = header("s1");
  head.querySelector(".section-name").click();
  const input = head.querySelector(".section-rename input");
  input.focus();
  input.value = "Half a na";
  await keeps(input, () => add("r2"), "open scene name");
  assert.equal(header("s1"), head);
  assert.equal(input.value, "Half a na");
  assert.equal(document.activeElement, input);
  assert.match(head.querySelector(".section-stats").textContent, /^5 beats/);
  press(input, "Escape");
});

testOnBothEditors("a finished highlight leaves a kept beat and a resolved comment stays marked", async () => {
  open();
  const kept = row("r3"), anchor = kept.querySelector(".cmt-anchor");
  assert.ok(anchor.matches(".resolved"));
  kept.classList.add("just-merged");
  kept.querySelector(".visual-cell").classList.add("drag-over");
  await keeps(anchor, () => add("r6"), "highlighted beat");
  assert.equal(kept.className, "row");
  assert.equal(kept.querySelector(".visual-cell").className, "cell visual-cell");
  assert.ok(anchor.matches(".resolved"));
});

testOnBothEditors("an edit stamp that has aged is redrawn on a beat nobody changed", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 5, 10, 12) });
  open();
  typeAt(splitCell("r2"), 0, "New ");
  soloUndo.flush();
  document.activeElement.blur();
  add("r3");
  await checkRowsReference("fresh stamp");
  assert.equal(currentDocument().rows[1].updatedAt.slice(0, 7), "2026-06");
  t.mock.timers.setTime(new Date(2026, 5, 11, 13).getTime());
  add("r6");
  await checkRowsReference("aged stamp");
  assert.equal(row("r2").querySelector(".row-meta-who").textContent, "1 day");
});

testOnBothEditors("Split shows edits made while the Writer was open", async () => {
  open();
  writerControls().openWriter();
  add("r2");
  remove("r7");
  writerControls().closeWriter();
  assert.equal(currentDocument().rows.length, 8);
  await checkRowsReference("back from the Writer");
  await keeps(row("r2"), () => remove("r4"), "first edit after the Writer");
});

test("a co-writer's split keeps the beat being dragged, its drop mark and an open menu", async t => {
  const peer = await share(t);
  const dragged = row("r6"), over = row("r7");
  dragged.querySelector(".row-grip").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  dragged.dispatchEvent(new window.MouseEvent("dragstart", { bubbles: true, cancelable: true }));
  over.dispatchEvent(new window.MouseEvent("dragover", { bubbles: true, cancelable: true, clientY: 1 }));
  assert.ok(over.matches(".drop-before, .drop-after"));
  await keeps(dragged, () => peer.split("r2", 4), "co-writer split during a drag");
  assert.ok(dragged.matches('.is-dragging[draggable="true"]'));
  assert.ok(over.matches(".drop-before, .drop-after"));
  dragged.dispatchEvent(new window.Event("dragend", { bubbles: true }));
  await checkRowsReference("after the drag");
  assert.equal(document.querySelector("#rows .is-dragging, #rows .drop-before, #rows .drop-after, #rows .row[draggable]"), null);

  const menu = row("r5").querySelector(".row-menu");
  row("r5").querySelector(".row-more").click();
  await keeps(menu, () => peer.removeBeat("r3"), "co-writer delete with a menu open");
  assert.equal(menu.hidden, false);
  assert.ok(row("r5").matches(".has-menu-open"));
});

testOnBothEditors("a beat that lost its caret spot gets it back at the next structural paint", async () => {
  openSoloDocument(migrateRows({ schema: 5, title: "Spots", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "One line<br>", visualText: "Wide", status: "todo" },
    { id: "r2", audioText: "Two spoken words", visualText: "Wide", status: "todo" }
  ] }));
  await checkRowsReference("opened");
  const cell = row("r1").querySelector('[data-field="audioText"]'), spot = String.fromCharCode(0x200b);
  assert.equal(cell.lastChild.nodeValue, spot);
  cell.lastChild.remove();
  await keeps(row("r1"), () => { runCommand(addBeatCommand("r2", "spots", sessionStamps)); }, "add");
  assert.equal(cell.lastChild.nodeValue, spot);
});
