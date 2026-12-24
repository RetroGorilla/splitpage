import { bootApp, closeApp, rewireRunningApp } from "./_app-boot.mjs";
import { replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { useDesktopForTest, restoreDesktop } = await import("../adapters/desktop/desktop-port.ts");
const { makeFakeDesktopBackend } = await import("../adapters/desktop/fake-desktop.ts");
const { localFilesOwner } = await import("../bootstrap/wiring/local-files.ts");
const { historyOwner } = await import("../bootstrap/wiring/history.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { fileHome, setHome } = await import("../bootstrap/wiring/location-owner.ts");
const { requestSave, setAutoSaveEnabled } = await import("../bootstrap/wiring/save-owners.ts");
const { documentOpenings, keepSnapshot, openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { leftWordsUnstored } = await import("../bootstrap/wiring/not-saved-copies.ts");
const { toggleFileMenu, toggleSubmenu } = await import("../bootstrap/wiring/file-menu-controls.ts");
const { startupPorts } = await import("../bootstrap/wiring/startup.ts");
const { takeDesktopDraft } = await import("../bootstrap/startup/desktop-draft.ts");

after(() => { restoreDesktop(); closeApp(); });

const opened = () => Array.from(document.querySelectorAll("#toast-host .toast")).map((el) => el.textContent).filter((text) => /^Opened /.test(text));
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=";

function scriptText(title, id, visualImage = PNG) {
  return JSON.stringify({ schema: 2, docId: "d" + id.repeat(32), title, rows: [{ id: "r1", audioText: title, visualImage }] });
}

async function blankDesktopTab(digit) {
  const fake = makeFakeDesktopBackend({ history: true });
  const docId = "d" + digit.repeat(32);
  const scene = migrateRows({ title: "Scene", docId, rows: [{ id: "r1", visualText: "", audioText: "Scene.", status: "todo" }] });
  const id = fake._addFile("scene.splitpage", buildSplitpageFile(exportDocumentOf(scene)));
  useDesktopForTest(fake);
  await rewireRunningApp({});
  setHome("none");
  document.querySelectorAll("#toast-host .toast").forEach((el) => el.remove());
  return { fake, id, docId };
}

async function until(check) {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) assert.fail("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
}

async function assertOpenedOnce(docId) {
  assert.equal(currentDocument().title, "Scene");
  assert.equal(currentDocument().docId, docId);
  assert.equal(opened().length, 1, opened().join(" / "));
  const listed = await historyOwner().listDocHistory(docId);
  assert.deepEqual(listed.entries.filter((entry) => /^Before opening/.test(entry.label)), [], "no snapshot of the file in its own history");
}

test("a blank tab answered this tab whose read fails tells the shell it holds no file", async () => {
  const { fake, id } = await blankDesktopTab("7");
  fake.openFileDialog = () => Promise.resolve({ id, name: "scene.splitpage" });
  fake.readFile = () => Promise.reject(new Error("EBUSY: resource busy or locked"));
  fake._lastDocState = undefined;
  await localFilesOwner().openLocalFile().catch(() => {});
  assert.deepEqual(fake._lastRoute, { kind: "file", fileId: id });
  assert.equal(fake._lastDocState?.fileId, null);
  assert.notEqual(currentDocument().title, "Scene");
});

test("a file the desktop shell sends to a blank tab opens once", async () => {
  const { fake, id, docId } = await blankDesktopTab("5");
  fake._fireOpenFile(id);
  await until(() => opened().length > 0);
  await assertOpenedOnce(docId);
});

test("a script dropped on the new-tab page opens through its path, and Save writes back to it", async () => {
  const { fake, id, docId } = await blankDesktopTab("4");
  const file = new window.File(["x"], "scene.splitpage");
  const asked = [];
  fake.openDroppedScript = (dropped) => { asked.push(dropped); return Promise.resolve({ id, name: "scene.splitpage" }); };
  const drop = new window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { types: ["Files"], files: [file], items: [] } });
  document.getElementById("newtab-page").dispatchEvent(drop);
  await until(() => opened().length > 0);
  await assertOpenedOnce(docId);
  assert.deepEqual(asked, [file]);
  assert.deepEqual(fake._lastRoute, { kind: "file", fileId: id });
  assert.equal(fake._lastDocState?.fileId, id, "the shell is told which file the tab holds");
  assert.equal(fileHome()?.handle?._desktopId, id);
});

for (const [digit, fails] of [["3", "readFile"], ["2", "routeOpen"]]) for (const way of ["dropped", "chosen in the Open dialog"]) {
  test("a script " + way + " whose " + fails + " rejects says it could not be read", async () => {
    const { fake, id } = await blankDesktopTab(digit);
    const entry = { id, name: "scene.splitpage" };
    fake.openDroppedScript = () => Promise.resolve(entry);
    fake.openFileDialog = () => Promise.resolve(entry);
    fake[fails] = () => Promise.reject(new Error("EBUSY: resource busy or locked"));
    const errors = () => Array.from(document.querySelectorAll("#toast-host .toast.error")).map((el) => el.textContent);
    if (way === "dropped") {
      const drop = new window.Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", { value: { types: ["Files"], files: [new window.File(["x"], entry.name)], items: [] } });
      document.getElementById("newtab-page").dispatchEvent(drop);
      await until(() => errors().length > 0);
    } else await localFilesOwner().openLocalFile();
    assert.deepEqual(errors(), ["Could not read scene.splitpage."]);
    assert.notEqual(currentDocument().title, "Scene");
  });
}

test("a blank tab answered this tab opens the chosen file itself, once", async () => {
  const { fake, id, docId } = await blankDesktopTab("6");
  fake.openFileDialog = () => Promise.resolve({ id, name: "scene.splitpage" });
  await localFilesOwner().openLocalFile();
  assert.deepEqual(fake._lastRoute, { kind: "file", fileId: id });
  await until(() => opened().length > 0);
  await assertOpenedOnce(docId);
});

for (const recent of [false, true]) testOnBothEditors((recent ? "Recent" : "Desktop Open With") + " notices a save during its first file read", async t => {
  const { fake, id } = await blankDesktopTab(recent ? "8" : "9");
  fake._fireOpenFile(id);
  await until(() => fileHome()?.handle?._desktopId === id);
  const oldHome = fileHome();
  const read = fake.readFile.bind(fake);
  const { promise: arrived, resolve: arrive } = Promise.withResolvers();
  const { promise: released, resolve: release } = Promise.withResolvers();
  let calls = 0;
  t.after(release);
  t.mock.method(fake, "readFile", async fileId => {
    const snapshot = await read(fileId);
    if (++calls === (recent ? 2 : 1)) { arrive(); await released; }
    return snapshot;
  });
  if (recent) {
    fake._addRecent(id, "scene.splitpage");
    toggleFileMenu(true);
    toggleSubmenu("recent", true);
    const item = () => document.querySelector(`[data-recent-id="${id}"]`);
    await until(item);
    item().click();
  } else fake._fireOpenFile(id);
  await arrived;
  replaceNarration("Saved during the initial read");
  assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  release();
  await until(() => !documentOpenings.openingPending());
  assert.notEqual(fileHome(), oldHome);
  assert.equal(currentDocument().rows[0].audioText, "Saved during the initial read");
});

for (const route of ["Recent", "Start page Recent", "Drop", "Focus another tab"]) testOnBothEditors(`${route} and Open follow the order in which their bytes are read`, async t => {
  const { fake, id } = await blankDesktopTab("a");
  const read = fake.readFile.bind(fake);
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const entry = { id, name: "scene.splitpage" };
  const focusOnly = route === "Focus another tab";
  const releaseRead = Promise.withResolvers();
  const releaseDigest = Promise.withResolvers();
  let readHeld = false, digestHeld = false;
  t.after(() => { releaseRead.resolve(); releaseDigest.resolve(); });
  t.mock.method(crypto.subtle, "digest", async (algorithm, bytes) => {
    if (bytes.byteLength === 68) { digestHeld = true; await releaseDigest.promise; }
    return digest(algorithm, bytes);
  });
  if (route === "Drop") {
    fake.openDroppedScript = async () => { readHeld = true; await releaseRead.promise; return entry; };
  } else if (focusOnly) {
    fake.routeOpen = async () => { readHeld = true; return { where: "other-tab" }; };
  } else {
    let reads = 0;
    t.mock.method(fake, "readFile", async id => {
      const file = await read(id);
      if (++reads === 2) { readHeld = true; await releaseRead.promise; }
      return file;
    });
  }
  const startRecent = async () => {
    fake._addRecent(id, entry.name);
    if (route === "Start page Recent") window.__newTab.open();
    else { toggleFileMenu(true); toggleSubmenu("recent", true); }
    const selector = route === "Start page Recent" ? `[data-newtab-action="open-recent"][data-file-id="${id}"]` : `[data-recent-id="${id}"]`;
    const item = () => document.querySelector(selector);
    await until(item);
    item().click();
  };
  if (!focusOnly) {
    if (route === "Drop") void localFilesOwner().openDroppedFile(new File([""], entry.name));
    else await startRecent();
    await until(() => readHeld);
  }
  const file = new File([scriptText("From Open", "b")], "from-open.splitpage");
  const opened = openDocument({ kind: "file", file });
  await until(() => digestHeld);
  if (focusOnly) {
    await startRecent();
    await until(() => readHeld);
  } else {
    releaseRead.resolve();
    await until(() => currentDocument().title === "Scene");
  }
  releaseDigest.resolve();
  assert.equal(await opened, focusOnly);
  assert.equal(currentDocument().title, focusOnly ? "From Open" : "Scene");
});

for (const route of ["Open With", "Recent", "Start page Recent", "Drop", "Open"]) for (const typed of [true, false]) {
  testOnBothEditors(route + " on the open script " + (typed ? "keeps words typed as soon as it was asked for" : "opens it again when nothing was typed"), async t => {
    const { fake, id } = await blankDesktopTab("e");
    const entry = { id, name: "scene.splitpage" };
    fake._fireOpenFile(id);
    await until(() => fileHome()?.handle?._desktopId === id);
    setAutoSaveEnabled(false);
    const oldHome = fileHome();
    const arrived = Promise.withResolvers(), released = Promise.withResolvers();
    t.after(() => { released.resolve(); setAutoSaveEnabled(true); });
    const held = route === "Drop" ? "openDroppedScript" : route === "Open" ? "routeOpen" : "readFile";
    fake.openDroppedScript = async () => entry;
    fake.openFileDialog = async () => entry;
    const answer = fake[held].bind(fake);
    t.mock.method(fake, held, async (...args) => { const result = await answer(...args); arrived.resolve(); await released.promise; return result; });
    let opening;
    if (route === "Open With") fake._fireOpenFile(id);
    else if (route === "Drop") opening = localFilesOwner().openDroppedFile(new File([""], entry.name));
    else if (route === "Open") opening = localFilesOwner().openLocalFile();
    else {
      fake._addRecent(id, entry.name);
      if (route === "Start page Recent") window.__newTab.open();
      else { toggleFileMenu(true); toggleSubmenu("recent", true); }
      const item = () => document.querySelector(route === "Recent" ? `[data-recent-id="${id}"]` : `[data-newtab-action="open-recent"][data-file-id="${id}"]`);
      await until(item);
      item().click();
    }
    await arrived.promise;
    if (typed) replaceNarration("Typed during the read");
    released.resolve();
    await opening;
    await until(() => !documentOpenings.openingPending());
    assert.equal(currentDocument().rows[0].audioText, typed ? "Typed during the read" : "Scene.");
    assert.equal(fileHome() === oldHome, typed);
    assert.equal(/was not opened again/.test(document.getElementById("toast-host").textContent), typed);
    assert.equal(fake._lastDocState?.fileId, id, "the shell still knows which file the tab holds");
  });
}

testOnBothEditors("Close Tab and Quit see outgoing words while their history write is queued", async t => {
  const { fake } = await blankDesktopTab("b");
  setAutoSaveEnabled(false);
  const id = fake._addFile("chosen.splitpage", scriptText("Chosen", "c"));
  fake.openFileDialog = async () => ({ id, name: "chosen.splitpage" });
  await window.__historyTest.idle();
  const previous = currentDocument().docId;
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const historyPut = fake.historyPut.bind(fake);
  const picture = Promise.withResolvers(), releasePicture = Promise.withResolvers();
  const history = Promise.withResolvers(), releaseHistory = Promise.withResolvers();
  t.mock.method(crypto.subtle, "digest", async (algorithm, bytes) => {
    if (bytes.byteLength === 68) { picture.resolve(); await releasePicture.promise; }
    return digest(algorithm, bytes);
  });
  t.mock.method(fake, "historyPut", async (...args) => {
    if (args[1]?.label === "Earlier write") { history.resolve(); await releaseHistory.promise; }
    return historyPut(...args);
  });
  const opening = localFilesOwner().openLocalFile();
  try {
    await picture.promise;
    replaceNarration("Words typed while the picture was checked");
    keepSnapshot("Earlier write", currentDocument());
    await history.promise;
    releasePicture.resolve();
    await opening;
    assert.equal(currentDocument().title, "Chosen");
    assert.equal(leftWordsUnstored(), true);
    assert.equal(fake._lastDocState.dirty, true, "the desktop must still ask before closing");
    releaseHistory.resolve();
    await until(() => !leftWordsUnstored() && !fake._lastDocState.dirty);
    const { entries } = await historyOwner().listDocHistory(previous);
    assert.ok(entries.some(entry => entry.label === "Before opening chosen.splitpage" && entry.status === "stored"));
  } finally {
    releasePicture.resolve();
    releaseHistory.resolve();
    await opening;
    await window.__historyTest.idle();
  }
});

testOnBothEditors("dismissing unstored words from an untitled script clears the desktop close warning", async t => {
  const { fake } = await blankDesktopTab("b");
  setAutoSaveEnabled(false);
  const id = fake._addFile("chosen.splitpage", scriptText("Chosen", "c"));
  fake.openFileDialog = async () => ({ id, name: "chosen.splitpage" });
  await window.__historyTest.idle();
  t.mock.method(fake, "historyPut", async () => ({ ok: false, code: "quota" }));
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const picture = Promise.withResolvers(), release = Promise.withResolvers();
  t.mock.method(crypto.subtle, "digest", async (algorithm, bytes) => {
    if (bytes.byteLength === 68) { picture.resolve(); await release.promise; }
    return digest(algorithm, bytes);
  });
  const opening = localFilesOwner().openLocalFile();
  const offers = () => [...document.querySelectorAll(".toast:not(.is-leaving)")];
  try {
    await picture.promise;
    replaceNarration("Words typed in the untitled script");
    release.resolve();
    await opening;
    await window.__historyTest.idle();
    await new Promise(resolve => setImmediate(resolve));
    const shown = offers().find(toast => toast.querySelector(".toast-action")?.textContent === "Open as a new script");
    assert.ok(shown, offers().map(toast => toast.textContent).join(" | "));
    assert.match(shown.textContent, /Its text could not be kept/);
    assert.equal(currentDocument().title, "Chosen");
    assert.equal(fake._lastDocState.dirty, true);
    shown.querySelector(".toast-dismiss").click();
    assert.equal(leftWordsUnstored(), false, "dismissing the offer answers for the outgoing words");
    assert.equal(fake._lastDocState.dirty, false);
  } finally {
    release.resolve();
    await opening;
    await window.__historyTest.idle();
  }
});

testOnBothEditors("a startup draft whose file arrives after a drop stays available for the next launch", async t => {
  const { fake } = await blankDesktopTab("d");
  const disk = scriptText("Draft", "d");
  const file = { id: fake._addFile("draft.splitpage", disk), name: "draft.splitpage" };
  const state = JSON.parse(disk);
  state.rows[0].audioText = "Words from the draft";
  fake._setDraft({ header: { origin: { kind: "file", fileName: file.name }, docIdWrittenOut: true }, file, baseJson: disk, stateJson: JSON.stringify(state) });
  const readFile = fake.readFile.bind(fake);
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const diskRead = Promise.withResolvers(), releaseDisk = Promise.withResolvers();
  const picked = Promise.withResolvers(), releasePicked = Promise.withResolvers();
  let outcome;
  t.mock.method(fake, "draftRestoreDone", result => { outcome = result; });
  t.mock.method(fake, "readFile", async id => {
    const answer = await readFile(id);
    if (id === file.id) { diskRead.resolve(); await releaseDisk.promise; }
    return answer;
  });
  t.mock.method(crypto.subtle, "digest", async (algorithm, bytes) => {
    if (bytes.byteLength === 69) { picked.resolve(); await releasePicked.promise; }
    return digest(algorithm, bytes);
  });
  fake.openDroppedScript = async () => null;
  const booting = takeDesktopDraft({ ...startupPorts().draft, taker: () => fake.takeDraft() }).resume(() => true);
  try {
    await diskRead.promise;
    const picture = "data:image/png;base64," + Buffer.concat([Buffer.from(PNG.split(",")[1], "base64"), Buffer.from([9])]).toString("base64");
    const drop = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { types: ["Files"], files: [new File([scriptText("Dropped", "e", picture)], "dropped.splitpage")], items: [] } });
    window.__newTab.open();
    document.getElementById("newtab-page").dispatchEvent(drop);
    await picked.promise;
    releaseDisk.resolve();
    await booting;
    releasePicked.resolve();
    await until(() => !documentOpenings.openingPending());
    assert.equal(outcome, "kept");
    assert.equal(currentDocument().title, "Dropped");
  } finally {
    releaseDisk.resolve();
    releasePicked.resolve();
    await booting;
  }
});
