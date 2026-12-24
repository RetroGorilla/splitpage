import { after, test } from "node:test";
import assert from "node:assert/strict";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { applyMerge } from "../bootstrap/wiring/document-merge.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { applyTakenDraft } from "../bootstrap/wiring/drafts.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { applyStashedWork } from "../bootstrap/wiring/recovery-owners.ts";
import { setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { restoreMergeSnapshot, sessionMergePorts } from "../bootstrap/wiring/session-merge.ts";
import { currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const label = "B-roll:";
const plain = `${label} drone`;
const cell = (field = "visualText", row = "r1") => document.querySelector(`#rows [data-id="${row}"][data-field="${field}"]`);
const details = { status: "shot", notes: "Dawn", location: "Harbour", props: [{ id: "", name: "Lamp" }] };
const shot = (id, metadata = details) => ({ id, name: "drone", origin: "script", ...metadata });
const visual = (index = 0) => currentDocument().rows[index].visualText;

function fixture(first = plain, second = "Wide", brollShots = [shot("bs1")]) {
  return migrateRows({ schema: 2, title: "Saved B-roll", paragraphsDecided: true, brollShots, rows: [
    { id: "r1", audioText: "First", visualText: first }, { id: "r2", audioText: "Second", visualText: second }
  ] });
}

function onEditors(name, run) {
  testOnBothEditors(name, t => run(t, async doc => { openSoloDocument(doc); await settled(); }));
  test(`${name} (shared)`, async t => {
    t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
    await run(t, async doc => {
      if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true });
      openSoloDocument(doc);
      assert.deepEqual(await hook.enter(), { ok: true });
      await settled();
    });
  });
}

async function type(row, from, to, data) {
  const el = cell("visualText", row);
  el.focus();
  setCellSelection(el, from, to);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const init = { inputType: data ? "insertText" : "deleteContentBackward", data, bubbles: true, cancelable: true };
  const before = new window.InputEvent("beforeinput", init);
  Object.defineProperty(before, "getTargetRanges", { value: () => [range.cloneRange()] });
  if (el.dispatchEvent(before)) {
    assert.equal(projectedSession() || sharedSession(), false);
    range.deleteContents();
    const words = document.createTextNode(data);
    range.insertNode(words);
    document.getSelection().collapse(words, words.length);
    el.dispatchEvent(new window.InputEvent("input", init));
  }
  settleBeforeCapture();
  await settled();
}

async function step(redo = false) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", {
    key: redo ? "Z" : "z", ctrlKey: true, shiftKey: redo, bubbles: true, cancelable: true
  }));
  await settled();
}

function marked(id, after, row = 0) {
  const el = cell("visualText", row ? "r2" : "r1");
  assert.equal(el.textContent.replaceAll("\u200b", ""), after);
  assert.match(visual(row), new RegExp(`data-broll-id="${id}"`));
  assert.equal(currentDocument().brollShots.find(shot => shot.id === id)?.notes, "Dawn");
}

onEditors("Editing a saved unmarked shot keeps its details and undoes the marker with the words", async (t, open) => {
  for (const [from, to, put, name] of [[13, 13, " over the harbour", "drone over the harbour"], [10, 10, "x", "drxone"],
    [8, 8, "wide ", "wide drone"], [8, 13, "pier", "pier"]]) {
    await open(fixture());
    assert.equal(visual(), plain);
    await type("r1", from, to, put);
    marked("bs1", `${label} ${name}`);
    assert.deepEqual(cellSelection(cell()), { from: from + put.length - label.length + 1, to: from + put.length - label.length + 1 });
    const written = visual();
    cell("audioText").focus();
    await settled();
    assert.equal(visual(), written);
    assert.deepEqual(currentDocument().brollShots.map(({ id, status, notes, location, props }) => ({ id, status, notes, location, props })),
      [{ id: "bs1", ...details }]);
    await step();
    assert.equal(visual(), plain);
    await step(true);
    assert.equal(visual(), written);
  }
});

onEditors("Deleting part of a saved unmarked shot's name, or joining the next line to it, keeps its details", async (t, open) => {
  for (const [saved, from, to, after] of [[plain, 10, 13, "B-roll: dr"], [plain, 8, 13, "B-roll: "], [`${plain}<br>over the sea`, 13, 14, "B-roll: droneover the sea"],
    ["B-roll: <strong>drone</strong>", 12, 13, "B-roll: dron"]]) {
    await open(fixture(saved));
    const before = visual();
    await type("r1", from, to, "");
    marked("bs1", after);
    cell("audioText").focus();
    await settled();
    assert.equal(currentDocument().brollShots.length, 1);
    assert.match(visual(), /data-broll-id="bs1"/);
    await step();
    assert.equal(visual(), before);
  }
});

onEditors("Marking an edited shot keeps bold and a comment on its label", async (t, open) => {
  const markedLabel = '<span class="cmt-anchor" data-cmt="c1"><strong>B-roll:</strong></span> drone';
  const doc = fixture(markedLabel);
  doc.comments.push({ id: "c1", anchorId: "c1", kind: "anchor", rowId: "r1", field: "visualText", body: "Keep this", replies: [] });
  await open(doc);
  const before = visual();
  await type("r1", 8, 13, "pier");
  marked("bs1", "B-roll: pier");
  assert.equal(cell().querySelector('[data-cmt="c1"] strong .broll-key')?.textContent, label);
  await step();
  assert.equal(visual(), before);
});

onEditors("A shot keeps its position among identically named saved shots", async (t, open) => {
  for (const sameBeat of [true, false]) {
    const doc = fixture(sameBeat ? `${plain}<br>${plain}` : plain, sameBeat ? "Wide" : plain, [shot("bs1"), shot("bs2")]);
    await open(doc);
    const start = 8 + (sameBeat ? plain.length + 1 : 0);
    await type(sameBeat ? "r1" : "r2", start, start + 5, "pier");
    marked("bs2", sameBeat ? `${plain}B-roll: pier` : "B-roll: pier", sameBeat ? 0 : 1);
    cell("audioText").focus();
    await settled();
    assert.deepEqual(currentDocument().brollShots.map(shot => shot.id).sort(), ["bs1", "bs2"]);
  }
});

test("Concurrent words in a saved unmarked line converge with one marker", async t => {
  openSoloDocument(fixture());
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.type("r1", 8, "wide ", "visualText").kind, "written");
  await type("r1", 13, 13, " at dawn");
  hook.nativePeer.deliver();
  await settled();
  marked("bs1", "B-roll: wide drone at dawn");
  assert.equal(cell().querySelectorAll(".broll-key").length, 1);
  const { app, peer } = hook.read();
  assert.deepEqual(app, peer);
});

for (const action of ["narration", "delete"]) test(`Shared rewording races with a peer changing ${action}`, async t => {
  openSoloDocument(fixture());
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  hook.nativePeer.hold();
  const peerEdit = action === "delete" ? hook.nativePeer.removeBeat("r1") : hook.nativePeer.type("r1", 0, "The ");
  assert.equal(peerEdit.kind, "written");
  await type("r1", 13, 13, " at dawn");
  hook.nativePeer.deliver();
  await settled();
  if (action === "delete") assert.deepEqual(currentDocument().rows.map(row => [row.id, row.visualText]), [["r1", " at dawn"], ["r2", "Wide"]]);
  else {
    marked("bs1", "B-roll: drone at dawn");
    assert.equal(currentDocument().rows[0].audioText, "The First");
  }
  const { app, peer } = hook.read();
  assert.deepEqual(app, peer);
});

testOnBothEditors("Opening from disk and restoring a version keep the exact unmarked B-roll words", async t => {
  setAutoSaveEnabled(false);
  t.after(() => setAutoSaveEnabled(true));
  const base = fixture();
  const disk = createHeldFileHandle({ name: "saved-broll.splitpage", text: buildSplitpageFile(exportDocumentOf(base)) });
  await openDocument({ kind: "file", file: await disk.handle.getFile(), handle: disk.handle, options: { silent: true } });
  assert.equal(visual(), plain);
  assert.equal(unsavedChanges(), false);
  const point = keepSnapshot("Before the B-roll edit");
  await point.done;
  await type("r1", 13, 13, " at dawn");
  assert.equal(await restoreMergeSnapshot(point.id, { local: true }), "restored");
  assert.equal(visual(), plain);
  assert.deepEqual(disk.commits, []);
  await type("r1", 8, 13, "pier");
  marked("bs1", "B-roll: pier");
});

onEditors("Typing a new shot line does not take a stored shot whose name the words pass through", async (t, open) => {
  const whole = `${plain} over the harbour`;
  for (const [saved, pieces] of [["", [...whole]], ["", [plain, " over", " the harbour"]], ["", [`${label} `, "drone", " over the harbour"]],
    [`${label} `, ["drone", " over the harbour"]]]) {
    await open(fixture(saved, "Wide"));
    let at = cell().textContent.length;
    for (const piece of pieces) {
      await type("r1", at, at, piece);
      at += piece.length;
    }
    cell("audioText").focus();
    await settled();
    assert.equal(cell().textContent.replaceAll("\u200b", ""), whole);
    assert.doesNotMatch(visual(), /data-broll-id="bs1"/);
    assert.deepEqual(currentDocument().brollShots.map(({ name, notes }) => [name, notes]), [["drone", "Dawn"], ["drone over the harbour", ""]]);
  }
});

onEditors("Typing on another Visual line does not mark a saved unmarked shot", async (t, open) => {
  await open(fixture(`Wide<br>${plain}`));
  await type("r1", 4, 4, "r");
  assert.equal(visual(), `Wider<br>${plain}`);
  if (sharedSession()) return;
  cell("audioText").focus();
  await settled();
  marked("bs1", `Wider${plain}`);
});

async function replaceFound(words, put, all) {
  assert.equal(appActions.invoke("find", "shortcut").kind, "ran");
  const input = document.getElementById("find-input");
  input.value = words;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  await settled();
  document.getElementById("replace-input").value = put;
  document.getElementById(all ? "find-replace-all" : "find-replace").click();
  await settled();
  document.getElementById("find-close").click();
}

for (const all of [false, true]) onEditors(`Find ${all ? "Replace all" : "Replace"} on a saved unmarked shot keeps its details`, async (t, open) => {
  await open(fixture());
  await replaceFound("drone", "pier", all);
  marked("bs1", "B-roll: pier");
  cell().focus();
  cell("audioText").focus();
  await settled();
  marked("bs1", "B-roll: pier");
  assert.equal(currentDocument().brollShots.length, 1);
  await step();
  assert.equal(visual(), plain);
  await step(true);
  marked("bs1", "B-roll: pier");
});

onEditors("Replace all with two matches on one line and a second shot below keeps both shots", async (t, open) => {
  await open(fixture("B-roll: big drone, drone<br>B-roll: drone", "Wide", [{ ...shot("bs1"), name: "big drone, drone" }, shot("bs2")]));
  await replaceFound("drone", "pier", true);
  assert.deepEqual([...cell().querySelectorAll(".broll-key")].map(key => key.dataset.brollId), ["bs1", "bs2"]);
  assert.equal(cell().textContent.replaceAll("\u200b", ""), "B-roll: big pier, pierB-roll: pier");
});

for (const source of ["disk merge", "startup stash", "kept draft"]) {
  testOnBothEditors(`Rewording after a ${source} that changed narration keeps the shot`, async t => {
    setAutoSaveEnabled(false);
    t.after(() => setAutoSaveEnabled(true));
    openSoloDocument(fixture());
    const base = sessionMergePorts().current(), changed = structuredClone(base);
    changed.rows[0].audioText = "Edited narration";
    if (source === "disk merge") {
      const merged = await applyMerge({ mine: base, base, theirs: changed, newBase: changed, noAutoSave: true });
      assert.ok(merged.result);
    } else if (source === "startup stash") {
      const key = "splitpage-conflict-stash";
      sessionStorage.setItem(key, JSON.stringify({ at: "2026-10-07T09:00:00.000Z", by: "Sam", base, mine: changed }));
      const recovered = await applyStashedWork(structuredClone(base), null, null);
      openSoloDocument(recovered.state);
      assert.equal(sessionStorage.getItem(key), null);
    } else {
      const result = await applyTakenDraft({ header: { origin: { kind: "untitled" }, docIdWrittenOut: false }, stateJson: JSON.stringify(changed) });
      assert.equal(result, "applied");
    }
    assert.equal(currentDocument().rows[0].audioText, changed.rows[0].audioText);
    assert.equal(visual(), plain);
    await type("r1", 8, 13, "pier");
    marked("bs1", "B-roll: pier");
  });
}
