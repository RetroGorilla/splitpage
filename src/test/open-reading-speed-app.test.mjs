import { bootApp, closeApp, rewireRunningApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildMarkdownProject, buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { useDesktopForTest, restoreDesktop } = await import("../adapters/desktop/desktop-port.ts");
const { makeFakeDesktopBackend } = await import("../adapters/desktop/fake-desktop.ts");
const { localFilesOwner } = await import("../bootstrap/wiring/local-files.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { preferences } = await import("../bootstrap/wiring/preferences-owner.ts");
const { unsavedChanges } = await import("../bootstrap/wiring/save-owners.ts");

after(() => { preferences().setDefaultWpm(150); restoreDesktop(); closeApp(); });

const SETTINGS_SPEED = 180;

function script(digit, extra) {
  return migrateRows({ title: "Speed " + digit, docId: "d" + digit.repeat(32), rows: [
    { id: "r1", visualText: "", audioText: "Some words to time.", status: "todo" }
  ], ...extra });
}

function withoutSpeed(text) {
  const out = text.replace(/\n\s*"wordsPerMinute": \d+,/, "");
  assert.ok(!out.includes("wordsPerMinute"), "the test file stores no reading speed");
  return out;
}

async function desktopWith(name, text) {
  const fake = makeFakeDesktopBackend({ history: true });
  const id = fake._addFile(name, text);
  useDesktopForTest(fake);
  await rewireRunningApp({});
  preferences().setDefaultWpm(SETTINGS_SPEED);
  return { fake, id };
}

async function until(check) {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) assert.fail("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
}

test("#2118: a .splitpage file with no reading speed, handed over by the desktop shell, opens at the Settings speed and unchanged", async () => {
  const { fake, id } = await desktopWith("speedless.splitpage", withoutSpeed(buildSplitpageFile(exportDocumentOf(script("1")))));
  fake._fireOpenFile(id);
  await until(() => currentDocument().title === "Speed 1");
  assert.equal(unsavedChanges(), false);
  assert.equal(currentDocument().wordsPerMinute, SETTINGS_SPEED);
});

test("#2118: a Markdown project with no reading speed, chosen with Open, opens at the Settings speed and unchanged", async () => {
  const { fake, id } = await desktopWith("speedless.md", withoutSpeed(buildMarkdownProject(exportDocumentOf(script("2")))));
  fake.openFileDialog = () => Promise.resolve({ id, name: "speedless.md" });
  await localFilesOwner().openLocalFile();
  assert.equal(currentDocument().title, "Speed 2");
  assert.equal(unsavedChanges(), false);
  assert.equal(currentDocument().wordsPerMinute, SETTINGS_SPEED);
});

test("#2118: a project file that stores its own reading speed keeps it, whatever Settings says", async () => {
  const { fake, id } = await desktopWith("stored.splitpage", buildSplitpageFile(exportDocumentOf(script("3", { wordsPerMinute: 170 }))));
  fake.openFileDialog = () => Promise.resolve({ id, name: "stored.splitpage" });
  await localFilesOwner().openLocalFile();
  assert.equal(currentDocument().title, "Speed 3");
  assert.equal(currentDocument().wordsPerMinute, 170);
  assert.equal(unsavedChanges(), false);
});

test("#2118: reloading a speedless file from disk keeps the speed it opened at", async () => {
  const { fake, id } = await desktopWith("reload.splitpage", withoutSpeed(buildSplitpageFile(exportDocumentOf(script("4")))));
  fake.openFileDialog = () => Promise.resolve({ id, name: "reload.splitpage" });
  await localFilesOwner().openLocalFile();
  assert.equal(currentDocument().wordsPerMinute, SETTINGS_SPEED);
  await localFilesOwner().reloadProjectFromDisk();
  assert.equal(currentDocument().title, "Speed 4");
  assert.equal(currentDocument().wordsPerMinute, SETTINGS_SPEED);
  assert.equal(unsavedChanges(), false);
});
