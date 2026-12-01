import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createShellIpc } = require("../ipc-shell.ts");

function shellIpc({ script, testMode = false, pickLocalAsset = async () => null, pathStyle } = {}) {
  const handlers = new Map();
  const testPathReveals = [];
  const revealed = [];
  const opened = [];
  const tab = { source: script ? { kind: "file", absPath: script } : { kind: "blank" } };
  const event = {};
  const { registerShellIpc } = createShellIpc({
    tabOf: () => tab,
    shell: {
      showItemInFolder: (target) => { revealed.push(target); },
      openPath: (target) => { opened.push(target); return Promise.resolve(""); }
    },
    pickLocalAsset, testMode, testPathReveals
  }, pathStyle);
  registerShellIpc({ ipcHandle: (name, handler) => { handlers.set(name, handler); }, ipcOn() {}, ipcOnSync() {} });
  return {
    reveal: (target) => handlers.get("splitpage:reveal-path")(event, target),
    pick: () => handlers.get("splitpage:pick-asset-path")(event),
    tab, event, revealed, opened, testPathReveals
  };
}

async function assets(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "splitpage-reveal-path-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, "post");
  const script = path.join(project, "episode.splitpage");
  const gfx = path.join(project, "edit", "gfx");
  const file = path.join(gfx, "title-card.mogrt");
  const executable = path.join(gfx, "tool.exe");
  const directory = path.join(gfx, "Example.app");
  const outside = path.join(root, "post-archive", "score.wav");
  await fs.mkdir(directory, { recursive: true });
  await fs.mkdir(path.dirname(outside));
  await Promise.all([script, file, executable, outside].map((target) => fs.writeFile(target, "")));
  return { root, script, gfx, file, executable, directory, outside };
}

test("an absolute executable path is revealed without launching it", async (t) => {
  const { executable } = await assets(t);
  const ipc = shellIpc();
  assert.deepEqual(await ipc.reveal(executable), { ok: true });
  assert.deepEqual(ipc.revealed, [await fs.realpath(executable)]);
  assert.deepEqual(ipc.opened, []);
});

test("a relative asset path resolves against the current saved script", async (t) => {
  const { script, file } = await assets(t);
  const ipc = shellIpc({ script });
  assert.deepEqual(await ipc.reveal("edit/gfx/title-card.mogrt"), { ok: true });
  assert.deepEqual(ipc.revealed, [await fs.realpath(file)]);
  assert.deepEqual(ipc.opened, []);
});

test("a linked directory resolves to the real asset path before reveal", async (t) => {
  const { root, gfx, file } = await assets(t);
  const alias = path.join(root, "alias");
  await fs.symlink(gfx, alias, "junction");
  const ipc = shellIpc();
  assert.deepEqual(await ipc.reveal(path.join(alias, path.basename(file))), { ok: true });
  assert.deepEqual(ipc.revealed, [await fs.realpath(file)]);
  assert.deepEqual(ipc.opened, []);
});

test("a directory path is selected in the file manager, including app packages", async (t) => {
  const { script, gfx, directory } = await assets(t);
  const ipc = shellIpc({ script });
  assert.deepEqual(await ipc.reveal("edit/gfx/"), { ok: true });
  assert.deepEqual(await ipc.reveal(directory), { ok: true });
  assert.deepEqual(ipc.revealed, [await fs.realpath(gfx), await fs.realpath(directory)]);
  assert.deepEqual(ipc.opened, []);
});

test("refused paths never reach the shell", async (t) => {
  const { script, file } = await assets(t);
  const ipc = shellIpc({ script });
  for (const target of [
    null, false, 42, { path: file }, "", "   ", "edit/gfx/\ttitle-card.mogrt", "bad\u007fname",
    "\\\\server\\share\\sound.wav", "//server/share/sound.wav", "/\\server/share/sound.wav",
    "\\\\?\\C:\\sound.wav", "\\\\.\\C:\\sound.wav", "//?/C:/sound.wav"
  ]) {
    assert.deepEqual(await ipc.reveal(target), { ok: false, code: "REFUSED" }, JSON.stringify(target));
  }
  assert.deepEqual(ipc.revealed, []);
  assert.deepEqual(ipc.opened, []);
});

test("Windows rejects drive-relative paths, alternate data streams, and URL-like input", async () => {
  const ipc = shellIpc({ script: "C:\\post\\episode.splitpage", pathStyle: "win32" });
  for (const target of ["C:sound.wav", "C:\\post\\sound.wav:alternate", "edit/sound.wav:alternate", "file:///sound.wav"]) {
    assert.deepEqual(await ipc.reveal(target), { ok: false, code: "REFUSED" }, target);
  }
  assert.deepEqual(ipc.revealed, []);
  assert.deepEqual(ipc.opened, []);
});

test("a mapped drive can reveal its resolved share while direct share input is refused", async (t) => {
  const mapped = "Z:\\clips\\sound.wav";
  const resolved = "\\\\server\\share\\clips\\sound.wav";
  const realpath = t.mock.method(fs, "realpath", async (target) => {
    assert.equal(target, mapped);
    return resolved;
  });
  t.mock.method(fs, "stat", async (target) => {
    assert.equal(target, resolved);
    return { isFile: () => true, isDirectory: () => false };
  });
  const ipc = shellIpc({ pathStyle: "win32", pickLocalAsset: async () => mapped });
  assert.equal(await ipc.pick(), mapped);
  assert.deepEqual(await ipc.reveal(mapped), { ok: true });
  assert.deepEqual(await ipc.reveal(resolved), { ok: false, code: "REFUSED" });
  assert.equal(realpath.mock.callCount(), 1);
  assert.deepEqual(ipc.revealed, [resolved]);
  assert.deepEqual(ipc.opened, []);
});

test("POSIX preserves a timecode colon when picking and revealing an asset", async (t) => {
  const script = "/post/episode.splitpage";
  const file = "/post/edit/take 10:30.wav";
  t.mock.method(fs, "realpath", async (target) => {
    assert.equal(target, file);
    return file;
  });
  t.mock.method(fs, "stat", async (target) => {
    assert.equal(target, file);
    return { isFile: () => true, isDirectory: () => false };
  });
  const ipc = shellIpc({ script, pathStyle: "posix", pickLocalAsset: async () => file });
  const picked = await ipc.pick();
  assert.equal(picked, "edit/take 10:30.wav");
  assert.deepEqual(await ipc.reveal(picked), { ok: true });
  assert.deepEqual(ipc.revealed, [file]);
  assert.deepEqual(ipc.opened, []);
});

test("the resolved target still rejects control characters and special file types", async (t) => {
  const resolved = ["/post/bad\u007fname.wav", "/dev/null"];
  t.mock.method(fs, "realpath", async () => resolved.shift());
  const stat = t.mock.method(fs, "stat", async (target) => {
    assert.equal(target, "/dev/null");
    return { isFile: () => false, isDirectory: () => false };
  });
  const ipc = shellIpc({ pathStyle: "posix" });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await ipc.reveal("/post/link.wav"), { ok: false, code: "REFUSED" });
  }
  assert.equal(stat.mock.callCount(), 1);
  assert.deepEqual(ipc.revealed, []);
  assert.deepEqual(ipc.opened, []);
});

test("relative paths require a saved script and missing paths return GONE", async (t) => {
  const { script, file } = await assets(t);
  const unsaved = shellIpc();
  assert.deepEqual(await unsaved.reveal("edit/gfx/title-card.mogrt"), { ok: false, code: "REFUSED" });
  const saved = shellIpc({ script });
  assert.deepEqual(await saved.reveal("edit/gfx/missing.wav"), { ok: false, code: "GONE" });
  assert.deepEqual(await saved.reveal(path.join(file, "missing.wav")), { ok: false, code: "GONE" });
  assert.deepEqual(unsaved.revealed, []);
  assert.deepEqual(saved.revealed, []);
});

test("test mode records the real path and kind without calling the shell", async (t) => {
  const { directory, file } = await assets(t);
  const ipc = shellIpc({ testMode: true });
  assert.deepEqual(await ipc.reveal(directory), { ok: true });
  assert.deepEqual(await ipc.reveal(file), { ok: true });
  assert.deepEqual(ipc.testPathReveals, [
    { path: await fs.realpath(directory), kind: "dir" },
    { path: await fs.realpath(file), kind: "file" }
  ]);
  assert.deepEqual(ipc.revealed, []);
  assert.deepEqual(ipc.opened, []);
});

test("the picker returns forward-slash relative paths inside the script directory", async (t) => {
  const { script, file } = await assets(t);
  const dotted = path.join(path.dirname(script), "..sound.wav");
  await fs.writeFile(dotted, "");
  const picked = [file, dotted];
  const ipc = shellIpc({ script, pickLocalAsset: async (event) => {
    assert.equal(event, ipc.event);
    return picked.shift();
  } });
  assert.equal(await ipc.pick(), "edit/gfx/title-card.mogrt");
  assert.equal(await ipc.pick(), "..sound.wav");
});

test("the picker preserves absolute paths outside the script directory or with an unsaved script", async (t) => {
  const { script, outside, file } = await assets(t);
  assert.equal(await shellIpc({ script, pickLocalAsset: async () => outside }).pick(), outside);
  assert.equal(await shellIpc({ pickLocalAsset: async () => file }).pick(), file);
});

test("the Windows picker keeps the absolute path when the script and asset are on different drives", async () => {
  const script = "C:\\post\\episode.splitpage";
  const file = "Z:\\post\\edit\\sound.wav";
  const ipc = shellIpc({ script, pathStyle: "win32", pickLocalAsset: async () => file });
  assert.equal(await ipc.pick(), file);
});

test("the picker returns null on cancellation, unsafe selection or a changed script", async (t) => {
  const { script, file } = await assets(t);
  assert.equal(await shellIpc({ script }).pick(), null);
  assert.equal(await shellIpc({ script, pickLocalAsset: async () => "//server/share/sound.wav" }).pick(), null);
  const ipc = shellIpc({ script, pickLocalAsset: async () => {
    ipc.tab.source = { kind: "blank" };
    return file;
  } });
  assert.equal(await ipc.pick(), null);
});
