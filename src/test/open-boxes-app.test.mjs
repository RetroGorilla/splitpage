import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, NOTES, NAMES, open, need, put, type, headerSays, saveWith, ctrlS, saved, hook, pressEnter, elsewhere, settle, packaging, click, script, find, until, press, ADDS, names, redrawn, box, holds, SHARED, SOLO } from "./_open-boxes.mjs";
import { menuItem } from "./_row-menu.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { notifiedUndo } from "../bootstrap/wiring/ports/editing.ts";
import { transitions } from "../bootstrap/wiring/ports/transitions.ts";
import { saveBusy, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, onDocumentReplaced, onSessionChange, sharedSession } from "../bootstrap/wiring/session-owner.ts";

for (const engine of ENGINES) for (const c of [...NOTES, ...NAMES]) {
  test(`Ctrl+S writes the words still in ${c.name} and leaves the cursor in them, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    await c.show();
    const start = need(c.box).value;
    assert.equal(start, c.start ?? "Blue");
    put(need(c.box), 1);
    type("xy");
    const typed = start[0] + "xy" + start.slice(1);
    assert.equal(c.read(currentDocument()), start, "held in the box until Save or a pause");
    assert.equal(unsavedChanges(), true);
    assert.equal(headerSays(), "Unsaved changes");

    await saveWith(opened, engine, ctrlS);
    assert.equal(c.read(currentDocument()), typed);
    if (opened.file) assert.equal(c.read(saved(opened.file)), typed, "the file has the words");
    if (engine.shared) assert.equal(c.read(hook.read().peer), typed, "the co-writer has the words");
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
    assert.equal(document.activeElement, need(c.box));
    assert.equal(need(c.box).value, typed);
    assert.deepEqual([need(c.box).selectionStart, need(c.box).selectionEnd], [3, 3]);

    type("z");
    if (c.enter) pressEnter(c.box); else elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), start[0] + "xyz" + start.slice(1), "typing went on where it was");
  });
}

for (const engine of ENGINES) for (const c of ADDS) {
  test(`Ctrl+S adds what stands in ${c.name} once and leaves the empty box open, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.deepEqual(c.read(currentDocument()), c.had);
    assert.equal(unsavedChanges(), true);
    assert.equal(headerSays(), "Unsaved changes");

    await saveWith(opened, engine, ctrlS);
    const added = c.read(currentDocument());
    assert.deepEqual([...added].sort(), [...c.had, "Zed"].sort());
    if (opened.file) assert.deepEqual(c.read(saved(opened.file)), added, "the file has it");
    assert.equal(unsavedChanges(), false);
    assert.equal(document.activeElement, need(c.box));
    assert.equal(need(c.box).value, "");
    ctrlS();
    await settle();
    assert.deepEqual(c.read(currentDocument()), added, "a second Save adds nothing");
  });
}

for (const engine of ENGINES) {
  test(`Ctrl+S names a new scene, and the box goes on as its name, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const scenes = doc => names(doc.sections);
    menuItem("r2", "add-section").click();
    type("Clse");
    put(need("#rows .section-rename input"), 2);
    assert.deepEqual(scenes(currentDocument()), ["Open"]);
    assert.equal(unsavedChanges(), true);
    await saveWith(opened, engine, ctrlS);
    assert.deepEqual(scenes(currentDocument()), ["Open", "Clse"]);
    const box = need("#rows .section-header .section-rename input");
    assert.equal(document.activeElement, box);
    assert.deepEqual([box.value, box.selectionStart], ["Clse", 2]);
    type("o");
    press("Enter");
    box.form.requestSubmit();
    await settle();
    assert.deepEqual(scenes(currentDocument()), ["Open", "Close"]);
  });

  test(`Ctrl+S sets the length in an open length box, and one that is no length stays unsaved, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const lengths = () => currentDocument().rows[0].lengthSeconds;
    click('#rows .row-read[data-id="r1"]');
    const box = need("#rows .row-read-input");
    box.select();
    type("1:30");
    assert.equal(lengths(), 5);
    assert.equal(unsavedChanges(), true);
    await saveWith(opened, engine, ctrlS);
    assert.equal(lengths(), 90);
    assert.equal(unsavedChanges(), false);
    assert.equal(document.activeElement, need("#rows .row-read-input"));
    assert.equal(need("#rows .row-read-input").value, "1:30");
    type("x");
    opened.show.mock.resetCalls();
    ctrlS();
    await settle();
    assert.equal(lengths(), 90);
    assert.equal(unsavedChanges(), true, "the words are still only in the box");
    assert.match(opened.show.mock.calls[0].arguments[0], /isn.t a length/);
    assert.equal(need("#rows .row-read-input").value, "1:30x");
    press("Escape");
    assert.equal(lengths(), 90);
    assert.equal(unsavedChanges(), false);
  });

  test(`a pause writes typed notes as one step and keeps the cursor, and never a half-typed name or a new entry, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    Object.assign(opened.timing, { idle: 30, max: 5000 });
    // why: a repaint still due from opening the script writes the list's half-typed location, as it always did
    await redrawn();
    for (const c of [...NAMES, ...ADDS]) {
      await c.show();
      const before = JSON.stringify(c.read(currentDocument()));
      put(need(c.box));
      type("Ze");
      const typed = need(c.box).value;
      await new Promise(resolve => setTimeout(resolve, 60));
      await settle();
      assert.equal(JSON.stringify(c.read(currentDocument())), before, c.name);
      assert.equal(need(c.box).value, typed, c.name);
      assert.equal(document.activeElement, need(c.box), c.name + " is still open");
      assert.equal(unsavedChanges(), true, c.name);
      need(c.box).value = need(c.box).defaultValue;
      need(c.box).dispatchEvent(new window.InputEvent("input", { bubbles: true }));
      press("Escape");
      document.activeElement?.blur();
      await settle();
    }
    for (const c of NOTES) {
      await c.show();
      const start = c.read(currentDocument()), commits = opened.file?.commits.length;
      put(need(c.box), 1);
      type("xy");
      const typed = start[0] + "xy" + start.slice(1);
      await until(() => c.read(currentDocument()) === typed, c.name + " was written after the pause");
      if (opened.file) await until(() => opened.file.commits.length > commits && !saveBusy(), c.name + " reached the file");
      await settle();
      assert.equal(unsavedChanges(), false, c.name);
      assert.equal(document.activeElement, need(c.box), c.name);
      assert.equal(need(c.box).value, typed, c.name);
      assert.deepEqual([need(c.box).selectionStart, need(c.box).selectionEnd], [3, 3], c.name);
      notifiedUndo.undo();
      await settle();
      assert.equal(c.read(currentDocument()), start, c.name + ": one Undo takes the typed words back");
      await until(() => need(c.box).value === start, c.name + " shows it");
      if (!c.escape) { need(c.box).blur(); continue; }
      put(need(c.box), 1);
      type("q");
      await until(() => c.read(currentDocument()) !== start, c.name + " was written again");
      type("r");
      press("Escape");
      await settle();
      assert.equal(c.read(currentDocument()), start, c.name + ": Escape takes back what the pause wrote too");
    }
  });

  test(`Save leaves nothing unsaved when the script tidies the spaces in a name, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const save = async () => {
      ctrlS();
      if (opened.file) await until(() => !saveBusy(), "saved");
      await settle();
    };
    for (const c of [...NOTES, ...NAMES]) {
      await c.show();
      await redrawn();
      put(need(c.box));
      type(" ");
      await save();
      assert.equal(unsavedChanges(), false, c.name + ": a space at the end is no change");
      if (NOTES.includes(c)) { document.activeElement.blur(); continue; }
      type("to  go ");
      await save();
      assert.match(c.read(currentDocument()), /^[A-Z][a-z ]+ to {1,2}go$/, c.name);
      assert.equal(unsavedChanges(), false, c.name);
      assert.equal(document.activeElement, need(c.box), c.name);
      press("Escape");
      document.activeElement?.blur();
      notifiedUndo.undo();
      await settle();
      assert.equal(c.read(currentDocument()), c.start, c.name + ": one Undo takes the name back");
    }
    await packaging();
    put(need(box("the packaging title").box), 4);
    type(" ");
    ctrlS();
    await settle();
    assert.equal(unsavedChanges(), false, "one space more in a title is no change");
  });

  test(`Save leaves an emptied name as leaving the box does, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    for (const c of NAMES) {
      await c.show();
      const box = need(c.box);
      box.select();
      box.setRangeText("");
      box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
      ctrlS();
      if (opened.file) await until(() => !saveBusy(), "saved");
      await settle();
      assert.equal(c.read(currentDocument()), c.empty, c.name);
      assert.equal(unsavedChanges(), false, c.name);
      if (find(c.box)) assert.equal(need(c.box).value, c.empty, c.name);
      press("Escape");
      document.activeElement?.blur();
      await settle();
    }
  });
}

const LEAVING = ["the B-roll sheet Notes", "the scene name", "the Crew new person", "the packaging new title", "the thumbnail note"].map(box);

for (const engine of ENGINES) for (const c of LEAVING) {
  test(`New script keeps the words still in ${c.name} in the script it leaves, in ${engine.name}`, async t => {
    await open(t, engine);
    await c.show();
    put(need(c.box));
    type("Zed");
    let last = null;
    t.after(onSessionChange(() => { if (currentDocument()?.title === "Open boxes") last = c.read(currentDocument()); }));
    let replaced = false;
    t.after(onDocumentReplaced(() => { replaced = true; }));
    for (let i = 0; i < 20 && !replaced; i++) { startNewScript(); await settle(); }
    assert.equal(replaced, true, "the new script opened");
    assert.ok(last && holds(c, last), "written before the script was replaced: " + JSON.stringify(last));
    assert.equal(JSON.stringify(currentDocument()).includes("Zed"), false, "nothing reached the new script");
    assert.equal(document.querySelector(c.box)?.value.includes("Zed") ?? false, false);
  });

  test(`closing the tab asks first and hands the words in ${c.name} to the draft, in ${engine.name}`, async t => {
    await open(t, engine);
    await c.show();
    const asked = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
    if (!engine.shared) assert.equal(asked(), false);
    put(need(c.box));
    type("Zed");
    if (!engine.shared) assert.equal(asked(), true);
    window.dispatchEvent(new window.Event("pagehide"));
    await null;
    assert.ok(holds(c, c.read(currentDocument())));
  });
}

for (const c of LEAVING) {
  test(`sharing a script keeps the words still in ${c.name}`, async t => {
    await open(t, ENGINES[0]);
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.deepEqual(await hook.enter(), { ok: true });
    assert.ok(holds(c, c.read(hook.read().peer)), "the co-writer got them");
  });

  test(`leaving a shared script keeps the words still in ${c.name}`, async t => {
    await open(t, SHARED);
    await c.show();
    put(need(c.box));
    type("Zed");
    hook.leave();
    await settle();
    assert.equal(sharedSession(), false);
    assert.ok(holds(c, c.read(currentDocument())));
  });
}

for (const engine of SOLO) {
  test(`a recovered draft leaves the words still in a box in the script it replaces, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = box("the scene name");
    c.show();
    put(need(c.box));
    type("Zed");
    let last = null;
    t.after(onSessionChange(() => { if (currentDocument()?.title === "Open boxes") last = c.read(currentDocument()); }));
    transitions.recover({ from: { document: migrateRows(script("Recovered")) }, reason: "test", destination: { kind: "none", detail: null }, baseline: null, detached: false, writtenOut: false });
    assert.equal(currentDocument().title, "Recovered");
    assert.equal(last, "OpenZed");
    assert.equal(c.read(currentDocument()), "Open");
  });
}
