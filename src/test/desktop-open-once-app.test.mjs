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
const { fileHome } = await import("../bootstrap/wiring/location-owner.ts");
const { requestSave } = await import("../bootstrap/wiring/save-owners.ts");
const { documentOpenings } = await import("../bootstrap/wiring/transition-owners.ts");
const { toggleFileMenu, toggleSubmenu } = await import("../bootstrap/wiring/file-menu-controls.ts");

after(() => { restoreDesktop(); closeApp(); });

const opened = () => Array.from(document.querySelectorAll("#toast-host .toast")).map((el) => el.textContent).filter((text) => /^Opened /.test(text));

async function blankDesktopTab(digit) {
  const fake = makeFakeDesktopBackend({ history: true });
  const docId = "d" + digit.repeat(32);
  const scene = migrateRows({ title: "Scene", docId, rows: [{ id: "r1", visualText: "", audioText: "Scene.", status: "todo" }] });
  const id = fake._addFile("scene.splitpage", buildSplitpageFile(exportDocumentOf(scene)));
  useDesktopForTest(fake);
  await rewireRunningApp({});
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
