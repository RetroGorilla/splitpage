import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, confirmSavedNow, fileConflicts, haltAutoSave, resumeAutoSave, saveBusy, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { closeSettings, openSettings } from "../features/settings/settings.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_700_000_000_000 });
after(() => { mock.timers.reset(); return closeApp(); });

const KEY = "splitpage-autosave";
let ids = 0;
const written = (file) => JSON.parse(file.text()).rows[0].audioText;
const type = (text) => typeAt(splitCell(currentDocument().rows[0].id), 0, text);
const status = () => document.getElementById("save-status").textContent;

async function turns(count = 60) {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

async function wait(ms) {
  for (let left = ms; left > 0; left -= 500) {
    mock.timers.tick(Math.min(500, left));
    await turns(20);
    for (let turn = 0; turn < 50 && saveBusy(); turn++) await turns(1);
  }
}

function otherTab(value) {
  if (value === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, value);
  window.dispatchEvent(new window.StorageEvent("storage", { key: KEY, newValue: value }));
}

function shown() {
  return {
    menu: document.getElementById("menu-autosave").getAttribute("aria-checked") === "true",
    settings: document.getElementById("settings-autosave").checked,
    policy: autoSavePolicy().enabled()
  };
}
const everywhere = (on) => ({ menu: on, settings: on, policy: on });

function opened(t, format4) {
  openSolo(t, {
    schema: 5, title: "A script", docId: "d" + (++ids).toString(16).padStart(32, "b"),
    rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo" }]
  }, { format4 });
  const file = createHeldFileHandle({ name: "A script.splitpage", lastModified: 1000 });
  setHome("file", { handle: file.handle, format: "splitpage", name: "A script.splitpage" });
  resumeAutoSave();
  setAutoSaveEnabled(true);
  confirmSavedNow();
  openSettings();
  t.after(() => {
    setAutoSaveEnabled(false);
    fileConflicts().close();
    closeSettings();
    setHome("none");
  });
  return file;
}

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 30000 }, run); };

  beat("autosave turned off in another tab stops here, also for words waiting on the timer, and says they are not saved", async (t) => {
    const file = opened(t, format4);
    assert.deepEqual(shown(), everywhere(true));
    type("Waiting. ");
    assert.equal(autoSavePolicy().pending(), true, "setup: the edit armed autosave");
    otherTab("0");
    assert.deepEqual(shown(), everywhere(false));
    type("More. ");
    await wait(20000);
    assert.equal(file.commits.length, 0);
    assert.equal(unsavedChanges(), true);
    assert.equal(status(), "Unsaved changes");
  });

  beat("autosave turned on in another tab writes the words already unsaved here only with the next edit, once", async (t) => {
    const file = opened(t, format4);
    otherTab("0");
    type("Kept. ");
    await wait(20000);
    assert.equal(file.commits.length, 0);
    otherTab("1");
    assert.deepEqual(shown(), everywhere(true));
    await wait(20000);
    assert.deepEqual([file.commits.length, unsavedChanges(), status()], [0, true, "Unsaved changes"]);
    type("Next. ");
    await wait(20000);
    assert.deepEqual([written(file), file.commits.length, unsavedChanges()], ["Next. Kept. One.", 1, false]);
    assert.equal(status(), "Saved");
  });

  beat("a write under way when another tab turns autosave off finishes, and the words after it stay unsaved", async (t) => {
    const file = opened(t, format4);
    type("First. ");
    file.holdOp("write");
    mock.timers.tick(2000);
    await file.arrivedAt("write");
    type("Later. ");
    otherTab("0");
    file.releaseOp("write");
    await wait(20000);
    assert.deepEqual([written(file), file.commits.length, unsavedChanges()], ["First. One.", 1, true]);
    assert.equal(status(), "Unsaved changes");
  });

  beat("autosave turned on in another tab does not lift a pause here", async (t) => {
    const file = opened(t, format4);
    otherTab("0");
    type("Paused. ");
    haltAutoSave("Paused for the test.");
    otherTab("1");
    await wait(20000);
    assert.equal(file.commits.length, 0);
    assert.equal(autoSavePolicy().halted(), "Paused for the test.");
    assert.equal(status(), "Not saving");
  });
}

test("a setting another tab removed is the default, on, and the same value again changes nothing", (t) => {
  opened(t, true);
  otherTab("0");
  otherTab(null);
  assert.deepEqual(shown(), everywhere(true));
  type("Armed. ");
  const armed = autoSavePolicy().scheduled();
  otherTab("1");
  assert.equal(autoSavePolicy().scheduled(), armed);
});

test("a setting that cannot be stored still holds in this tab, and every place shows it", async (t) => {
  const file = opened(t, true);
  const broken = mock.method(window.Storage.prototype, "setItem", () => { throw new Error("full"); });
  const input = document.getElementById("settings-autosave");
  input.checked = false;
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
  broken.mock.restore();
  assert.equal(localStorage.getItem(KEY), "1", "setup: the storage kept the old value");
  assert.deepEqual(shown(), everywhere(false));
  type("Quiet. ");
  await wait(20000);
  assert.equal(file.commits.length, 0);
});

test("an imported setting takes effect at once in the tab that imports it", async (t) => {
  opened(t, true);
  localStorage.removeItem(KEY);
  type("Imported. ");
  const result = await window.__appDataTest.importText(JSON.stringify({
    format: "splitpage-app-data", version: 1, history: { docs: [], older: [] }, prefs: { autosave: "0" }
  }));
  assert.deepEqual(result.prefs, ["autosave"]);
  assert.deepEqual(shown(), everywhere(false));
  assert.equal(autoSavePolicy().pending(), false);
});
