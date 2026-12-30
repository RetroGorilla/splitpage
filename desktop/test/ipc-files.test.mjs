import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { NO_NUMBERS, SILENT_DRIVES, cutOffDrive, fileNumbers, otherServerName } from "./support.mjs";

const require = createRequire(import.meta.url);
const { createFileIpc } = require("../ipc-files.ts");
const { createRecents } = require("../recents.ts");
const { createFileKeys, createFileRegistry, pathKey } = require("../file-service.ts");
const { createSavePicks } = require("../save-picks.ts");
const { createTabRegistry } = require("../tab-registry.ts");
const { createSharedFileCopies } = require("../shared-file-copy.ts");

function harness(t, saved = {}, reservedCopyPath, sharedFileCopies) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-file-dialog-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let state = { recents: [], ...saved };
  const store = {
    read: () => structuredClone(state),
    write: (mutator) => {
      state = mutator(structuredClone(state));
      return Promise.resolve(true);
    }
  };
  const fileIds = createFileRegistry();
  const recents = createRecents({ store, pathKey, fileIds });
  recents.load();
  const opened = [];
  const savedDialogs = [];
  const answers = [];
  const noted = [];
  const landed = [];
  const handlers = new Map();
  const warnings = [];
  const fileKeys = createFileKeys();
  const { tabs, pathToTabId, tabOnFile, indexTabSource, unindexTabSource } = createTabRegistry({ pathKey, fileKeys, sharedScriptKey: () => "" });
  const documents = path.join(root, "Documents");
  const savePicks = createSavePicks(fileKeys);
  const prepared = { gate: null, refused: null };
  const copies = sharedFileCopies && createSharedFileCopies({ read: () => ({ sharedFileCopies }) }, fileIds, async p => !!tabOnFile(p), fileKeys);
  const { registerFileIpc } = createFileIpc({
    dialog: {
      showOpenDialog: async (_parent, options) => {
        opened.push(options);
        return { canceled: true, filePaths: [] };
      },
      showSaveDialog: async (_parent, options) => {
        savedDialogs.push(options);
        return { canceled: true };
      },
      showMessageBoxSync: (_parent, options) => { warnings.push(options); return 0; }
    },
    documentsPath: () => documents,
    fileIds, recents, fileKeys, tabOnFile, savePicks,
    tabOf: (event) => event.sender?.tab ?? null, dialogParentFor: () => undefined,
    consumeTestDialogAnswer: () => answers.shift(),
    testDialogsSeen: () => 0, testMode: false, reservedCopyPath: copies?.reserved ?? reservedCopyPath, mayBeCopyPath: copies?.mayBeOriginal,
    bundleJobs: {
      noteSaveTarget: (id, tab) => { noted.push({ id, tab }); },
      prepareWrite: async (id) => {
        await prepared.gate;
        return { refused: prepared.refused, landed: (ok) => { if (ok) landed.push(id); } };
      },
      planSave: async () => ({ ok: true, plan: null }),
      chooseSave: async () => ({ ok: true, links: [] })
    }
  });
  const register = (name, handler) => handlers.set(name, handler);
  registerFileIpc({ ipcHandle: register, ipcOn: register });
  return {
    root, documents, store, recents, fileIds, opened, savedDialogs, answers, noted, landed, warnings, pathToTabId, tabs, savePicks, prepared, tabOnFile,
    onFile: (tab, absPath) => {
      tabs.set(tab.id, tab);
      unindexTabSource(tab);
      tab.source = { kind: "file", absPath };
      indexTabSource(tab);
    },
    invoke: (name, ...args) => handlers.get("splitpage:" + name)({}, ...args),
    from: (tab, name, ...args) => handlers.get("splitpage:" + name)({ sender: { tab } }, ...args)
  };
}

test("a shared file copy's path rejects Save As and file IDs granted before sharing", async t => {
  const h = harness(t, {}, absPath => absPath === file);
  const file = path.join(h.root, "Reserved.splitpage");
  fs.writeFileSync(file, "shared copy");
  h.answers.push(file);
  assert.equal(await h.invoke("save-file-dialog", { suggestedName: "Reserved.splitpage", script: true }), null);
  assert.deepEqual(h.noted, []);
  const id = h.fileIds.register(file);
  await assert.rejects(h.invoke("write-file", id, "another tab's work"), /kept by a shared script/);
  assert.equal(fs.readFileSync(file, "utf8"), "shared copy");
});

const docId = "d" + "a".repeat(32);

function sharedCopyOn(t, { recordedThrough = "mapped", extension = "splitpage" } = {}) {
  const records = [];
  const h = harness(t, {}, undefined, records);
  const at = (...parts) => path.join(h.root, ...parts);
  for (const folder of ["share", "healthy"]) fs.mkdirSync(at(folder));
  fs.symlinkSync(at("share"), at("mapped"), "junction");
  const name = "Pilot." + extension, original = at("share", name), held = JSON.stringify({ docId, title: "Original" });
  fs.writeFileSync(original, held);
  records.push({ deployment: "test", script: "script", docId, fingerprint: "a".repeat(64), missing: 0, absPath: at(recordedThrough, name) });
  const tab = { id: "S", source: { kind: "shared" } };
  const save = async (picked, script = false) => {
    h.answers.push(picked);
    const pick = await h.from(tab, "save-file-dialog", { suggestedName: name, script });
    if (pick) await h.from(tab, "write-file", pick.id, "exported");
    return pick;
  };
  return { ...h, at, original, held, records, save };
}

for (const [state, cutOff] of SILENT_DRIVES) {
  for (const extension of ["splitpage", "md"]) for (const script of [false, true]) {
    test(`${script ? "Save As" : "an export"} cannot replace a shared script's own .${extension} copy by its real path when its recorded drive ${state}`, async t => {
      const h = sharedCopyOn(t, { extension });
      cutOff(t, h.at("mapped"));
      assert.equal(await h.save(h.original, script), null);
      assert.equal(fs.readFileSync(h.original, "utf8"), h.held);
      assert.deepEqual(h.warnings.map(w => w.message), [`Pilot.${extension} may be a file that a shared script already keeps.`]);
      assert.match(h.warnings[0].detail, /different name/);
      assert.equal(h.savePicks.savingTab(h.original), null, "the refused pick holds nothing");
    });
  }

  test(`an export cannot replace a file under another name that holds a shared script's text when the recorded drive ${state}`, async t => {
    const h = sharedCopyOn(t), picked = h.at("healthy", "Renamed.splitpage");
    fs.writeFileSync(picked, h.held);
    cutOff(t, h.at("mapped"));
    assert.equal(await h.save(picked), null);
    assert.equal(fs.readFileSync(picked, "utf8"), h.held);
  });

  for (const [does, name] of [["replaces an unrelated file", "Other.splitpage"], ["writes a new file with the original's name", "Pilot.splitpage"]]) {
    test(`an export ${does} when a shared copy's drive ${state}`, async t => {
      const h = sharedCopyOn(t), picked = h.at("healthy", name);
      if (name === "Other.splitpage") fs.writeFileSync(picked, "Replaced on purpose");
      cutOff(t, h.at("mapped"));
      assert.ok(await h.save(picked));
      assert.equal(fs.readFileSync(picked, "utf8"), "exported");
      assert.deepEqual(h.warnings, []);
      assert.equal(fs.readFileSync(h.original, "utf8"), h.held);
    });
  }
}

for (const script of [false, true]) {
  test(`${script ? "Save As" : "an export"} cannot replace a shared script's own copy by its Windows short name when its recorded drive is offline`, async t => {
    const h = sharedCopyOn(t), short = h.at("share", "PILOT~1.SPL");
    fs.writeFileSync(short, "the same file by its short name");
    const realpath = fs.promises.realpath;
    t.mock.method(fs.promises, "realpath", async given => {
      if (given.startsWith(h.at("mapped"))) throw Object.assign(new Error("EIO"), { code: "EIO" });
      return given === short ? h.original : realpath(given);
    });
    assert.equal(await h.save(short, script), null);
    assert.equal(fs.readFileSync(short, "utf8"), "the same file by its short name");
    assert.match(h.warnings[0].detail, /could not be reached/);
  });
}

test("an export cannot replace a shared script's own copy through a folder that always gives its real name late", async t => {
  const h = sharedCopyOn(t, { recordedThrough: "share" });
  SILENT_DRIVES[0][1](t, h.at("mapped"));
  assert.equal(await h.save(h.at("mapped", "Pilot.splitpage")), null);
  assert.equal(fs.readFileSync(h.original, "utf8"), h.held);
});

test("a shared script's own copy picked by its recorded path is refused within the one-second limit when its drive never answers", async t => {
  const h = sharedCopyOn(t);
  cutOffDrive(t, h.at("mapped"), "hangs");
  const saving = h.save(h.at("mapped", "Pilot.splitpage"));
  let turns = 0;
  const waiting = (async () => { while (turns++ < 100) await new Promise(setImmediate); return "still waiting"; })();
  assert.equal(await Promise.race([saving, waiting]), null);
});

for (const script of [false, true]) {
  test(`${script ? "Save As" : "an export"} cannot replace a shared script's own copy through another server name`, async t => {
    const h = sharedCopyOn(t);
    otherServerName(t, h.at("mapped"));
    assert.equal(await h.save(h.original, script), null);
    assert.equal(fs.readFileSync(h.original, "utf8"), h.held);
    assert.deepEqual(h.warnings.map(w => w.message), ["Pilot.splitpage is already open in another tab."]);
    assert.equal(h.savePicks.savingTab(h.original), null, "the refused pick holds nothing");
  });

  for (const [what, change] of [...NO_NUMBERS, ["one number for every file", () => ({ dev: 7n, ino: 7n })]]) {
    test(`${script ? "Save As" : "an export"} replaces another file on a server that reports ${what}`, async t => {
      const h = sharedCopyOn(t), picked = h.at("healthy", "Pilot.splitpage");
      fs.writeFileSync(picked, "Replaced on purpose");
      fileNumbers(t, change);
      assert.ok(await h.save(picked, script));
      assert.equal(fs.readFileSync(picked, "utf8"), "exported");
      assert.deepEqual(h.warnings, []);
    });
  }
}

test("an export to a kind of file that a shared script never keeps does not ask about its copy", async t => {
  const h = sharedCopyOn(t), picked = h.at("healthy", "Pilot.zip");
  fs.writeFileSync(picked, h.held);
  const drive = cutOffDrive(t, h.at("mapped"), "EIO");
  assert.ok(await h.save(picked));
  assert.equal(drive.asked, 0);
});

test("a pick on a drive that never answers waits only a second when no shared script keeps a file", async t => {
  const h = sharedCopyOn(t), picked = h.at("mapped", "New.splitpage");
  h.records.length = 0;
  cutOffDrive(t, h.at("mapped"), "hangs");
  h.answers.push(picked);
  assert.ok(await h.from({ id: "S" }, "save-file-dialog", { suggestedName: "New.splitpage" }));
});

test("a file another tab opens while the shared copies are checked is refused", async t => {
  const h = sharedCopyOn(t), picked = h.at("healthy", "Other.splitpage");
  fs.writeFileSync(picked, "open in a tab");
  const realpath = fs.promises.realpath;
  t.mock.method(fs.promises, "realpath", async given => {
    if (given === h.records[0].absPath) h.onFile({ id: "B" }, picked);
    return realpath(given);
  });
  assert.equal(await h.save(picked), null);
  assert.deepEqual(h.warnings.map(w => w.message), ["Other.splitpage is already open in another tab."]);
  assert.equal(fs.readFileSync(picked, "utf8"), "open in a tab");
});

test("Open starts in Documents when no script has been saved or opened", async (t) => {
  const h = harness(t);
  assert.equal(await h.invoke("open-file-dialog"), null);
  assert.equal(h.opened[0].defaultPath, h.documents);
});

test("Open falls back to the most recently opened script's folder", async (t) => {
  const h = harness(t);
  const openedFolder = path.join(h.root, "opened");
  fs.mkdirSync(openedFolder);
  h.recents.note(path.join(h.root, "older.splitpage"), "Older");
  h.recents.note(path.join(openedFolder, "latest.md"), "Latest");
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[0].defaultPath, openedFolder);
});

test("Open prefers the last successful Save or Save As folder, even after another script is opened", async (t) => {
  const h = harness(t);
  const savedFolder = path.join(h.root, "saved scripts");
  fs.mkdirSync(savedFolder);
  const file = path.join(savedFolder, "script.splitpage");
  h.answers.push(file);
  const picked = await h.invoke("save-file-dialog", { suggestedName: "script.splitpage", script: true });
  assert.deepEqual(h.noted.map((n) => n.id), [picked.id], "a script save dialog notes the chosen file, for carrying its videos");
  await h.invoke("write-file", picked.id, "first save");
  assert.deepEqual(h.landed, [picked.id], "the landed write is reported so main can carry the videos itself");
  h.recents.note(path.join(h.root, "opened-later.md"), "Later");
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[0].defaultPath, savedFolder);
  const otherFolder = path.join(h.root, "other scripts");
  fs.mkdirSync(otherFolder);
  h.answers.push(path.join(otherFolder, "other.SPLITPAGE"));
  const other = await h.invoke("save-file-dialog", { suggestedName: "other.splitpage" });
  assert.equal(h.noted.length, 1, "a dialog not marked as a script save notes nothing");
  await h.invoke("write-file", other.id, "Save As");
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[1].defaultPath, otherFolder);
});

test("a missing saved folder falls back to recents, then Documents if that folder is missing too", async (t) => {
  const h = harness(t);
  const recentFolder = path.join(h.root, "recent");
  fs.mkdirSync(recentFolder);
  h.recents.note(path.join(recentFolder, "script.splitpage"), "Recent");
  await h.store.write((state) => ({ ...state, lastSavedFolder: path.join(h.root, "deleted") }));
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[0].defaultPath, recentFolder);
  fs.rmdirSync(recentFolder);
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[1].defaultPath, h.documents);
});

test("a file at the remembered folder path is not used as a directory", async (t) => {
  const h = harness(t);
  const file = path.join(h.root, "not-a-folder");
  fs.writeFileSync(file, "file");
  await h.store.write((state) => ({ ...state, lastSavedFolder: file }));
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[0].defaultPath, h.documents);
});

for (const recentAvailable of [true, false]) {
  test(`Open bounds each unavailable folder probe and falls back to ${recentAvailable ? "recents" : "Documents"}`, async (t) => {
    const h = harness(t, { lastSavedFolder: "\\\\offline\\scripts" });
    const recentFolder = path.join(h.root, "recent");
    h.recents.note(path.join(recentFolder, "script.splitpage"), "Recent");
    t.mock.method(fs.promises, "stat", (folder) => {
      if (recentAvailable && folder === recentFolder) return Promise.resolve({ isDirectory: () => true });
      return new Promise(() => {});
    });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const opening = h.invoke("open-file-dialog");
    t.mock.timers.tick(999);
    await new Promise(setImmediate);
    assert.equal(h.opened.length, 0);
    t.mock.timers.tick(1);
    await new Promise(setImmediate);
    if (!recentAvailable) {
      assert.equal(h.opened.length, 0);
      t.mock.timers.tick(999);
      await new Promise(setImmediate);
      assert.equal(h.opened.length, 0);
      t.mock.timers.tick(1);
      await new Promise(setImmediate);
    }
    assert.equal(h.opened.length, 1);
    assert.equal(h.opened[0].defaultPath, recentAvailable ? recentFolder : h.documents);
    assert.equal(await opening, null);
  });
}

test("cancelled, unwritten and failed saves leave the saved folder unchanged and preserve Save dialog options", async (t) => {
  const h = harness(t, { lastSavedFolder: os.tmpdir() });
  const options = { suggestedName: "script.splitpage", filters: [{ name: "Script", extensions: ["splitpage"] }] };
  assert.equal(await h.invoke("save-file-dialog", options), null);
  assert.deepEqual(h.savedDialogs[0], { defaultPath: options.suggestedName, filters: options.filters });
  h.answers.push(path.join(h.root, "unwritten.splitpage"));
  await h.invoke("save-file-dialog", options);
  h.answers.push(path.join(h.root, "missing", "failed.splitpage"));
  const failed = await h.invoke("save-file-dialog", options);
  await assert.rejects(h.invoke("write-file", failed.id, "failed"), { code: "ENOENT" });
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[0].defaultPath, os.tmpdir());
});

for (const extension of ["csv", "docx", "txt", "html", "htm", "md", "pdf"]) {
  test(`exporting ${extension} through a Save dialog does not replace the saved script folder`, async (t) => {
    const h = harness(t, { lastSavedFolder: os.tmpdir() });
    h.answers.push(path.join(h.root, "export." + extension));
    const picked = await h.invoke("save-file-dialog", { suggestedName: "export." + extension });
    await h.invoke("write-file", picked.id, "export");
    await h.invoke("open-file-dialog");
    assert.equal(h.opened[0].defaultPath, os.tmpdir());
  });
}

test("autosaving an opened script does not replace the saved script folder", async (t) => {
  const h = harness(t, { lastSavedFolder: os.tmpdir() });
  const id = h.fileIds.register(path.join(h.root, "opened.splitpage"));
  await h.invoke("write-file", id, "autosave");
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[0].defaultPath, os.tmpdir());
});

test("autosaving an earlier Save dialog's file does not replace a later Save As folder", async (t) => {
  const h = harness(t);
  const laterFolder = path.join(h.root, "later");
  fs.mkdirSync(laterFolder);
  h.answers.push(path.join(h.root, "first.splitpage"), path.join(laterFolder, "later.splitpage"));
  const first = await h.invoke("save-file-dialog", { suggestedName: "first.splitpage" });
  await h.invoke("write-file", first.id, "first save");
  const later = await h.invoke("save-file-dialog", { suggestedName: "later.splitpage" });
  await h.invoke("write-file", later.id, "Save As");
  await h.invoke("write-file", first.id, "autosave of the first script");
  await h.invoke("open-file-dialog");
  assert.equal(h.opened[0].defaultPath, laterFolder);
});

test("a dropped script is granted a file id only for an existing script file asked about from a tab", async (t) => {
  const h = harness(t);
  const tab = { id: "A" };
  for (const name of ["Script.splitpage", "Notes.markdown", "program.exe"]) fs.writeFileSync(path.join(h.root, name), "x");
  fs.mkdirSync(path.join(h.root, "Folder.md"));
  for (const name of ["Script.splitpage", "Notes.markdown"]) {
    const granted = await h.from(tab, "dropped-script", path.join(h.root, name));
    assert.equal(granted.name, name);
    assert.equal(h.fileIds.pathOf(granted.id), path.join(h.root, name));
  }
  for (const refused of ["program.exe", "Missing.md", "Folder.md"]) {
    assert.equal(await h.from(tab, "dropped-script", path.join(h.root, refused)), null, refused);
  }
  assert.equal(await h.from(tab, "dropped-script", "Script.splitpage"), null, "a relative path");
  assert.equal(await h.invoke("dropped-script", path.join(h.root, "Script.splitpage")), null, "no tab");
});

test("a Save dialog asked to start beside an open file opens in its folder, and otherwise is left as asked", async (t) => {
  const h = harness(t);
  const folder = path.join(h.root, "scripts");
  fs.mkdirSync(folder);
  const besideId = h.fileIds.register(path.join(folder, "01 Demo.splitpage"));
  await h.invoke("save-file-dialog", { suggestedName: "01 Demo copy.splitpage", besideId });
  assert.equal(h.savedDialogs[0].defaultPath, path.join(folder, "01 Demo copy.splitpage"));
  await h.invoke("save-file-dialog", { suggestedName: path.join("..", "elsewhere", "x.md"), besideId });
  assert.equal(h.savedDialogs[1].defaultPath, path.join(folder, "x.md"), "only the name is taken from the page");
  await h.invoke("save-file-dialog", { suggestedName: "x.md", besideId: "unknown" });
  assert.equal(h.savedDialogs[2].defaultPath, "x.md");
  await h.invoke("save-file-dialog", { suggestedName: "x.md", besideId: h.fileIds.register(path.join(h.root, "gone", "a.md")) });
  assert.equal(h.savedDialogs[3].defaultPath, "x.md", "a folder that is gone is not named");
});

test("stat answers a file's time and size, nothing only for a file that does not exist, and rejects any other failure", async (t) => {
  const h = harness(t);
  const file = path.join(h.root, "Script.splitpage");
  fs.writeFileSync(file, "abc");
  const id = h.fileIds.register(file);
  assert.equal((await h.invoke("stat-file", id)).size, 3);
  assert.equal(await h.invoke("stat-file", h.fileIds.register(path.join(h.root, "Missing.splitpage"))), null);
  t.mock.method(fs.promises, "stat", async () => { throw Object.assign(new Error("EIO: i/o error, stat"), { code: "EIO" }); });
  await assert.rejects(h.invoke("stat-file", id), /EIO/);
});

test("two file ids name the same file when main registered the same path for both, and an unknown id names none", async (t) => {
  const h = harness(t);
  const file = path.join(h.root, "Script.splitpage");
  const first = h.fileIds.register(file);
  const again = h.fileIds.register(path.join(h.root, ".", "Script.splitpage"));
  const other = h.fileIds.register(path.join(h.root, "Other.splitpage"));
  assert.notEqual(first, again, "each registration mints its own id");
  assert.equal(await h.invoke("same-file", first, again), true);
  assert.equal(await h.invoke("same-file", first, other), false);
  assert.equal(await h.invoke("same-file", first, "unknown"), false);
  assert.equal(await h.invoke("same-file", "unknown", "unknown"), false);
});

test("two file ids name the same file when one path reaches it through a folder link", async (t) => {
  const h = harness(t);
  const real = path.join(h.root, "Real");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "Script.splitpage"), "abc");
  fs.writeFileSync(path.join(real, "Other.splitpage"), "abc");
  const linked = path.join(h.root, "Linked");
  fs.symlinkSync(real, linked, "junction");
  const direct = h.fileIds.register(path.join(real, "Script.splitpage"));
  assert.equal(await h.invoke("same-file", direct, h.fileIds.register(path.join(linked, "Script.splitpage"))), true);
  assert.equal(await h.invoke("same-file", h.fileIds.register(path.join(linked, "Script.splitpage")), direct), true);
  assert.equal(await h.invoke("same-file", direct, h.fileIds.register(path.join(linked, "Other.splitpage"))), false);
});

test("a tab cannot pick a file another tab picked for a save that has not landed, and can pick another file", async (t) => {
  const h = harness(t);
  const first = { id: "A" };
  const second = { id: "B" };
  const file = path.join(h.root, "Script.md");
  h.answers.push(file);
  assert.equal((await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true })).name, "Script.md");
  h.answers.push(file);
  assert.equal(await h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true }), null, "the second pick is refused");
  assert.equal(h.warnings.length, 1, "with one notice");
  assert.equal(h.warnings[0].message, "Script.md is being saved from another tab.");
  assert.match(h.warnings[0].detail, /has not finished/);
  assert.match(h.warnings[0].detail, /different name/);
  h.answers.push(file);
  assert.equal(await h.from(second, "save-file-dialog", { suggestedName: "Script.docx" }), null, "an export cannot pick it either");
  h.answers.push(path.join(h.root, "Other.md"));
  assert.equal((await h.from(second, "save-file-dialog", { suggestedName: "Other.md", script: true })).name, "Other.md", "another file can be picked");
  h.answers.push(file);
  assert.ok(await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true }), "the tab that picked it can pick it again");
  assert.equal(h.warnings.length, 2);
});

test("a picked file is free again once its tab says the save settled, and another tab's word does not free it", async (t) => {
  const h = harness(t);
  const first = { id: "A" };
  const second = { id: "B" };
  const file = path.join(h.root, "Script.md");
  h.answers.push(file);
  const picked = await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true });
  h.from(second, "release-save-pick", picked.id);
  h.answers.push(file);
  assert.equal(await h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true }), null);
  h.from(first, "release-save-pick", picked.id);
  h.answers.push(file);
  assert.ok(await h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true }));
});

test("a script save's landed write does not by itself free its pick, so the file stays held until the tab has taken it as its home", async (t) => {
  const h = harness(t);
  const first = { id: "A" };
  const second = { id: "B" };
  const file = path.join(h.root, "Script.md");
  h.answers.push(file);
  const picked = await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true });
  await h.from(first, "write-file", picked.id, "first save");
  h.answers.push(file);
  assert.equal(await h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true }), null);
});

test("a pick still being checked when the first tab's save lands is refused because the file is open there", async (t) => {
  const h = harness(t);
  const first = { id: "A" };
  const second = { id: "B" };
  const file = path.join(h.root, "Script.md");
  h.answers.push(file);
  const picked = await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true });
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.mock.method(fs.promises, "realpath", async (p) => { checking.resolve(); await resume.promise; return p; });
  h.answers.push(file);
  const secondPick = h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true });
  await checking.promise;
  h.tabs.set(first.id, first);
  h.pathToTabId.set(pathKey(file), first.id);
  h.from(first, "release-save-pick", picked.id);
  resume.resolve();
  assert.equal(await secondPick, null);
  assert.equal(h.warnings.at(-1).message, "Script.md is already open in another tab.");
  h.pathToTabId.clear();
  h.answers.push(file);
  assert.ok(await h.from({ id: "C" }, "save-file-dialog", { suggestedName: "Script.md", script: true }), "the refused pick holds nothing");
});

test("a pick still being checked when a displaced first save lands is refused, though that save leaves the file open nowhere", async (t) => {
  const h = harness(t);
  const first = { id: "A" };
  const second = { id: "B" };
  const file = path.join(h.root, "Script.md");
  h.answers.push(file);
  const picked = await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true });
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.mock.method(fs.promises, "realpath", async (p) => { checking.resolve(); await resume.promise; return p; });
  h.answers.push(file);
  const secondPick = h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true });
  await checking.promise;
  await h.from(first, "write-file", picked.id, "the displaced script");
  h.from(first, "release-save-pick", picked.id);
  resume.resolve();
  assert.equal(await secondPick, null);
  assert.equal(h.warnings.length, 1);
  assert.equal(h.warnings[0].message, "Script.md is being saved from another tab.");
  assert.equal(fs.readFileSync(file, "utf8"), "the displaced script");
});

for (const [settles, arrange, check] of [
  ["lands", () => {}, async (writing) => assert.equal((await writing).size, 5)],
  ["fails", (t) => t.mock.method(fs.promises, "rename", async () => { throw new Error("disk full"); }), (writing) => assert.rejects(writing, /disk full/)],
  ["is refused over its clips", (t, h) => { h.prepared.refused = { reason: "missing" }; }, async (writing) => assert.deepEqual((await writing).bundleRefused, { reason: "missing" })]
]) {
  test("a file whose tab goes while main writes it stays held until the write " + settles, async (t) => {
    const h = harness(t);
    const first = { id: "A" };
    const second = { id: "B" };
    const file = path.join(h.root, "Script.md");
    h.answers.push(file);
    const picked = await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true });
    const gate = Promise.withResolvers();
    h.prepared.gate = gate.promise;
    arrange(t, h);
    const writing = h.from(first, "write-file", picked.id, "first");
    writing.catch(() => {});
    h.savePicks.forgetTab(first.id);
    h.answers.push(file);
    assert.equal(await h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true }), null, "the write is still running");
    assert.equal(h.warnings.at(-1).message, "Script.md is being saved from another tab.");
    gate.resolve();
    await check(writing);
    h.answers.push(file);
    assert.ok(await h.from(second, "save-file-dialog", { suggestedName: "Script.md", script: true }), "the settled write frees the file");
  });
}

for (const openThroughLink of [false, true]) {
  test(`a Save dialog refuses a file another tab has open when ${openThroughLink ? "that tab" : "the dialog"} reached it through a folder link`, async (t) => {
    const h = harness(t);
    const real = path.join(h.root, "Real");
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, "Script.md"), "open");
    fs.writeFileSync(path.join(real, "Other.md"), "free");
    const linked = path.join(h.root, "Linked");
    fs.symlinkSync(real, linked, "junction");
    const [open, picked] = openThroughLink ? [linked, real] : [real, linked];
    const first = { id: "A" };
    h.answers.push(path.join(open, "Script.md"));
    const own = await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true });
    await h.from(first, "write-file", own.id, "saved");
    h.onFile(first, path.join(open, "Script.md"));
    h.from(first, "release-save-pick", own.id);
    h.answers.push(path.join(picked, "Script.md"));
    assert.equal(await h.from({ id: "B" }, "save-file-dialog", { suggestedName: "Script.md", script: true }), null);
    assert.deepEqual(h.warnings.map((w) => w.message), ["Script.md is already open in another tab."]);
    h.answers.push(path.join(picked, "Script.md"));
    assert.ok(await h.from(first, "save-file-dialog", { suggestedName: "Script.md", script: true }), "the tab that has it open can pick it either way");
    h.answers.push(path.join(picked, "Other.md"));
    assert.ok(await h.from({ id: "B" }, "save-file-dialog", { suggestedName: "Other.md", script: true }), "another file in the folder is free");
  });
}

test("a save that replaces a link leaves the file the link led to open to other tabs", async (t) => {
  const h = harness(t);
  const link = path.join(h.root, "Link.md");
  const target = path.join(h.root, "Target.md");
  fs.writeFileSync(target, "target");
  fs.writeFileSync(link, "link");
  let linked = true;
  t.mock.method(fs.promises, "realpath", async (p) => linked && p === link ? target : p);
  const first = { id: "A" };
  h.answers.push(link);
  const picked = await h.from(first, "save-file-dialog", { suggestedName: "Link.md", script: true });
  h.onFile(first, link);
  assert.equal(h.tabOnFile(target), first, "setup: the link leads to the other file");
  t.mock.method(fs.promises, "rename", async (from, to) => { fs.renameSync(from, to); linked = false; });
  await h.from(first, "write-file", picked.id, "saved over the link");
  assert.equal(h.tabOnFile(target), undefined);
  assert.equal(h.tabOnFile(link), first);
});

for (const [settles, arrange, check] of [
  ["lands", () => {}, async (writing) => assert.equal((await writing).size, 5)],
  ["fails", (t) => t.mock.method(fs.promises, "rename", async () => { throw new Error("disk full"); }), (writing) => assert.rejects(writing, /disk full/)]
]) {
  test("a file a tab saves in place stays held after the tab opens another script, until the save lets it go or its page goes and the write " + settles, async (t) => {
    const h = harness(t);
    const first = { id: "A" };
    const second = { id: "B" };
    const file = path.join(h.root, "Script.md");
    fs.writeFileSync(file, "before");
    const id = h.fileIds.register(file);
    const pick = async (tab) => {
      h.answers.push(file);
      return h.from(tab, "save-file-dialog", { suggestedName: "Script.md", script: true });
    };
    h.onFile(first, file);
    h.from(first, "hold-save-file", id);
    h.onFile(first, path.join(h.root, "Next.md"));
    assert.equal(await pick(second), null, "the save has not reached the disk yet");
    assert.equal(h.warnings.at(-1).message, "Script.md is being saved from another tab.");
    const gate = Promise.withResolvers();
    h.prepared.gate = gate.promise;
    arrange(t, h);
    const writing = h.from(first, "write-file", id, "first");
    writing.catch(() => {});
    h.savePicks.forgetTab(first.id);
    assert.equal(await pick(second), null, "the write is still running");
    gate.resolve();
    await check(writing);
    t.mock.restoreAll();
    assert.ok(await pick(second), "the settled write frees the file");
    h.savePicks.forgetTab(second.id);
    h.from(second, "hold-save-file", id);
    h.from(second, "release-save-pick", id);
    assert.ok(await pick(first), "and a save that says it settled frees it too");
  });
}

test("holding an unknown file, or from a page that has no tab, holds nothing", async (t) => {
  const h = harness(t);
  const file = path.join(h.root, "Script.md");
  h.from({ id: "A" }, "hold-save-file", "unknown");
  h.invoke("hold-save-file", h.fileIds.register(file));
  h.answers.push(file);
  assert.ok(await h.from({ id: "B" }, "save-file-dialog", { suggestedName: "Script.md", script: true }));
});

test("data main cannot write frees the file of a tab that is gone", async (t) => {
  const h = harness(t);
  const file = path.join(h.root, "Script.md");
  h.answers.push(file);
  const picked = await h.from({ id: "A" }, "save-file-dialog", { suggestedName: "Script.md", script: true });
  const writing = h.from({ id: "A" }, "write-file", picked.id, 7);
  h.savePicks.forgetTab("A");
  await assert.rejects(writing, /unsupported data type/);
  h.answers.push(file);
  assert.ok(await h.from({ id: "B" }, "save-file-dialog", { suggestedName: "Script.md", script: true }));
});

test("an export cannot replace the file open in the asking tab, and Save and Save As still can", async (t) => {
  const h = harness(t);
  for (const name of ["alpha.md", "alpha.splitpage"]) {
    const file = path.join(h.root, name);
    fs.writeFileSync(file, "the script");
    const tab = { id: "tab-" + name };
    h.onFile(tab, file);
    h.warnings.length = 0;
    h.answers.push(file);
    assert.equal(await h.from(tab, "save-file-dialog", { suggestedName: name }), null);
    assert.equal(h.warnings[0].message, `${name} is the file open in this tab.`);
    assert.equal(fs.readFileSync(file, "utf8"), "the script");
    h.answers.push(file);
    const own = await h.from(tab, "save-file-dialog", { suggestedName: name, script: true });
    assert.equal(own?.name, name);
    h.answers.push(path.join(h.root, "copy of " + name));
    assert.equal((await h.from(tab, "save-file-dialog", { suggestedName: name }))?.name, "copy of " + name);
  }
});
