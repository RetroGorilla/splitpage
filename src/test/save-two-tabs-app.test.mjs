import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { fileLockName } from "../adapters/files/file-lock.ts";
import { amendHome, currentHome, setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, confirmSavedNow, fileConflicts, requestSave, resumeAutoSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

let ids = 0;

function opened(t, format4) {
  const name = "two-tabs-" + (++ids) + ".splitpage";
  openSolo(t, {
    schema: 5, title: "Two tabs", docId: "d" + ids.toString(16).padStart(32, "c"),
    rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo" }]
  }, { format4 });
  const file = createHeldFileHandle({ name, lastModified: 1000 });
  setHome("file", { handle: file.handle, format: "splitpage", name });
  amendHome(currentHome(), { lastModified: 1000 });
  resumeAutoSave();
  setAutoSaveEnabled(true);
  confirmSavedNow();
  typeAt(splitCell(currentDocument().rows[0].id), 0, "Mine. ");
  t.after(() => { setAutoSaveEnabled(false); fileConflicts().close(); setHome("none"); });
  return { file, name };
}

async function otherTabSavesFirst({ file, name }, kind) {
  let letGo;
  const other = file.twin();
  await new Promise((held) => {
    navigator.locks.request(fileLockName(name), () => new Promise((release) => { letGo = release; held(); }));
  });
  const saving = requestSave({ kind });
  const queued = async () => (await navigator.locks.query()).pending.some((lock) => lock.name === fileLockName(name));
  while (!(await queued())) await new Promise((resolve) => { setImmediate(resolve); });
  const writable = await other.createWritable();
  await writable.write("from the other tab");
  await writable.close();
  letGo();
  return saving;
}

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 30000 }, run); };

  beat("a Save that passed its first check still finds what another tab wrote while it waited its turn", async (t) => {
    const tab = opened(t, format4);
    const outcome = await otherTabSavesFirst(tab, "save");
    assert.equal(outcome.kind, "refused");
    assert.equal(fileConflicts().current()?.fileName, tab.name);
    assert.deepEqual([tab.file.text(), unsavedChanges()], ["from the other tab", true]);
    assert.equal((await requestSave({ kind: "force" })).kind, "saved");
    assert.equal(JSON.parse(tab.file.text()).rows[0].audioText, "Mine. One.");
    assert.equal(unsavedChanges(), false);
  });

  beat("an autosave that finds the same pauses, and writes nothing", async (t) => {
    const tab = opened(t, format4);
    assert.equal((await otherTabSavesFirst(tab, "autosave")).kind, "refused");
    assert.match(autoSavePolicy().halted(), /changed on disk since it was opened/);
    assert.equal(fileConflicts().current(), null);
    assert.deepEqual([tab.file.text(), unsavedChanges()], ["from the other tab", true]);
  });
}
