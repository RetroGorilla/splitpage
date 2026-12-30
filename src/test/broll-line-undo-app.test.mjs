import { bootApp, closeApp, need } from "./_app-boot.mjs";
import { menuItem } from "./_row-menu.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { closeWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { activeBackend, nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellEditing } from "../bootstrap/wiring/editor-owners.ts";
import { currentBrollRecords } from "../bootstrap/wiring/broll.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { beatPos, caretAt } from "../core/flow/flow.ts";
import { posToDom } from "../features/common/cell-dom.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const cellOf = (field, rowId = "r1") => {
  const cell = document.querySelector(`#rows .cell-editable[data-id="${rowId}"][data-field="${field}"]`);
  assert.ok(cell);
  return cell;
};

const KEYED = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> drone';

async function open(t, shared, visualText = "", otherVisual = "Wide", origin = "script") {
  writerControls().closeWriter();
  adoptReplacement(migrateRows({ schema: 2, title: "B-roll line", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "Pour the coffee", visualText }, { id: "r2", audioText: "Other", visualText: otherVisual }
  ], brollShots: visualText.startsWith(KEYED) ? [{ id: "bs1", name: "drone", status: "shot", notes: "Dawn", origin }] : [] }));
  if (!shared) return;
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
}

async function click(cell) {
  cell.focus();
  await settled();
}

async function mouseClick(button) {
  assert.ok(button);
  button.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
  await click(button);
  button.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
  if (button.isConnected) button.click();
  await settled();
}

async function tickAndNote(t, text) {
  t.after(closeWorkspace);
  const press = async selector => { need(selector).focus(); await settled(); need(selector).click(); await settled(); };
  await press("#btn-production");
  await press('#workspace .sheet-tab[data-view-id="broll"]');
  await press("#workspace .broll-sheet-filmed");
  const box = need("#workspace .broll-sheet-notes-input");
  box.focus();
  box.value = text;
  box.dispatchEvent(new window.Event("input", { bubbles: true }));
  box.dispatchEvent(new window.Event("change", { bubbles: true }));
  box.blur();
  await settled();
  closeWorkspace();
  await settled();
}

function type(cell, at, characters) {
  cell.focus();
  const point = posToDom(cell, at);
  document.getSelection().setBaseAndExtent(point.node, point.offset, point.node, point.offset);
  typeOn(characters);
}

function typeOn(characters) {
  for (const character of characters) {
    const event = new window.InputEvent("beforeinput", { inputType: "insertText", data: character, bubbles: true, cancelable: true });
    Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
    assert.equal(document.activeElement.dispatchEvent(event), false);
  }
  settleBeforeCapture();
}

const deleteName = cell => deleteBetween(cell, 1, cell.textContent.length - "B-roll:".length + 1);

function deleteBetween(cell, start, end) {
  cell.focus();
  const from = posToDom(cell, start), to = posToDom(cell, end);
  document.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  const event = new window.InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, cancelable: true });
  Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
  assert.equal(cell.dispatchEvent(event), false);
  settleBeforeCapture();
}

async function press(key, extra = {}) {
  const event = new window.KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true, ...extra });
  document.activeElement.dispatchEvent(event);
  await settled();
}
const undo = () => press("z");
const redo = () => press("Z", { shiftKey: true });

const plain = html => html.replace(/<[^>]+>/g, "");
const script = () => currentDocument().rows.map(row => [plain(row.visualText ?? ""), plain(row.audioText)]);
const shots = () => currentDocument().brollShots.map(shot => [shot.id, shot.name]);

async function pressUntil(step, done) {
  for (let count = 1; count <= 20; count++) {
    await step();
    if (done()) return count;
  }
  assert.fail("still not there after 20 presses: " + JSON.stringify(script()));
}

for (const shared of [false, true]) {
  const mode = shared ? "shared" : "own script";

  for (const writer of [false, true]) {
    for (const control of ["Find", "Search", "the view button", "Alt+Down on the last beat", "a drop in the same position", "a move to a missing beat"]) {
      test(`${mode}, ${writer ? "Writer" : "Split"}: ${control} leaves the words and B-roll shot available to redo`, async t => {
        await open(t, shared);
        let narration = () => cellOf("audioText", "r2");
        if (writer) {
          writerControls().openWriter();
          t.after(() => writerControls().closeWriter());
          const flow = writerControls().writerFlowControl();
          flow.openVisual("r1");
          type(document.querySelector(".wr-flow-visual-text"), 0, "B-roll: drone");
          await press("Escape", { ctrlKey: false });
          flow.place(caretAt(beatPos("r2", 5)), true);
          narration = () => document.querySelector("#writer-doc");
          typeOn(" words");
        } else {
          type(cellOf("visualText"), 0, "B-roll: drone");
          await click(narration());
          type(narration(), 5, " words");
        }
        const written = [script(), shots()];
        assert.equal(written[0][1][1], "Other words");
        assert.equal(written[1].length, 1);
        const count = await pressUntil(undo, () => shots().length === 0);
        assert.equal(script()[1][1], "Other");
        if (control === "Find") {
          await press("f");
          assert.equal(document.activeElement.id, "find-input");
          await press("Escape", { ctrlKey: false });
        } else if (control === "Search") {
          await mouseClick(document.getElementById("btn-command"));
          await press("Escape", { ctrlKey: false });
        } else if (control === "the view button") {
          if (!writer) await mouseClick(document.getElementById("btn-production"));
          await mouseClick(document.getElementById("btn-split"));
          narration = () => cellOf("audioText", "r2");
        } else if (control === "Alt+Down on the last beat") {
          if (writer) writerControls().writerFlowControl().place(caretAt(beatPos("r2", 5)), true);
          else await click(narration());
          await press("ArrowDown", { ctrlKey: false, altKey: true });
        } else {
          const target = control === "a drop in the same position" ? "r1" : "missing";
          const result = activeBackend().structure({ kind: "move-beat", id: "r2", target, after: true });
          assert.equal(result.kind, target === "missing" ? "rejected" : "noop");
          await settled();
        }
        assert.deepEqual(shots(), []);
        await click(narration());
        for (let step = 0; step < count; step++) await redo();
        assert.deepEqual([script(), shots()], written);
      });
    }

    test(`${mode}, ${writer ? "Writer" : "Split"}: joining a beat with a waiting B-roll line carries its shot into the join`, async t => {
      await open(t, shared, "Wide", "");
      type(cellOf("visualText", "r2"), 0, "B-roll: drone");
      await click(cellOf("audioText"));
      await undo();
      assert.deepEqual(shots(), []);
      if (writer) {
        writerControls().openWriter();
        t.after(() => writerControls().closeWriter());
        writerControls().writerFlowControl().place(caretAt(beatPos("r2", 0)), true);
      } else {
        const cell = cellOf("audioText", "r2");
        await click(cell);
        document.getSelection().collapse(cell.firstChild, 0);
      }
      await press("Backspace", { ctrlKey: false, altKey: writer });
      assert.equal(script().length, 1);
      assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
      await tickAndNote(t, "After the join");
      assert.deepEqual(currentDocument().brollShots.map(({ status, notes }) => [status, notes]), [["shot", "After the join"]]);
    });
  }

  for (const edit of ["Ctrl+Enter", "delete", "move"]) {
    test(`${mode}: one Undo takes back ${edit} after a shot is undone`, async t => {
      await open(t, shared);
      type(cellOf("visualText"), 0, "B-roll: drone");
      await click(cellOf("audioText", "r2"));
      await undo();
      assert.deepEqual(shots(), []);
      const before = script();
      if (edit === "Ctrl+Enter") await press("Enter");
      else if (edit === "delete") {
        await mouseClick(menuItem("r1", "delete-row"));
        await mouseClick(menuItem("r1", "delete-row"));
        await click(cellOf("audioText", "r2"));
      }
      else cellEditing().moveRow("r2", "r1", false);
      await settled();
      assert.notDeepEqual(script(), before);
      await undo();
      assert.deepEqual(script(), before);
      assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
      if (edit === "delete") {
        await tickAndNote(t, "Restored");
        assert.deepEqual(currentDocument().brollShots.map(({ status, notes }) => [status, notes]), [["shot", "Restored"]]);
      }
    });
  }

  test(`${mode}: the first mouse click in the B-roll side panel marks a waiting line filmed`, async t => {
    await open(t, shared);
    await mouseClick(document.getElementById("btn-broll"));
    t.after(() => { if (!document.getElementById("broll-panel").hidden) document.getElementById("btn-broll").click(); });
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    await undo();
    assert.deepEqual(shots(), []);
    await mouseClick(document.querySelector('#broll-panel [data-action="broll-status-toggle"]'));
    assert.deepEqual(currentDocument().brollShots.map(({ name, status }) => [name, status]), [["drone", "shot"]]);
  });

  test(`${mode}: a note attaches to the same row when Undo takes back its shot in Production`, async t => {
    await open(t, shared);
    t.after(closeWorkspace);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    await mouseClick(document.getElementById("btn-production"));
    await mouseClick(document.querySelector('#workspace .sheet-tab[data-view-id="broll"]'));
    await undo();
    assert.deepEqual(shots(), []);
    const note = () => document.querySelector("#workspace .broll-sheet-notes-input");
    const id = note().dataset.id;
    for (const value of ["D", "Dawn"]) {
      const box = note();
      await click(box);
      box.value = value;
      box.dispatchEvent(new window.Event("input", { bubbles: true }));
      box.dispatchEvent(new window.Event("change", { bubbles: true }));
      await settled();
      assert.equal(note().dataset.id, id);
      assert.deepEqual(currentDocument().brollShots.map(shot => [shot.id, shot.notes]), [[id, value]]);
    }
  });

  for (const change of ["rename", "prop", "fields"]) {
    test(`${mode}: ${change} can be the first change to a shot whose key was undone`, async t => {
      await open(t, shared);
      type(cellOf("visualText"), 0, "B-roll: drone");
      await click(cellOf("audioText", "r2"));
      await undo();
      const records = currentBrollRecords(), entry = records.brollEntries()[0];
      assert.deepEqual(shots(), []);
      if (change === "rename") assert.equal(records.renameBrollInScript(entry, "pier").changed, true);
      else if (change === "prop") assert.equal(records.addBrollProp(entry.id, "Lamp").changed, true);
      else assert.equal(nativeEditorRecords().registry.setShots([entry.id], { reshoot: true, location: "Docks" }, { name: "Jo" }).changed, true);
      await settled();
      const [shot] = currentDocument().brollShots;
      assert.equal(shot.id, entry.id);
      if (change === "rename") assert.deepEqual([shot.name, script()[0][0]], ["pier", "B-roll: pier"]);
      else if (change === "prop") assert.deepEqual(shot.props.map(prop => prop.name), ["Lamp"]);
      else assert.deepEqual([shot.reshoot, shot.location, currentDocument().people.find(person => person.id === shot.owner)?.name], [true, "Docks", "Jo"]);
    });
  }

  test(`${mode}: the next edit restores the waiting line alongside a shot that was already keyed`, async t => {
    await open(t, shared, "", "");
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    type(cellOf("visualText", "r2"), 0, "B-roll: pier");
    await click(cellOf("audioText"));
    await undo();
    await undo();
    assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
    await redo();
    await redo();
    assert.deepEqual(shots().map(([, name]) => name), ["drone", "pier"]);
    await undo();
    type(cellOf("audioText"), 0, "More ");
    await settled();
    assert.deepEqual(shots().map(([, name]) => name), ["drone", "pier"]);
  });

  test(`${mode}: replacing the script with the same beat IDs discards its waiting lines`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    await undo();
    const id = currentBrollRecords().brollEntries()[0].id;
    if (shared) assert.deepEqual(hook.leave(), { ok: true });
    await open(t, shared);
    type(cellOf("audioText", "r2"), 5, "!");
    await settled();
    assert.equal(currentBrollRecords().pendingShot(id), undefined);
    assert.deepEqual(shots(), []);
  });

  test(`${mode}: redo after undoing past a B-roll line brings back what was written after it`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await press("Enter");
    const added = currentDocument().rows[1].id;
    type(cellOf("visualText", added), 0, "New picture");
    const written = script(), named = shots();
    assert.deepEqual(written, [["B-roll: drone", "Pour the coffee"], ["New picture", ""], ["Wide", "Other"]]);
    assert.deepEqual(named.map(([, name]) => name), ["drone"]);

    const presses = await pressUntil(undo, () => script()[0][0] === "");
    assert.deepEqual(script(), [["", "Pour the coffee"], ["Wide", "Other"]]);
    for (let i = 0; i < presses; i++) await redo();
    assert.deepEqual([script(), shots()], [written, named]);
  });

  test(`${mode}: a click elsewhere after undoing past a B-roll line keeps the redo steps`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    cellOf("audioText", "r2").focus();
    await settled();
    type(cellOf("audioText", "r2"), 5, " words");
    await settled();
    const written = script(), named = shots();
    assert.deepEqual(written, [["B-roll: drone", "Pour the coffee"], ["Wide", "Other words"]]);
    assert.deepEqual(named.map(([, name]) => name), ["drone"]);

    const presses = await pressUntil(undo, () => shots().length === 0);
    assert.deepEqual(script(), [["B-roll: drone", "Pour the coffee"], ["Wide", "Other"]]);
    cellOf("visualText").focus();
    await settled();
    cellOf("audioText", "r2").focus();
    await settled();
    assert.deepEqual(shots(), []);
    for (let i = 0; i < presses; i++) await redo();
    assert.deepEqual([script(), shots()], [written, named]);
  });

  test(`${mode}: a B-roll line cut short by undo keeps its redo step when the cell is left`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone shot");
    await undo();
    assert.deepEqual([script()[0][0].trim(), shots()], ["B-roll: drone", []]);
    await click(cellOf("audioText", "r2"));
    await redo();
    assert.equal(script()[0][0], "B-roll: drone shot");
    await click(cellOf("audioText", "r2"));
    assert.deepEqual(shots().map(([, name]) => name), ["drone shot"]);
  });

  test(`${mode}: a B-roll line cut short by undo gets its shot from the next edit, in one undo step before it`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone shot");
    await undo();
    await click(cellOf("audioText", "r2"));
    type(cellOf("audioText", "r2"), 5, "!");
    await settled();
    const written = script(), named = shots();
    assert.deepEqual([written.map(([, audio]) => audio), named.map(([, name]) => name)], [["Pour the coffee", "Other!"], ["drone"]]);
    await undo();
    assert.deepEqual([script()[1][1], shots()], ["Other", named]);
    await redo();
    assert.deepEqual([script(), shots()], [written, named]);
  });

  for (const next of ["an edit in another beat", "going straight to Production"]) {
    test(`${mode}: after undoing past the shot of a B-roll line, ${next} gives it a shot that Production can edit`, async t => {
      await open(t, shared);
      type(cellOf("visualText"), 0, "B-roll: drone");
      await press("Enter");
      await pressUntil(undo, () => script().length === 2);
      assert.deepEqual([script()[0][0], shots()], ["B-roll: drone", []]);
      if (next === "an edit in another beat") {
        await click(cellOf("audioText", "r2"));
        type(cellOf("audioText", "r2"), 5, " and more");
        await settled();
        assert.equal(script()[1][1], "Other and more");
        assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
      }
      await tickAndNote(t, "Dawn only");
      assert.deepEqual(currentDocument().brollShots.map(({ name, status, notes }) => [name, status, notes]), [["drone", "shot", "Dawn only"]]);
    });
  }

  test(`${mode}: undoing past the shot of a B-roll line from another cell gives the shot back with the next edit there`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone shot");
    await click(cellOf("audioText"));
    type(cellOf("audioText"), 0, "Well ");
    await pressUntil(undo, () => shots().length === 0);
    assert.deepEqual(script()[0], ["B-roll: drone shot", "Pour the coffee"]);
    await click(cellOf("audioText"));
    type(cellOf("audioText"), 0, "So ");
    await settled();
    assert.deepEqual([script()[0], shots().map(([, name]) => name)], [["B-roll: drone shot", "So Pour the coffee"], ["drone shot"]]);
  });

  test(`${mode}: writing on in a B-roll line after undoing past its shot waits until the line is left`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    await pressUntil(undo, () => shots().length === 0);
    type(cellOf("visualText"), 13, "s");
    await settled();
    assert.deepEqual([script()[0][0], shots()], ["B-roll: drones", []]);
    await click(cellOf("audioText", "r2"));
    assert.deepEqual([script()[0][0], shots().map(([, name]) => name)], ["B-roll: drones", ["drones"]]);
    await undo();
    assert.deepEqual([script()[0][0], shots()], ["B-roll: drones", []]);
  });

  test(`${mode}: a name typed onto an empty B-roll line whose shot was undone lands after the label`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll:");
    await click(cellOf("audioText", "r2"));
    await undo();
    assert.equal(cellOf("visualText").querySelector(".broll-key"), null);
    await click(cellOf("audioText", "r2"));
    type(cellOf("visualText"), 7, "drone");
    await click(cellOf("audioText", "r2"));
    assert.deepEqual([script()[0][0], shots().map(([, name]) => name)], ["B-roll: drone", ["drone"]]);
  });

  test(`${mode}: adding a beat elsewhere after undoing past the shot of a B-roll line gives the line its shot`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    await pressUntil(undo, () => shots().length === 0);
    await click(cellOf("audioText", "r2"));
    await press("Enter");
    assert.deepEqual([script().length, shots().map(([, name]) => name)], [3, ["drone"]]);
  });

  test(`${mode}: the Writer gives a B-roll line its shot back with the next words after undoing past it`, async t => {
    await open(t, shared);
    writerControls().openWriter();
    t.after(() => { writerControls().closeWriter(); });
    const flow = writerControls().writerFlowControl();
    const visual = () => document.querySelector(".wr-flow-visual-text");
    flow.openVisual("r1");
    type(visual(), 0, "B-roll: drone");
    await press("Escape", { ctrlKey: false });
    assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
    flow.place(caretAt(beatPos("r2", 5)), true);
    typeOn("x");
    await pressUntil(undo, () => shots().length === 0);
    assert.deepEqual(script(), [["B-roll: drone", "Pour the coffee"], ["Wide", "Other"]]);
    flow.openVisual("r1");
    await settled();
    await press("Escape", { ctrlKey: false });
    flow.place(caretAt(beatPos("r2", 5)), true);
    typeOn("yy");
    await settled();
    assert.deepEqual([script(), shots().map(([, name]) => name)], [[["B-roll: drone", "Pour the coffee"], ["Wide", "Otheryy"]], ["drone"]]);
  });

  test(`${mode}: undoing the name of a B-roll line first left empty takes its shot back out of Production`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll:");
    await click(cellOf("audioText", "r2"));
    const empty = script()[0][0];
    assert.deepEqual([empty.trim(), shots()], ["B-roll:", []]);
    type(cellOf("visualText"), empty.length === 7 ? 1 : 2, "drone");
    await click(cellOf("audioText", "r2"));
    const first = shots();
    assert.deepEqual(first.map(([, name]) => name), ["drone"]);
    const end = cellOf("visualText").textContent.length - "B-roll:".length + 1;
    type(cellOf("visualText"), end, "s");
    await click(cellOf("audioText", "r2"));
    const second = shots();

    const presses = await pressUntil(undo, () => script()[0][0].trim() === "B-roll:");
    assert.deepEqual([presses, shots()], [shared ? 3 : 2, []]);
    await pressUntil(redo, () => script()[0][0].includes("drone") && shots().length === 1);
    assert.deepEqual(shots(), first);
    await pressUntil(redo, () => script()[0][0].includes("drones"));
    assert.deepEqual(shots(), second);
  });

  test(`${mode}: undoing one word of the first name of a B-roll line keeps the redo step and the shot's name`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: ");
    await click(cellOf("audioText", "r2"));
    type(cellOf("visualText"), 2, "drone shot");
    await undo();
    await click(cellOf("audioText", "r2"));
    if (!shared) assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
    await redo();
    assert.equal(script()[0][0], "B-roll: drone shot");
    await click(cellOf("audioText", "r2"));
    assert.deepEqual(shots().map(([, name]) => name), ["drone shot"]);
  });

  test(`${mode}: a B-roll name typed and deleted before the line was left stays out of Production after undo and redo`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: ");
    await click(cellOf("audioText", "r2"));
    type(cellOf("visualText"), 2, "drone");
    deleteName(cellOf("visualText"));
    await click(cellOf("audioText", "r2"));
    const written = script();
    assert.deepEqual([written[0][0].trim(), shots()], ["B-roll:", []]);
    const presses = await pressUntil(undo, () => script()[0][0] === "");
    for (let i = 0; i < presses; i++) await redo();
    assert.deepEqual([script(), shots()], [written, []]);
  });

  for (const cleared of shared ? [false] : [false, true]) test(`${mode}: a B-roll name deleted by hand keeps the shot's details through later undos${cleared ? ", also when the undo steps before it were cleared" : ""}`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll:");
    await click(cellOf("audioText", "r2"));
    type(cellOf("visualText"), cellOf("visualText").textContent.length - "B-roll:".length + 1, "drone");
    await click(cellOf("audioText", "r2"));
    await undo();
    assert.deepEqual([script()[0][0].trim(), shots().map(([, name]) => name)], shared ? ["B-roll: drone", ["drone"]] : ["B-roll:", []]);
    await redo();
    await tickAndNote(t, "Dawn only");
    const kept = () => currentDocument().brollShots.map(({ status, notes }) => [status, notes]);
    assert.deepEqual(kept(), [["shot", "Dawn only"]]);
    if (cleared) activeBackend().clearUndo();

    deleteName(cellOf("visualText"));
    await click(cellOf("audioText", "r2"));
    assert.equal(script()[0][0].trim(), "B-roll:");
    type(cellOf("audioText", "r2"), 5, "!");
    await undo();
    assert.deepEqual([script()[1][1], kept()], ["Other", [["shot", "Dawn only"]]]);
    await undo();
    assert.deepEqual([script()[0][0].trim(), kept()], ["B-roll: drone", [["shot", "Dawn only"]]]);
  });

  test(`${mode}: one undo takes a letter out of a B-roll line that was left, and one redo brings it back`, async t => {
    await open(t, shared, KEYED);
    const before = shots();
    type(cellOf("visualText"), 7, "s");
    cellOf("audioText", "r2").focus();
    await settled();
    const edited = shots();
    if (!shared) assert.deepEqual(edited, [[before[0][0], "drones"]]);
    type(cellOf("audioText", "r2"), 5, "!");
    await undo();
    assert.deepEqual([script(), shots()], [[["B-roll: drones", "Pour the coffee"], ["Wide", "Other"]], edited]);
    await undo();
    assert.deepEqual([script(), shots()], [[["B-roll: drone", "Pour the coffee"], ["Wide", "Other"]], before]);
    await redo();
    assert.deepEqual([script(), shots()], [[["B-roll: drones", "Pour the coffee"], ["Wide", "Other"]], edited]);
    await redo();
    assert.deepEqual([script(), shots()], [[["B-roll: drones", "Pour the coffee"], ["Wide", "Other!"]], edited]);
  });

  test(`${mode}: a click elsewhere after undoing one word of a B-roll line keeps the redo step`, async t => {
    await open(t, shared, KEYED);
    type(cellOf("visualText"), 7, " over town");
    cellOf("audioText", "r2").focus();
    await settled();
    await undo();
    assert.equal(script()[0][0].trim(), "B-roll: drone over");
    cellOf("visualText").focus();
    await settled();
    cellOf("audioText", "r2").focus();
    await settled();
    if (!shared) assert.deepEqual(shots().map(([, name]) => name), ["drone over"]);
    await redo();
    assert.equal(script()[0][0], "B-roll: drone over town");
    if (!shared) assert.deepEqual(shots().map(([, name]) => name), ["drone over town"]);
  });

  for (const leaves of [false, true]) {
    test(`${mode}: a line edited and deleted ${leaves ? "after leaving" : "without leaving"} the cell leaves its last words in the list and the file`, async t => {
      await open(t, shared, KEYED + "<br>slow");
      const words = "\nslow pan".length + 1 + " drone".length;
      type(cellOf("visualText"), words - " pan".length, " pan");
      if (leaves) {
        await click(cellOf("audioText", "r2"));
        await click(cellOf("visualText"));
      }
      deleteBetween(cellOf("visualText"), 0, words);
      await settled();
      const left = () => currentDocument().brollShots.map(({ id, name, desc, status, notes }) => [id, name, desc, status, notes]);
      const kept = [["bs1", "drone", "slow pan", "shot", "Dawn"]];
      assert.deepEqual([script()[0][0], left()], ["", kept]);
      assert.deepEqual(currentBrollRecords().brollEntries().map(({ name, desc, orphaned }) => [name, desc, orphaned]), [["drone", "slow pan", true]]);
      const saved = JSON.parse(buildSplitpageFile(exportDocumentOf(currentDocument())));
      assert.deepEqual(saved.brollShots.map(({ name, desc }) => [name, desc]), [["drone", "slow pan"]]);
      await undo();
      assert.equal(script()[0][0], "B-roll: droneslow pan");
      await redo();
      assert.deepEqual([script()[0][0], left()], ["", kept]);
    });
  }

  test(`${mode}: a shot made in the list keeps its name and description when its line loses the name first`, async t => {
    await open(t, shared, KEYED + "<br>slow pan", "Wide", "list");
    const before = currentDocument().brollShots.map(({ id, name, desc }) => [id, name, desc]);
    assert.deepEqual(before, [["bs1", "drone", "slow pan"]]);
    deleteBetween(cellOf("visualText"), 1, 1 + " drone".length);
    await click(cellOf("audioText", "r2"));
    await click(cellOf("visualText"));
    deleteBetween(cellOf("visualText"), 0, 1 + "\nslow pan".length);
    await settled();
    assert.equal(script()[0][0], "");
    assert.deepEqual(currentDocument().brollShots.map(({ id, name, desc }) => [id, name, desc]), before);
  });

  test(`${mode}: a line typed, described and deleted in one session leaves its description`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    const cell = cellOf("visualText"), end = 1 + " drone".length;
    cell.focus();
    const point = posToDom(cell, end);
    document.getSelection().collapse(point.node, point.offset);
    await press("Enter", { ctrlKey: false, shiftKey: true });
    typeOn("slow pan");
    assert.equal(currentBrollRecords().brollEntries()[0].desc, "slow pan");
    deleteBetween(cellOf("visualText"), 0, end + "\nslow pan".length);
    await settled();
    assert.equal(script()[0][0], "");
    assert.deepEqual(currentDocument().brollShots.map(({ name, desc }) => [name, desc]), [["drone", "slow pan"]]);
  });

  test(`${mode}: a B-roll line left plain by redo gets its shot with the next edit, and undo and redo keep both`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await press("Enter");
    type(cellOf("visualText", currentDocument().rows[1].id), 0, "New picture");
    await pressUntil(undo, () => script()[0][0] === "");
    await pressUntil(redo, () => script().length === 3);
    assert.deepEqual(shots(), []);

    type(cellOf("visualText", currentDocument().rows[1].id), 0, "Other picture");
    await settled();
    const written = script(), named = shots();
    assert.deepEqual(written, [["B-roll: drone", "Pour the coffee"], ["Other picture", ""], ["Wide", "Other"]]);
    assert.deepEqual(named.map(([, name]) => name), ["drone"]);
    const presses = await pressUntil(undo, () => script().length === 2);
    assert.deepEqual([document.activeElement, shots()], [cellOf("visualText"), []]);
    for (let i = 0; i < presses; i++) await redo();
    assert.deepEqual([script(), shots()], [written, named]);
  });
}

for (const peerEdit of ["edit", "delete", "key"]) {
  test(`shared: a co-writer can ${peerEdit} a waiting line before the next local edit`, async t => {
    await open(t, true);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await click(cellOf("audioText", "r2"));
    await undo();
    assert.deepEqual(shots(), []);
    const peer = hook.nativePeer;
    const change = peerEdit === "edit" ? peer.type("r1", 13, "s", "visualText")
      : peerEdit === "delete" ? peer.removeBeat("r1") : peer.closeBroll("r1");
    assert.equal(change.kind, "written");
    await settled();
    const keyed = shots();
    type(cellOf("audioText", "r2"), 5, "!");
    await settled();
    assert.deepEqual(shots().map(([, name]) => name), peerEdit === "edit" ? ["drones"] : peerEdit === "key" ? ["drone"] : []);
    if (peerEdit === "key") assert.deepEqual(shots(), keyed);
    const { app, peer: copy } = hook.read();
    assert.deepEqual(app, copy);
  });
}

test("shared: Redo leaves one label and the co-writer's shot on a line they turned into a shot", async t => {
  await open(t, true);
  type(cellOf("visualText"), 0, "B-roll: drone");
  await press("Enter");
  const undone = await pressUntil(undo, () => script().length === 2);
  assert.deepEqual([script()[0][0], shots()], ["B-roll: drone", []]);
  await click(cellOf("audioText", "r2"));
  assert.equal(hook.nativePeer.closeBroll("r1").kind, "written");
  await settled();
  const [theirs] = shots();
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "shots", ids: [theirs[0]], fields: { status: "shot", notes: "Dawn" } }).kind, "written");
  await settled();

  const kept = () => currentDocument().brollShots.map(({ name, status, notes }) => [name, status, notes]);
  const single = () => {
    assert.deepEqual(script().map(([visual]) => visual), ["B-roll: drone", "", "Wide"]);
    assert.deepEqual(kept(), [["drone", "shot", "Dawn"]]);
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
  };
  for (let i = 0; i < undone; i++) await redo();
  single();
  for (let i = 0; i < undone; i++) await undo();
  assert.deepEqual([script()[0][0], kept()], ["B-roll: drone", [["drone", "shot", "Dawn"]]]);
  for (let i = 0; i < undone; i++) await redo();
  single();
  const state = hook.snapshot(), written = [script(), currentDocument().brollShots];
  assert.deepEqual(hook.leave(), { ok: true });
  await open(t, false);
  assert.deepEqual(await hook.enterFrom(state), { ok: true });
  await settled();
  assert.deepEqual([script(), currentDocument().brollShots], written);
});

test("shared: undoing a B-roll line keeps the Filmed mark and note a co-writer put on its shot", async t => {
  await open(t, true);
  type(cellOf("visualText"), 0, "B-roll: drone");
  await click(cellOf("audioText", "r2"));
  const [[id]] = shots();
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "shots", ids: [id], fields: { status: "shot", notes: "Dawn" } }).kind, "written");
  await settled();
  const listed = () => currentBrollRecords().brollEntries().map(({ name, status, notes, orphaned }) => [name, status, notes, orphaned]);
  const same = () => {
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
  };
  await undo();
  assert.deepEqual([script()[0][0], listed()], ["B-roll: drone", [["drone", "shot", "Dawn", false]]]);
  await click(cellOf("visualText"));
  await click(cellOf("audioText", "r2"));
  assert.deepEqual([script()[0][0], listed()], ["B-roll: drone", [["drone", "shot", "Dawn", false]]]);
  same();
  const presses = await pressUntil(undo, () => script()[0][0] === "");
  assert.deepEqual(listed(), [["drone", "shot", "Dawn", true]]);
  for (let i = 0; i <= presses; i++) await redo();
  assert.deepEqual([script()[0][0], listed(), shots()], ["B-roll: drone", [["drone", "shot", "Dawn", false]], [[id, "drone"]]]);
  same();
});

for (const writer of [false, true]) {
  test(`shared, ${writer ? "Writer" : "Split"}: undoing one's own changes to a co-writer's mark and note, then the line, keeps the co-writer's`, async t => {
    await open(t, true);
    let leave = () => click(cellOf("audioText", "r2"));
    if (writer) {
      writerControls().openWriter();
      t.after(() => writerControls().closeWriter());
      const flow = writerControls().writerFlowControl();
      flow.openVisual("r1");
      type(document.querySelector(".wr-flow-visual-text"), 0, "B-roll: drone");
      await press("Escape", { ctrlKey: false });
      leave = async () => { flow.place(caretAt(beatPos("r2", 5)), true); await settled(); };
    } else type(cellOf("visualText"), 0, "B-roll: drone");
    await leave();
    const [[id]] = shots();
    assert.equal(hook.nativePeer.registry({ kind: "set", collection: "shots", ids: [id], fields: { status: "shot", notes: "Dawn" } }).kind, "written");
    await settled();
    const listed = () => currentDocument().brollShots.map(({ status, notes }) => [status, notes]);
    await tickAndNote(t, "Dusk");
    assert.deepEqual(listed(), [["unshot", "Dusk"]]);
    await leave();
    await pressUntil(undo, () => listed()[0][0] === "shot" && listed()[0][1] === "Dawn");
    await undo();
    assert.deepEqual([script()[0][0], shots(), listed()], ["B-roll: drone", [[id, "drone"]], [["shot", "Dawn"]]]);
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
  });
}

test("shared: Undo at an added shot a co-writer wrote on says so once and leaves the narration alone", async t => {
  await open(t, true);
  const shown = t.mock.method(notices, "show");
  await click(cellOf("audioText", "r2"));
  type(cellOf("audioText", "r2"), 5, "s");
  assert.equal(nativeEditorRecords().registry.addShot("crane").run.changed, true);
  await settled();
  const [[id]] = shots();
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Dawn" } }).kind, "written");
  await settled();
  await click(cellOf("audioText", "r2"));
  await undo();
  assert.deepEqual([script()[1][1], shots()], ["Others", [[id, "crane"]]]);
  assert.deepEqual(shown.mock.calls.map(call => call.arguments), [["That step could not be undone because someone else changed it.", "warn"]]);
  await undo();
  assert.deepEqual([script()[1][1], shots()], ["Other", [[id, "crane"]]]);
});

test("shared: a typed shot two people renamed at once stays in the list and in a saved file after both people's Undo", async t => {
  await open(t, true);
  type(cellOf("visualText"), 0, "B-roll: drone");
  await click(cellOf("audioText", "r2"));
  await tickAndNote(t, "Dawn");
  const [[id]] = shots();
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.registry({ kind: "renameScriptShot", id, rowId: "r1", previous: "drone", name: "pier" }).kind, "written");
  await click(cellOf("audioText", "r2"));
  nativeEditorRecords().registry.renameScriptShot({ id, name: "drone", rowId: "r1", markerless: false, ordinal: 0 }, "quay");
  await settled();
  hook.nativePeer.deliver();
  await settled();
  const kept = () => {
    const name = script()[0][0].replace("B-roll:", "").trim(), expected = [[id, name, "shot", "Dawn"]];
    const read = document => document.brollShots.map(({ id, name, status, notes }) => [id, name, status, notes]);
    assert.ok(name);
    assert.deepEqual(read(currentDocument()), expected);
    assert.deepEqual(read(migrateRows(JSON.parse(buildSplitpageFile(exportDocumentOf(currentDocument()))))), expected);
    assert.deepEqual(currentBrollRecords().brollEntries().map(({ id, name, notes, orphaned }) => [id, name, notes, orphaned]), [[id, name, "Dawn", false]]);
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
  };
  assert.deepEqual(currentDocument().brollShots.map(({ id, status, notes }) => [id, status, notes]), [[id, "shot", "Dawn"]]);
  await undo();
  assert.equal(hook.nativePeer.undoPeer().kind, "written");
  await settled();
  kept();
});

test("shared: one narration edit gives two waiting beats their shots", async t => {
  await open(t, true, "", "");
  for (const [beat, name] of [["r1", "drone"], ["r2", "pier"]]) {
    assert.equal(hook.nativePeer.type(beat, 0, "B-roll: " + name, "visualText").kind, "written");
  }
  await settled();
  await click(cellOf("visualText"));
  await click(cellOf("visualText", "r2"));
  await click(cellOf("audioText"));
  assert.deepEqual(shots().map(([, name]) => name), ["drone", "pier"]);
  await undo();
  await undo();
  assert.deepEqual(shots(), []);
  type(cellOf("audioText"), 0, "A ");
  await settled();
  assert.deepEqual(shots().map(([, name]) => name).sort(), ["drone", "pier"]);
  await undo();
  assert.equal(script()[0][1], "Pour the coffee");
  assert.equal(shots().length, 2);
  const { app, peer } = hook.read();
  assert.deepEqual(app, peer);
});
