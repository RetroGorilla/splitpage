import { bootApp, closeApp } from "./_app-boot.mjs";
import { menuItem } from "./_row-menu.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows, migrateScript } from "../bootstrap/document-ports.ts";
import { openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { autoSavePolicy, confirmSavedNow, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { applyMerge } from "../bootstrap/wiring/document-merge.ts";
import { applyTakenDraft } from "../bootstrap/wiring/drafts.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { flushDraftNow } from "../bootstrap/wiring/recovery-owners.ts";
import { parseProjectFileState } from "../adapters/formats/project-file.ts";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { closeWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { activeBackend, nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellEditing } from "../bootstrap/wiring/editor-owners.ts";
import { currentBrollRecords } from "../bootstrap/wiring/broll.ts";
import { beatPos, caretAt } from "../core/flow/flow.ts";
import { posToDom } from "../features/common/cell-dom.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const cellOf = (field, rowId = "r1") => {
  const cell = document.querySelector(`#rows .cell-editable[data-id="${rowId}"][data-field="${field}"]`);
  assert.ok(cell);
  return cell;
};

const KEYED = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> drone';

async function open(t, shared, visualText = "", otherVisual = "Wide") {
  writerControls().closeWriter();
  adoptReplacement(migrateRows({ schema: 2, title: "B-roll line", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "Pour the coffee", visualText }, { id: "r2", audioText: "Other", visualText: otherVisual }
  ], brollShots: visualText === KEYED ? [{ id: "bs1", name: "drone", status: "shot", notes: "Dawn", origin: "script" }] : [] }));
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
  const need = selector => { const el = document.querySelector(selector); assert.ok(el, selector); return el; };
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

function deleteName(cell) {
  cell.focus();
  const from = posToDom(cell, 1), to = posToDom(cell, cell.textContent.length - "B-roll:".length + 1);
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

const UNMARKED = "B-roll: drone";
const saved = (visualText = UNMARKED, narration = "Other") => ({ schema: 2, docId: "d" + "4".repeat(32), title: "Saved early", paragraphsDecided: true, rows: [
  { id: "r1", audioText: "Pour the coffee", visualText }, { id: "r2", audioText: narration, visualText: "Wide" }
], productionTags: [], comments: [], people: [], brollShots: [{ id: "bs1", name: "drone", status: "unshot", notes: "", origin: "script" }] });
const listed = () => currentBrollRecords().brollEntries().map(({ id, rowId, name, status, notes }) => [id, rowId, name, status, notes]);

async function openSaved(raw = saved()) {
  writerControls().closeWriter();
  const file = new window.File([JSON.stringify(raw)], "early.splitpage");
  file.text ??= async () => JSON.stringify(raw);
  await openDocument({ kind: "file", file, handle: null, options: { silent: true } });
  assert.equal(currentDocument().title, "Saved early");
}

testOnBothEditors("a line saved before it got its marker keeps its shot's note and Filmed mark when it is reworded", async t => {
  await openSaved();
  await tickAndNote(t, "Dawn");
  const cell = cellOf("visualText");
  if (projectedSession()) type(cell, cell.textContent.length, " shot");
  else {
    cell.focus();
    cell.append(" shot");
    cell.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
  }
  await click(cellOf("audioText"));
  assert.deepEqual(listed(), [["bs1", "r1", "drone shot", "shot", "Dawn"]]);
  assert.equal(currentDocument().brollShots.length, 1);
});

testOnBothEditors("opening such a file leaves nothing to save and nothing to undo", async () => {
  await openSaved();
  await settled();
  const opened = JSON.stringify(currentDocument());
  assert.match(opened, /data-broll-id=\\"bs1\\"/);
  assert.equal(unsavedChanges(), false);
  assert.equal(autoSavePolicy().pending(), false);
  await undo();
  assert.equal(JSON.stringify(currentDocument()), opened);
  assert.equal(unsavedChanges(), false);
});

const markers = doc => doc.rows.map(row => [...row.visualText.matchAll(/data-broll-id="([^"]+)"/g)].map(match => match[1]));

testOnBothEditors("opening keeps comment anchors and formatting on B-roll labels", async () => {
  const raw = saved('<span class="cmt-anchor" data-cmt="c1">B-roll:</span> drone');
  raw.rows[1].visualText = "<strong>B-roll:</strong> crane";
  raw.brollShots.push({ id: "bs2", name: "crane", origin: "script" });
  raw.comments.push({ id: "c1", anchorId: "c1", rowId: "r1", field: "visualText", body: "Check label" });
  await openSaved(raw);
  assert.deepEqual(markers(currentDocument()), [[], []]);
  assert.equal(cellOf("visualText").querySelector('[data-cmt="c1"]').textContent, "B-roll:");
  assert.equal(cellOf("visualText", "r2").querySelector("strong").textContent, "B-roll:");
});

test("a script's plain B-roll lines take the marker of the saved script shot their words find, and no other", () => {
  const raw = { ...saved(), rows: [
    { id: "r0", audioText: "", visualText: KEYED }, { id: "r1", audioText: "", visualText: "B-roll: drone" },
    { id: "r2", audioText: "", visualText: "Wide<br>B-roll: <b>the</b> pour" }, { id: "r3", audioText: "", visualText: "B-roll: The Pour<br>B-roll: crowd<br>B-roll: new" }
  ], brollShots: [...saved().brollShots, { id: "bs2", name: "The Pour", origin: "script", notes: "Slow" }, { id: "bs3", name: "crowd", origin: "list" }] };
  const out = migrateScript(structuredClone(raw)), entered = migrateRows(structuredClone(raw));
  assert.deepEqual(markers(out), [["bs1"], [], ["bs2"], []]);
  assert.deepEqual(markers(entered), [["bs1"], [], [], []]);
  assert.deepEqual(out.rows.map(row => plain(row.visualText)), entered.rows.map(row => plain(row.visualText)));
  assert.deepEqual(out.brollShots, entered.brollShots, "the shots are the ones it had");
  assert.deepEqual(migrateScript(structuredClone(raw)), out, "the same file always gives the same script");
  assert.deepEqual(migrateRows(structuredClone(out)), out, "entering it again changes nothing");
});
testOnBothEditors("a draft and its file can differ by just a marker", async () => {
  const draft = saved(KEYED);
  draft.brollShots[0].origin = "list";
  const disk = { ...draft, rows: saved().rows };
  const fake = window.__desktopTest.makeFakeBackend();
  window.__desktopTest.setBackend(fake);
  try {
    const picked = await fake.saveFileDialog({ suggestedName: "early.splitpage" });
    await fake.writeFile(picked.id, new TextEncoder().encode(JSON.stringify(disk)));
    const outcome = await applyTakenDraft({
      header: { origin: { kind: "file", fileName: picked.name }, docIdWrittenOut: true },
      file: { id: picked.id, name: picked.name }, stateJson: JSON.stringify(draft)
    });
    assert.equal(outcome, "nothing-unsaved");
    assert.equal(unsavedChanges(), false);
    assert.deepEqual(markers(currentDocument()), [[], []]);
  } finally {
    confirmSavedNow();
    setHome("none");
    window.__desktopTest.restoreBackend();
  }
});

testOnBothEditors("recovering an unmarked draft attaches the saved shot as it enters the editor", async () => {
  await openSaved();
  const fake = window.__desktopTest.makeFakeBackend();
  window.__desktopTest.setBackend(fake);
  try {
    const outcome = await applyTakenDraft({ header: {}, stateJson: JSON.stringify(saved()) });
    assert.equal(outcome, "applied");
    assert.deepEqual(markers(currentDocument()), [["bs1"], []]);
    assert.equal((await flushDraftNow()).ok, true);
  } finally {
    window.__desktopTest.restoreBackend();
  }
});

testOnBothEditors("merging repeated B-roll words with a reword and a beat deletion keeps separate shots", async () => {
  await openSaved();
  const base = saved(), mine = saved("B-roll: crane"), theirs = saved();
  for (const doc of [base, mine, theirs]) doc.rows[1].visualText = UNMARKED;
  mine.brollShots[0].name = "crane";
  theirs.rows.shift();
  const parsed = await parseProjectFileState({ name: "early.splitpage", text: async () => JSON.stringify(theirs) });
  assert.deepEqual(markers(parsed.state), [[]]);
  const { state, result } = await applyMerge({ base, mine, theirs: parsed.state, report: false });
  assert.deepEqual(state.rows.map(row => row.visualText), ["B-roll: crane", UNMARKED]);
  assert.deepEqual(state.brollShots.filter(shot => shot.origin === "script").map(shot => shot.name).sort(), ["crane", "drone"]);
  assert.equal(new Set(state.brollShots.map(shot => shot.id)).size, state.brollShots.length);
  assert.deepEqual(result.merged, migrateRows(structuredClone(result.merged)));
  assert.deepEqual(script().map(row => row[0]), ["B-roll: crane", UNMARKED]);
});

testOnBothEditors("a lost B-roll marker cannot bring back a deleted beat", async () => {
  await openSaved();
  const base = saved(KEYED), mine = saved(), theirs = saved();
  mine.rows.shift();
  theirs.brollShots = [];
  const { state } = await applyMerge({ base, mine, theirs, report: false });
  assert.deepEqual(state.rows.map(row => row.id), ["r2"]);
  assert.deepEqual(script(), [["Wide", "Other"]]);
});

testOnBothEditors("a two-way merge keeps an existing marker without a Visual conflict", async () => {
  await openSaved();
  const mine = saved(), theirs = saved(KEYED);
  mine.brollShots = [];
  const { state, result } = await applyMerge({ mine, theirs, report: false });
  assert.deepEqual(markers(state), [["bs1"], []]);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.merged, migrateRows(structuredClone(result.merged)));
  assert.deepEqual(markers(currentDocument()), [["bs1"], []]);
});

testOnBothEditors("a two-way merge still treats two different B-roll markers as competing edits", async () => {
  await openSaved();
  const mine = saved(KEYED), theirs = saved(KEYED.replace("bs1", "bs2"));
  theirs.brollShots[0].id = "bs2";
  const { result } = await applyMerge({ mine, theirs, report: false });
  assert.deepEqual(result.conflicts.map(conflict => conflict.field), ["visualText"]);
});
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
    assert.deepEqual([script()[0][0].trim(), shots()], [shared ? "B-roll: drone" : "B-roll:", []]);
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
