import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { addBeatCommand, deleteBeatCommand, moveBeatCommand } from "../application/commands/rows.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { autoSavePolicy, confirmSavedNow, saveDoc, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, onSessionChange, runCommand, sessionStamps } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const source = (visualText = "") => ({
  schema: 2, title: "Save now",
  rows: ["r1", "r2", "r3"].map(id => ({ id, audioText: id, visualText, status: "todo" }))
});
const debounced = { now: false, waiting: true };

function savesIn(t, doc, format4) {
  openSolo(t, doc, { format4 });
  const file = createHeldFileHandle({ name: "Save now.splitpage", text: "" });
  setHome("file", { handle: file.handle, format: "splitpage", name: "Save now.splitpage" });
  confirmSavedNow();
  setAutoSaveEnabled(true);
  const asked = [];
  t.after(onSessionChange(({ changes }) => { asked.push(changes.saveNow); }));
  return act => {
    autoSavePolicy().clear();
    asked.length = 0;
    act();
    assert.ok(asked.length, "the edit was published");
    return { now: asked.includes(true), waiting: autoSavePolicy().pending() };
  };
}

for (const format4 of [true, false]) {
  test(`${format4 ? "solo Format 4" : "legacy solo"}: a status or a move saves at once; adding, deleting, typing and Undo wait for the pause`, t => {
    const saves = savesIn(t, source(), format4), atOnce = { now: true, waiting: false };
    assert.deepEqual(saves(() => document.querySelector('#rows .row[data-id="r2"] [data-action="cycle-status"]').click()), atOnce);
    assert.equal(currentDocument().rows[1].status, "ready");
    if (format4) assert.deepEqual(saves(() => { assert.equal(sharedUndoRoute().actions.undo().ok, true); }), debounced);
    assert.deepEqual(saves(() => { assert.equal(runCommand(moveBeatCommand("r1", "r2", true)).kind, "applied"); }), atOnce);
    assert.deepEqual(saves(() => { assert.equal(runCommand(addBeatCommand("r3", "r4", sessionStamps)).kind, "applied"); }), debounced);
    assert.deepEqual(saves(() => { assert.equal(runCommand(deleteBeatCommand("r3")).kind, "applied"); }), debounced);
    if (format4) assert.deepEqual(saves(() => { typeAt(splitCell("r2"), 0, "x"); sharedUndoRoute().latest(); }), debounced);
  });
}

test("solo Format 4: the status of one beat of an effect saves at once, and notes typed for that beat wait for the pause", t => {
  const doc = source('<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="zoom">zoom</span>');
  const saves = savesIn(t, { ...doc, productionTags: [{ id: "t_zoom", cat: "vfx", name: "zoom", notes: "Fast" }] }, true);
  t.after(closeWorkspace);
  openWorkspace("post", "vfx");
  const row = () => document.querySelectorAll("#workspace tr.srow")[1];
  row().querySelector('[data-col="element"]').click();
  assert.deepEqual(saves(() => {
    const box = document.querySelector('#workspace .tag-insp [data-field="notes"]');
    box.value = "Faster";
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "er" }));
  }), debounced);
  assert.deepEqual(currentDocument().productionTags.map(tag => tag.notes), ["Fast", "Faster"], "the beat has notes of its own");
  assert.equal(saves(() => row().querySelector("[data-status-key]").click()).now, true);
});

for (const format4 of [true, false]) {
  test(`${format4 ? "solo Format 4" : "legacy solo"}: typing a file path waits for autosave, Save and close see it, and Browse saves at once`, async t => {
    const doc = { ...source(), productionTags: [{ id: "t_zoom", cat: "vfx", name: "zoom" }] };
    openSolo(t, doc, { format4 });
    const file = createHeldFileHandle({ name: "Save now.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Save now.splitpage" });
    confirmSavedNow();
    setAutoSaveEnabled(true);
    useDesktopForTest({ ...makeFakeDesktopBackend(), pickAssetPath: async () => "D:/media/zoom.mov" });
    t.after(restoreDesktop);
    t.after(closeWorkspace);

    const asked = [];
    t.after(onSessionChange(({ changes }) => { asked.push(changes.saveNow); }));
    const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    const waitFor = async (check) => {
      for (let i = 0; i < 200; i++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(check(), "condition settled in time");
    };
    const before = file.commits.length;
    const oldIdle = autoSavePolicy().timing.idle;
    autoSavePolicy().timing.idle = 5000;
    t.after(() => { autoSavePolicy().timing.idle = oldIdle; });

    openWorkspace("post", "vfx");
    document.querySelector("#workspace tr.srow")?.querySelector('[data-col="element"]').click();
    const pathBox = () => document.querySelector('#workspace .tag-insp [data-field="path"]');
    assert.ok(pathBox());
    pathBox().focus();
    for (const ch of "edit/a.mov") {
      asked.length = 0;
      const box = pathBox();
      box.value += ch;
      box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
      assert.ok(asked.length, "the character was published");
      assert.equal(asked.includes(true), false, `typing "${box.value}" must not save at once`);
      assert.equal(autoSavePolicy().pending(), true, `typing "${box.value}" schedules autosave`);
      assert.equal(currentDocument().productionTags[0].path, box.value);
    }
    await settle();
    assert.equal(file.commits.length, before);

    assert.equal(unsavedChanges(), true);
    assert.equal(window.dispatchEvent(new window.Event("beforeunload", { cancelable: true })), false);

    await saveDoc();
    assert.equal(file.commits.length, before + 1);
    assert.equal(JSON.parse(file.text()).productionTags[0].path, "edit/a.mov");

    pathBox().focus();
    pathBox().value += "x";
    pathBox().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
    assert.equal(unsavedChanges(), true);
    assert.equal(window.dispatchEvent(new window.Event("beforeunload", { cancelable: true })), false);
    pathBox().blur();
    await waitFor(() => file.commits.length === before + 2);
    assert.equal(JSON.parse(file.text()).productionTags[0].path, "edit/a.movx");

    asked.length = 0;
    const browse = document.querySelector('#workspace .tag-insp [data-act="browse"]');
    assert.ok(browse);
    browse.click();
    await waitFor(() => file.commits.length === before + 3);
    assert.ok(asked.length, "picking a file published an edit");
    assert.equal(asked.includes(true), true, "picking a file saves at once");
    assert.equal(JSON.parse(file.text()).productionTags[0].path, "D:/media/zoom.mov");
    assert.equal(currentDocument().productionTags[0].path, "D:/media/zoom.mov");
  });
}
