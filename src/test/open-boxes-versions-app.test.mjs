import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, NOTES, NAMES, open, need, put, type, headerSays, saveWith, ctrlS, saved, hook, elsewhere, settle, click, script, find, until, press, ADDS, names, box, holds, SHARED, SOLO, chosenVersion, FIELDS, nextTurn, eraseTo } from "./_open-boxes.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { openUnsavedCopy } from "../bootstrap/wiring/drafts.ts";
import { historyPanelControls } from "../bootstrap/wiring/history-panel.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { restoreMergeSnapshot } from "../bootstrap/wiring/session-merge.ts";
import { keepSnapshot } from "../bootstrap/wiring/transition-owners.ts";
import { notifiedUndo, undoControl } from "../bootstrap/wiring/ports/editing.ts";
import { panelControl } from "../bootstrap/wiring/ports/panels.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { autoSavePolicy, openBoxes, saveDoc, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedRecoverySession } from "../bootstrap/wiring/session-owner.ts";

let restores = 0xb0;

const holding = doc => JSON.stringify(doc).includes("Zed");

const written = ({ rows, sections, people, productionTags, brollShots, packaging }) =>
  JSON.stringify({ rows: rows.map(row => [row.id, row.audioText, row.visualText, row.lengthSeconds]), sections, people: names(people),
    tags: names(productionTags), notes: productionTags.map(tag => tag.notes), shots: brollShots.map(shot => [shot.name, shot.notes, shot.location ?? ""]),
    props: brollShots.map(shot => names(shot.props ?? [])), packaging });

async function versions(label) {
  const docId = currentDocument().docId;
  const { entries } = await historyOwner().listDocHistory(docId);
  return Promise.all(entries.filter(entry => entry.label.startsWith(label))
    .map(async entry => ({ id: entry.id, doc: JSON.parse((await historyOwner().getHistorySnapshot({ docId, id: entry.id })).stateJson) })));
}

for (const engine of SOLO) for (const c of [...NOTES, ...NAMES, ...ADDS]) for (const focus of ["in the box", "elsewhere", "in Version history"]) {
  test(`restoring a version first writes the words still in ${c.name} with the cursor ${focus}, in ${engine.name}`, async t => {
    await open(t, engine, { ...script("Open boxes"), docId: "d" + (++restores).toString(16).padStart(32, "0") });
    const chosen = await chosenVersion();
    const before = written(currentDocument());
    await c.show();
    put(need(c.box));
    type("Zed");
    if (focus === "elsewhere") elsewhere.focus();
    if (focus === "in Version history") historyPanelControls().openHistoryPanel();
    await settle();
    const full = t.mock.method(historyOwner(), "captureSnapshot", () => ({ id: "s1", docId: "", done: Promise.resolve({ stored: false }) }));
    assert.equal(await restoreMergeSnapshot(chosen, { local: true }), "no-backup");
    full.mock.restore();
    assert.ok(holding(c.read(currentDocument())), "the words are written before the copy is taken");
    // why: on Format 4 undoing a new Production item keeps its record in the list, also after a plain Enter
    if (!(c.record && projectedSession())) {
      notifiedUndo.undo();
      await settle();
      assert.equal(written(currentDocument()), before, "the words are one undo step of their own");
      if (projectedSession()) sharedUndoRoute().replay("redo"); else undoControl.redo();
      await settle();
      assert.ok(holding(c.read(currentDocument())));
    }

    assert.equal(await restoreMergeSnapshot(chosen, { local: true }), "restored");
    await settle();
    assert.equal(written(currentDocument()), before, "the chosen version is back exactly");
    const [backup] = await versions("Before restoring");
    assert.ok(holding(c.read(backup.doc)), "the copy taken first has the words");
    assert.equal(await restoreMergeSnapshot(backup.id, { local: true }), "restored");
    await settle();
    assert.ok(holding(c.read(currentDocument())), "undoing the restore brings the words back");
  });
}

function typeNoLength() {
  click('#rows .row-read[data-id="r1"]');
  need("#rows .row-read-input").select();
  type("Zed");
}

for (const engine of SOLO) {
  test(`words that cannot be written stop a restore and stay in their box, in ${engine.name}`, async t => {
    await open(t, engine, { ...script("Open boxes"), docId: "d" + (++restores).toString(16).padStart(32, "0") });
    const chosen = await chosenVersion();
    typeNoLength();
    const before = currentDocument();
    assert.equal(await restoreMergeSnapshot(chosen, { local: true, force: true }), "open-box");
    assert.equal(currentDocument(), before);
    assert.equal(need("#rows .row-read-input").value, "Zed");
    assert.deepEqual(await versions("Before restoring"), []);
    press("Escape");
    assert.equal(await restoreMergeSnapshot(chosen, { local: true }), "restored");
  });

  test(`a kept copy is not opened over words that cannot be written, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    typeNoLength();
    opened.show.mock.resetCalls();
    assert.equal(openUnsavedCopy(migrateRows(script("Kept")), "Before opening", "Opened."), false);
    assert.equal(currentDocument().title, "Open boxes");
    assert.equal(need("#rows .row-read-input").value, "Zed");
    press("Escape");
    assert.equal(openUnsavedCopy(migrateRows(script("Kept")), "Before opening", "Opened."), true);
    assert.equal(currentDocument().title, "Kept");
  });

  test(`the copy kept before a reload has the words still in a box, in ${engine.name}`, async t => {
    await open(t, engine, { ...script("Open boxes"), docId: "d" + (++restores).toString(16).padStart(32, "0") });
    const c = box("the Packing new item");
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.equal((await keepSnapshot("Before reloading").done).stored, true);
    assert.ok(holding(c.read((await versions("Before reloading"))[0].doc)));
  });
}

for (const engine of ENGINES) for (const name of ["the B-roll sheet Notes", "the B-roll side panel Notes", "the packaging title", "the thumbnail name", "the thumbnail note"]) {
  test(`going to another view stores the words in ${name} and leaves nothing unsaved, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = box(name);
    await c.show();
    put(need(c.box));
    type("Zed");
    need(c.box).blur();
    showFlowStep("split");
    await settle();
    assert.ok(holds(c, c.read(currentDocument())));
    assert.equal(openBoxes.open(), false);
  });
}

for (const engine of ENGINES) {
  test(`giving up a half-typed name takes the unsaved mark away, in ${engine.name}`, async t => {
    await open(t, engine);
    box("the scene name").show();
    type("Zed");
    assert.equal(headerSays(), "Unsaved changes");
    press("Escape");
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
  });
}

test("a box that goes because a co-writer removed its title takes the unsaved mark with it", async t => {
  await open(t, SHARED);
  const c = box("the packaging title");
  await c.show();
  put(need(c.box));
  type("Zed");
  assert.equal(headerSays(), "Unsaved changes");
  assert.equal(hook.nativePeer.packaging({ kind: "removeTitle", id: "T1" }).kind, "written");
  await settle();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(find(c.box), null);
  assert.equal(unsavedChanges(), false);
  assert.notEqual(headerSays(), "Unsaved changes");
});

test("a save that is not automatic writes open boxes and an automatic one does not", async t => {
  const opened = await open(t, ENGINES[0]);
  const c = box("the scene name");
  c.show();
  put(need(c.box));
  type("Zed");
  autoSavePolicy().schedule();
  autoSavePolicy().dueNow();
  await settle();
  assert.equal(c.read(currentDocument()), "Open");
  await saveDoc();
  assert.equal(c.read(currentDocument()), "OpenZed");
  assert.equal(c.read(saved(opened.file)), "OpenZed");
});

for (const c of [...NOTES, ...NAMES.filter(name => name.name !== "the scene name"), ...ADDS]) {
  test(`words from ${c.name} that a shared script refused never reach the next script`, async t => {
    await open(t, SHARED);
    await c.show();
    put(need(c.box));
    type("Zed");
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    ctrlS();
    await settle();
    assert.equal(JSON.stringify(currentDocument()).includes("Zed"), false, "refused");
    assert.equal(unsavedChanges(), true);
    assert.equal(find(c.box)?.value.includes("Zed"), true, "the words stay in the box");
    panelControl.closeAll();
    hook.leave();
    adoptReplacement(migrateRows(script("The next one")));
    for (const next of ["a solo script", "a shared script"]) {
      if (next === "a shared script") assert.deepEqual(await hook.enter(), { ok: true });
      assert.equal(openBoxes.open(), false, next);
      openBoxes.commit();
      await settle();
      assert.equal(JSON.stringify(currentDocument()).includes("Zed"), false, next);
    }
  });
}

for (const engine of ENGINES) {
  test(`one Save writes every open box of the B-roll list, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const [note, prop, shot] = ["the B-roll list Note", "the B-roll list new prop", "the B-roll list new shot"].map(box);
    note.show();
    const typed = [[prop, "Lamp"], [shot, "Bridge"], [note, "!"]];
    for (const [c, text] of typed) { put(need(c.box)); type(text); }
    await saveWith(opened, engine, ctrlS);
    assert.deepEqual([note, prop, shot].map(c => c.read(currentDocument())), ["Blue!", ["Lamp"], ["City", "Dock", "Bridge"]]);
    assert.equal(unsavedChanges(), false);
    assert.equal(document.activeElement, need(note.box));
  });

  test(`a B-roll note that stops matching the search at a pause keeps its row while it is typed, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const c = box("the B-roll sheet Notes");
    c.show();
    const search = need("#workspace .sheet-search input");
    search.value = "Blue";
    search.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
    Object.assign(opened.timing, { idle: 20, max: 5000 });
    put(need(c.box), 1);
    type("x");
    await until(() => c.read(currentDocument()) === "Bxlue", "written at the pause");
    await settle();
    openWorkspace("production", "broll");
    assert.equal(document.activeElement, need(c.box));
    type("y");
    assert.equal(need(c.box).value, "Bxylue");
  });
}

for (const [name, row] of [["the Production item Notes"], ["the Production new person"],
  ...["the B-roll list Note", "the B-roll list location", "the B-roll list new prop"].map(name => [name, '#broll-panel .broll-row-main[data-id="b1"]'])]) {
  test(`words from ${name} that a shared script refused are stored by a later Save${row ? ", also with the shot closed" : ""}`, async t => {
    await open(t, SHARED);
    const c = [...FIELDS, ...NAMES, ...ADDS].find(field => field.name === name);
    await c.show();
    put(need(c.box));
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type("Zed");
    ctrlS();
    await settle();
    if (row) { click(row); await settle(); assert.equal(find(c.box), null); }
    assert.equal(holds(c, c.read(currentDocument())), false);
    assert.equal(unsavedChanges(), true);
    release();
    ctrlS();
    await settle();
    assert.ok(holds(c, c.read(currentDocument())));
    assert.equal(unsavedChanges(), false);
  });
}

for (const engine of SOLO) for (const c of FIELDS.filter(field => field.live)) {
  test(`Undo takes typed words out of ${c.name}, and leaving the box does not put them back, in ${engine.name}`, async t => {
    await open(t, engine);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("!");
    assert.equal(c.read(currentDocument()), start + "!");
    notifiedUndo.undo();
    await until(() => need(c.box).value === start, "the box shows the undone words");
    elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), start);
  });
}

for (const c of FIELDS) {
  const peer = async text => { assert.equal(c.peer(text).kind, "written"); await settle(); };
  const local = () => hook.nativePeer.latestLocalUndo();

  test(`${c.name} nobody has typed in shows a co-writer's words at once and never writes over them`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box), 2);
    const step = JSON.stringify(local());
    await peer("New " + start);
    assert.equal(need(c.box).value, "New " + start);
    assert.equal(document.activeElement, need(c.box));
    assert.deepEqual([need(c.box).selectionStart, need(c.box).selectionEnd], [6, 6], "between the same two letters");
    need(c.box).blur();
    await settle();
    assert.equal(c.read(currentDocument()), "New " + start);
    assert.equal(c.read(hook.read().peer), "New " + start);
    assert.equal(JSON.stringify(local()), step, "leaving the box wrote nothing");
  });

  test(`${c.name} counts as untouched again once the typed words are stored`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("!");
    if (!c.live) ctrlS();
    await settle();
    assert.equal(c.read(hook.read().peer), start + "!");
    await peer("Later " + start + "!");
    assert.equal(need(c.box).value, "Later " + start + "!");
    assert.equal(document.activeElement, need(c.box));
    need(c.box).blur();
    await settle();
    assert.equal(c.read(currentDocument()), "Later " + start + "!");
    assert.equal(c.read(hook.read().peer), "Later " + start + "!");
  });

  if (!c.live) for (const [how, settles] of [
    ["Escape", async () => { press("Escape"); await nextTurn(); }],
    ["a Save that the co-writer wrote over", async start => { ctrlS(); await settle(); await peer(start + " now"); }],
    ["a Save and an Undo", async () => { ctrlS(); await settle(); notifiedUndo.undo(); await nextTurn(); }]
  ]) if (how !== "Escape" || c.escape || !NOTES.some(({ name }) => name === c.name)) test(`a co-writer's words in ${c.name} can be deleted after ${how}`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("x");
    await peer(start + " now");
    assert.equal(need(c.box).value, start + "x");
    await settles(start);
    put(need(c.box));
    assert.equal(need(c.box).value, start + " now");
    eraseTo(start);
    assert.equal(need(c.box).value, start);
    elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), start);
  });

  if (!c.live) test(`${c.name} keeps the writer's own words when a co-writer changes it before they are stored`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("!");
    await peer("Theirs");
    assert.equal(need(c.box).value, start + "!");
    assert.equal(document.activeElement, need(c.box));
    assert.equal(need(c.box).selectionStart, start.length + 1);
    need(c.box).blur();
    await settle();
    assert.equal(c.read(currentDocument()), c.keepsBoth ? start + "!\n\nTheirs" : start + "!");
  });
}
