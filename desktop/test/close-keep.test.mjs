import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { desktopHandoffHref, isDesktopHandoffArgument, readDesktopHandoff } from "../../shared/shared-script.ts";
import { cleanUp, trySymlink, NO_SYMLINKS } from "./support.mjs";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { checkFileGone, copyKept, holdKeep, releaseKeep, runCloseCheck } = require(path.join(here, "..", "close-keep.ts"));
const { createCloseQuit } = require(path.join(here, "..", "close-quit.ts"));
const { filesLanding, writeFileEntry } = require(path.join(here, "..", "file-service.ts"));
const { openWhileQuitting, installWhileQuitting } = require(path.join(here, "..", "update-release.ts"));

cleanUp(() => fs.rmSync(dir, { recursive: true, force: true }));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-close-keep-"));
const file = path.join(dir, "script.splitpage");
fs.writeFileSync(file, "{}", "utf8");
const stat = (p) => fs.promises.stat(p);

test("cancelling a close after a failed shared flush leaves the next successful close clean", async () => {
  const tab = { id: "shared", windowId: "window", source: { kind: "shared" }, sharedAttached: true, dirty: false };
  const window = { tabIds: [tab.id, "other"], win: { isDestroyed: () => false } };
  let flushes = 0, prompts = 0;
  const destroyed = [];
  const { requestCloseTab } = createCloseQuit({
    tabs: new Map([[tab.id, tab]]),
    windowsById: new Map([[tab.windowId, window]]),
    tabHasFile: () => false,
    tabIsUnsaved: tab => tab?.dirty,
    requestDraftFlush: async () => ({ ok: ++flushes > 1 }),
    consumeTestDialogAnswer: () => { prompts++; return "cancel"; },
    destroyTabView: id => { destroyed.push(id); }
  });
  requestCloseTab(tab.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts, 1);
  assert.equal(tab.dirty, false);
  assert.deepEqual(destroyed, []);
  requestCloseTab(tab.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(flushes, 2);
  assert.equal(prompts, 1);
  assert.deepEqual(destroyed, [tab.id]);
});

test("quit flushes shared tabs without a file copy in parallel", async () => {
  const ids = ["first", "second", "with-file"];
  const tabs = new Map(ids.map(id => [id, { id, windowId: "window", source: { kind: "shared" }, sharedAttached: true }]));
  const window = { tabIds: ids, win: { isDestroyed: () => false } };
  const app = new EventEmitter();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const calls = [];
  let exited = false;
  app.quit = () => {
    let prevented = false;
    app.emit("before-quit", { preventDefault() { prevented = true; } });
    exited = !prevented;
  };
  createCloseQuit({
    app, tabs, windowsById: new Map([["window", window]]), liveWindows: () => [window],
    tabHasFile: () => false, tabIsUnsaved: () => false, bundleCopies: () => undefined,
    hasSharedFileCopy: tab => tab.id === "with-file",
    async requestDraftFlush(tab, _budget, _keep, mode) {
      calls.push([tab.id, mode]);
      if (tab.id === "first") await first.promise;
      if (tab.id === "second") await second.promise;
      return { ok: true };
    }
  }).registerQuitHandlers();
  app.quit();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [["first", undefined], ["second", undefined]]);
  first.resolve();
  second.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ["with-file", "check"]);
  assert.equal(exited, true);
});

for (const problem of ["changed", "unavailable", "missing"]) {
  for (const choice of ["retry", "new", "continue", "cancel"]) {
    test(`quit waits for the ${choice} choice when a file copy is ${problem}`, async () => {
      const tab = { id: "shared", windowId: "window", source: { kind: "shared" }, sharedAttached: true, dirty: false };
      const window = { tabIds: [tab.id], win: { isDestroyed: () => false } };
      const tabs = new Map([[tab.id, tab]]);
      const app = new EventEmitter();
      const attempts = [];
      let asked = 0, exited = false;
      app.quit = () => {
        let prevented = false;
        app.emit("before-quit", { preventDefault() { prevented = true; } });
        exited = !prevented;
      };
      const closes = createCloseQuit({
        app, tabs, windowsById: new Map([[tab.windowId, window]]), liveWindows: () => [window],
        tabHasFile: () => false, tabIsUnsaved: () => false, bundleCopies: () => undefined,
        hasSharedFileCopy: () => true,
        async requestDraftFlush(_tab, _budget, _keep, mode) {
          attempts.push(mode);
          return attempts.length === 1 ? { ok: true, fileCopyProblem: problem } : { ok: true };
        },
        async chooseSharedFileCopy(forTab, failed, verb) {
          assert.deepEqual([forTab, failed, verb, exited], [tab, problem, "Quit", false]);
          asked++;
          return choice;
        },
        draftsDiscardForUserDecision() { assert.fail("Quit discards shared work"); },
        draftsDiscardClean() { assert.fail("Quit discards the shared replica"); }
      });
      closes.registerQuitHandlers();
      app.quit();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(asked, 1);
      assert.equal(exited, choice !== "cancel");
      assert.deepEqual(attempts, choice === "retry" ? ["check", "check"] : choice === "new" ? ["check", "new"] : ["check"]);
      assert.equal(tabs.get(tab.id), tab);
    });
  }
}

function closingWithFileCopy(...fileTabs) {
  const tab = { id: "shared", windowId: "window", source: { kind: "shared" }, sharedAttached: true, dirty: false };
  const app = new EventEmitter();
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const window = { id: "window", tabIds: [tab, ...fileTabs].map(({ id }) => id), win };
  const flushes = [], asked = [], closed = [];
  const emit = (target, name) => {
    let prevented = false;
    target.emit(name, { preventDefault() { prevented = true; } });
    if (!prevented) closed.push(name);
  };
  app.quit = () => emit(app, "before-quit");
  win.close = () => emit(win, "close");
  const closes = createCloseQuit({
    app, tabs: new Map([tab, ...fileTabs].map((each) => [each.id, each])), windowsById: new Map([[tab.windowId, window]]), liveWindows: () => [window],
    tabHasFile: (each) => fileTabs.includes(each), tabIsUnsaved: () => false, bundleCopies: () => undefined, filesLanding,
    draftsDiscardClean() {},
    hasSharedFileCopy: () => true,
    requestDraftFlush() {
      const flush = Promise.withResolvers();
      flushes.push(() => flush.resolve({ ok: true, fileCopyProblem: "changed" }));
      return flush.promise;
    },
    async chooseSharedFileCopy(_tab, _problem, verb) { asked.push(verb); return "continue"; }
  });
  closes.registerQuitHandlers();
  closes.attachWindowClose(win, window);
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const answer = async (index) => { flushes[index](); await settle(); };
  return { app, win, window, asked, closed, settle, answer, callOffQuit: closes.callOffQuit };
}

test("a quit called off while the file copy is checked asks nothing and stays open", async () => {
  const w = closingWithFileCopy();
  w.app.quit();
  await w.settle();
  w.callOffQuit();
  await w.answer(0);
  assert.deepEqual([w.asked, w.closed], [[], []]);
});

test("a quit that follows a called-off one during the file copy check asks once", async () => {
  const w = closingWithFileCopy();
  w.app.quit();
  await w.settle();
  w.callOffQuit();
  w.app.quit();
  await w.settle();
  await w.answer(0);
  await w.answer(1);
  assert.deepEqual([w.asked, w.closed], [["Quit"], ["before-quit"]]);
});

test("quitting while a window close checks the file copy asks once, for the quit", async () => {
  const w = closingWithFileCopy();
  w.win.close();
  await w.settle();
  w.app.quit();
  await w.settle();
  await w.answer(0);
  assert.deepEqual([w.asked, w.window.closeKeepingDrafts], [[], false]);
  await w.answer(1);
  assert.deepEqual([w.asked, w.closed], [["Quit"], ["before-quit"]]);
});

test("a window close that a quit overtook stays off when that quit is called off during the file check", async () => {
  const w = closingWithFileCopy({ id: "file", windowId: "window", source: { kind: "file", absPath: "script.md" }, dirty: false });
  const realStat = fs.promises.stat;
  const drive = Promise.withResolvers();
  let checks = 0;
  fs.promises.stat = () => { checks++; return drive.promise; };
  try {
    w.win.close();
    await w.settle();
    w.app.quit();
    await w.settle();
    await w.answer(0);
    assert.equal(checks, 1, "setup: the window close waits for the file check");
    w.callOffQuit();
    drive.resolve({ isFile: () => true });
    await w.settle();
  } finally { fs.promises.stat = realStat; }
  assert.deepEqual([w.asked, w.closed, w.window.closeKeepingDrafts], [[], [], false]);
});

function quittingApp(install = () => {}, dependencies = {}) {
  const app = new EventEmitter();
  app.releaseSingleInstanceLock = () => {};
  const state = { quits: 0, exited: false, stopped: 0, installs: 0, markedClean: 0 };
  const waiters = [];
  let emitting = false;
  let draining = false;
  app.quit = () => {
    if (emitting || draining) return;
    state.quits++;
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    app.emit("before-quit", event);
    if (!prevented) {
      // why: Electron runs microtasks before it leaves will-quit, and ignores a quit asked for until then
      queueMicrotask(() => { draining = true; });
      setImmediate(() => { draining = false; });
      emitting = true;
      app.emit("will-quit", event);
      emitting = false;
    }
    state.exited = !prevented;
  };
  const closes = createCloseQuit({
    app, tabs: new Map(), windowsById: new Map(), liveWindows: () => [], bundleCopies: () => undefined, filesLanding,
    startInstallerNow(event, handover) { state.installs++; return install(app, event, handover) ?? { ok: true }; },
    draftStore: () => ({ markCleanExit() { state.markedClean++; } }),
    prompterShare: () => null, voiceHelper: () => ({ stopAll() { state.stopped++; } }),
    spawn(file, args, options) { waiters.push({ file, args, options }); return { on() {}, unref() {} }; },
    ...dependencies
  });
  closes.registerQuitHandlers();
  return { app, state, waiters, quitToInstall: closes.quitToInstall, onSecondInstance: closes.onSecondInstance };
}

function quittingWithUnsavedTab(...answers) {
  const tab = { id: "dirty", windowId: "window", source: { kind: "blank" }, dirty: true };
  const window = { tabIds: [tab.id], win: { isDestroyed: () => false } };
  return quittingApp(undefined, {
    tabs: new Map([[tab.id, tab]]), windowsById: new Map([[tab.windowId, window]]), liveWindows: () => [window],
    tabHasFile: () => false, tabIsUnsaved: tab => tab.dirty,
    consumeTestDialogAnswer: () => answers.shift(), draftsDiscardForUserDecision() {}
  });
}

test("Stay cancels the install immediately and an ordinary quit leaves the installer alone", async () => {
  const { app, state, quitToInstall } = quittingWithUnsavedTab("cancel", "confirm");
  let cancelled = 0;
  const { result } = heldTimers(() => quitToInstall(() => { cancelled++; }));
  assert.deepEqual(await Promise.race([result, new Promise(resolve => setImmediate(resolve, "pending"))]),
    { ok: false, error: "quit-cancelled" });
  assert.deepEqual([cancelled, state.exited, state.installs], [1, false, 0]);

  const quitting = new Promise(resolve => app.once("will-quit", resolve));
  app.quit();
  await quitting;
  assert.deepEqual([cancelled, state.exited, state.installs], [1, true, 0]);
});

test("overlapping install requests settle together on Stay and an immediate retry installs once", async () => {
  const { state, quitToInstall } = quittingWithUnsavedTab("cancel", "confirm");
  let cancelled = 0;
  const install = () => quitToInstall(() => { cancelled++; });
  const { waits, result } = heldTimers(() => Promise.all([install(), install()]));
  const cancellation = { ok: false, error: "quit-cancelled" };
  assert.deepEqual(await Promise.race([result, new Promise(resolve => setImmediate(resolve, "pending"))]),
    [cancellation, cancellation]);
  assert.deepEqual([cancelled, state.exited, state.installs], [2, false, 0]);

  const retry = install();
  for (const timer of waits) timer.fire();
  assert.deepEqual(await retry, { ok: true, quitting: true });
  assert.deepEqual([cancelled, state.exited, state.installs], [2, true, 1]);
});

function heldTimers(run) {
  const real = globalThis.setTimeout;
  const waits = [];
  globalThis.setTimeout = (fire, ms) => { waits.push({ fire, ms }); return 0; };
  try { return { waits, result: run() }; } finally { globalThis.setTimeout = real; }
}

function heldWrite(name) {
  const folder = fs.mkdtempSync(path.join(dir, "landing-"));
  const target = path.join(folder, name);
  fs.writeFileSync(target, "old", "utf8");
  const gate = Promise.withResolvers();
  const atRename = Promise.withResolvers();
  const io = { ...fs.promises, async rename(from, to) { atRename.resolve(); await gate.promise; return fs.promises.rename(from, to); } };
  return { folder, target, atRename: atRename.promise, release: gate, saved: writeFileEntry(target, Buffer.from("new"), io) };
}

test("quitting while a save is being written waits until the file has landed, and leaves no temp file", async () => {
  const { app, state } = quittingApp();
  const write = heldWrite("Doc.splitpage");
  await write.atRename;
  assert.equal(fs.readdirSync(write.folder).length, 2, "setup: the temp file is beside the script");
  app.quit();
  app.quit();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([state.quits, state.exited, state.stopped], [2, false, 0]);
  write.release.resolve();
  await write.saved;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([state.quits, state.exited, state.stopped], [3, true, 1]);
  assert.deepEqual(fs.readdirSync(write.folder), ["Doc.splitpage"]);
  assert.equal(fs.readFileSync(write.target, "utf8"), "new");
});

test("quitting after a save landed or failed goes straight through", async () => {
  const landed = heldWrite("Landed.splitpage");
  landed.release.resolve();
  await landed.saved;
  const failed = heldWrite("Failed.splitpage");
  await failed.atRename;
  failed.release.reject(new Error("the drive refused"));
  await assert.rejects(failed.saved, /refused/);
  const { app, state } = quittingApp();
  app.quit();
  assert.deepEqual([state.quits, state.exited, state.stopped], [1, true, 1]);
});

test("a write that never settles holds the quit for five seconds at most", async () => {
  const { app, state } = quittingApp();
  const write = heldWrite("Stuck.splitpage");
  await write.atRename;
  const { waits } = heldTimers(() => app.quit());
  assert.deepEqual(waits.map(wait => wait.ms), [5000]);
  assert.equal(state.exited, false);
  await new Promise(resolve => setImmediate(resolve));
  waits[0].fire();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([state.quits, state.exited, state.stopped], [2, true, 1]);
  write.release.resolve();
  await write.saved;
});

test("an update install waits for the file too, and is not called off after three seconds", async () => {
  const { state, quitToInstall } = quittingApp();
  const write = heldWrite("Update.splitpage");
  await write.atRename;
  let cancelled = 0;
  const { waits, result } = heldTimers(() => quitToInstall(() => { cancelled++; }));
  assert.deepEqual(waits.map(wait => wait.ms), [5000, 3000]);
  waits[1].fire();
  assert.deepEqual(waits.map(wait => wait.ms), [5000, 3000, 3000], "the check runs again later");
  assert.deepEqual([state.installs, state.exited, cancelled], [0, false, 0]);
  write.release.resolve();
  await write.saved;
  assert.deepEqual(await result, { ok: true, quitting: true });
  assert.deepEqual([state.installs, state.exited, cancelled], [1, true, 0]);
  assert.equal(fs.readFileSync(write.target, "utf8"), "new");
});

function openingInstaller(openPath, report = () => assert.fail("nothing to report")) {
  return quittingApp((app, event) =>
    openWhileQuitting(event, { app, shell: { openPath }, dialog: { showErrorBox: report } }, "installer.dmg"));
}

async function nextTasks() {
  for (let turn = 0; turn < 3; turn++) await new Promise(resolve => setImmediate(resolve));
}

test("opening the installer holds the quit until the system answers, and five seconds at most", async () => {
  for (const answers of [true, false]) {
    const { state, quitToInstall } = openingInstaller(() => answers ? Promise.resolve("") : new Promise(() => {}));
    const { waits, result } = heldTimers(() => quitToInstall(() => {}));
    assert.deepEqual(await result, { ok: true, quitting: true });
    assert.equal(state.exited, false, "setup: the quit is held");
    if (!answers) waits.find(wait => wait.ms === 5000).fire();
    await nextTasks();
    assert.deepEqual([state.installs, state.exited], [1, true]);
  }
});

test("an installer that fails to open at once is reported and the app still exits", async () => {
  const reports = [];
  const { state, quitToInstall } = openingInstaller(
    () => Promise.resolve("nothing can open it"), (title) => reports.push(title));
  await quitToInstall(() => {});
  await nextTasks();
  assert.deepEqual([reports.length, state.exited], [1, true]);
});

function appImageLayout() {
  const root = fs.mkdtempSync(path.join(dir, "image-"));
  const [home, mount, updates] = ["apps", "mount", "updates"].map((name) => path.join(root, name));
  for (const folder of [home, mount, updates]) fs.mkdirSync(folder);
  const image = path.join(home, "Splitpage.AppImage");
  const download = path.join(updates, "Splitpage-9.9.9.AppImage");
  const execPath = path.join(mount, "splitpage");
  fs.writeFileSync(image, "old", { mode: 0o755 });
  fs.writeFileSync(download, "new", { mode: 0o644 });
  fs.writeFileSync(execPath, "");
  return { home, mount, updates, image, download, execPath, env: { APPIMAGE: image, APPDIR: mount } };
}

const given = (args, key) => args.find((arg) => arg.startsWith(key + "=")).slice(key.length + 1);

// why: Windows has no /bin, so the programs the replace runs are stood in for unless a test asks for the real ones
const TOOLS = {
  "/bin/sh"([, script, prefix]) {
    if (!script.includes("/bin/rm")) return;
    for (const name of fs.readdirSync(path.dirname(prefix))) {
      if (name.startsWith(path.basename(prefix))) fs.rmSync(path.join(path.dirname(prefix), name), { force: true });
    }
  },
  "/bin/dd": (args) => fs.copyFileSync(given(args, "if"), given(args, "of"), fs.constants.COPYFILE_EXCL),
  "/bin/sha256sum": (args) => crypto.createHash("sha256").update(fs.readFileSync(args.at(-1))).digest("hex"),
  "/bin/chmod": ([mode, at]) => fs.chmodSync(at, parseInt(mode, 8)),
  "/bin/rm": ([, , at]) => fs.rmSync(at, { force: true })
};

function toolChild(run, args, { stuck = false } = {}) {
  const child = Object.assign(new EventEmitter(), {
    pid: 2, stdout: Object.assign(new EventEmitter(), { destroy() {} }),
    stderr: Object.assign(new EventEmitter(), { destroy() {} }), signals: [], unref() {},
    kill(signal) {
      child.signals.push(signal);
      if (!stuck) setImmediate(() => child.emit("close", null));
      return true;
    }
  });
  setImmediate(() => {
    let done;
    try { done = run(args); } catch (error) { child.stderr.emit("data", error.message); child.emit("close", 1); return; }
    if (done === "running") return;
    if (done) child.stdout.emit("data", done + "  file\0");
    child.emit("close", 0);
  });
  return child;
}

function startingInstaller(platform, { spawn: start, tools = {}, stuck, files = () => ({}), installer, arrange = () => {} } = {}) {
  const calls = [], boxes = [], relaunches = [], opened = [], ran = [];
  const lock = { held: true };
  const layout = platform === "linux" ? appImageLayout() : null;
  if (layout) arrange(layout);
  const downloaded = installer ?? layout?.download ?? "Splitpage.AppImage";
  const update = {
    path: downloaded,
    digest: layout && fs.existsSync(downloaded) ? TOOLS["/bin/sha256sum"]([downloaded]) : null,
    image: layout && { target: fs.realpathSync(layout.image), stat: fs.statSync(layout.image, { bigint: true }) }
  };
  let child;
  const system = {
    spawn(file, args, options) {
      if (file.startsWith("/bin/")) {
        if (tools === "real") return spawn(file, args, options);
        const tool = toolChild(tools[file] ?? TOOLS[file], args, { stuck });
        ran.push({ file, args, child: tool });
        return tool;
      }
      if (start) return start(file, args, options);
      calls.push(["spawn", file, args, options]);
      child = Object.assign(new EventEmitter(), { pid: 1, unref() {} });
      return child;
    },
    shell: { openPath: async () => "" },
    files: { ...fs.promises, ...(layout ? files(layout) : {}) },
    running: { env: layout?.env ?? {}, execPath: layout?.execPath ?? process.execPath },
    dialog: {
      showErrorBox: () => assert.fail("a box that blocks can hold the quit for ever"),
      showMessageBox: (options) => {
        const answer = Promise.withResolvers();
        boxes.push({ ...options, answer });
        return answer.promise;
      }
    }
  };
  const flow = quittingApp((app, event, handover) => {
    app.releaseSingleInstanceLock = () => { lock.held = false; calls.push(["release"]); };
    return installWhileQuitting(event, { ...system, app, handover }, update, platform);
  });
  flow.app.isPackaged = true;
  flow.app.relaunch = (options) => relaunches.push(options);
  flow.onSecondInstance((_event, argv) => opened.push(argv));
  const startedOrReported = () => until(() => child || boxes.length || calls.some(([what]) => what === "spawn"));
  return { ...flow, calls, boxes, relaunches, opened, ran, lock, layout, installer: downloaded, startedOrReported, child: () => child };
}

const unstartable = () => ({ pid: undefined, on() {}, unref() {} });
const spawns = (flow) => flow.calls.filter(([what]) => what === "spawn").map(([, file, args]) => [file, args]);
const ending = (file) => new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\n|$)");

const failures = [
  ["a Windows installer that cannot start", "win32", { spawn: unstartable }, () => {}, /could not be started/],
  ["a Linux update that cannot be run", "linux", {}, (flow) => flow.child()?.emit("error", new Error("spawn EACCES")), /spawn EACCES/],
  ["a Linux update that cannot be made executable", "linux",
    { tools: { "/bin/chmod": () => { throw new Error("Read-only file system"); } } }, () => {}, /Read-only file system/],
  ["a Linux update that is not a program", "linux", { spawn() { throw new Error("spawn ENOEXEC"); } }, () => {}, /ENOEXEC/]
];

async function reported(t, platform, system, fail) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flow = startingInstaller(platform, system);
  const result = await flow.quitToInstall(() => {});
  if (platform === "linux") await flow.startedOrReported();
  fail(flow);
  await until(() => flow.boxes.length);
  await nextTasks();
  return { flow, result };
}

for (const [what, platform, system, fail, failure] of failures) {
  test(what + " is reported, and no other copy can get the lock until the app has quit", async (t) => {
    const { flow } = await reported(t, platform, system, fail);
    assert.equal(flow.boxes.length, 1);
    assert.match(flow.boxes[0].message, /^Could not (start|install) the update$/);
    assert.match(flow.boxes[0].detail, failure);
    assert.match(flow.boxes[0].detail, /Splitpage(-9\.9\.9)?\.AppImage(\n|$)/);
    assert.deepEqual([flow.state.exited, flow.lock.held], [false, true], "the app stays until the report is read");
    flow.boxes[0].answer.resolve({ response: 0 });
    await nextTasks();
    assert.deepEqual([flow.state.exited, flow.lock.held], [true, true]);
    assert.deepEqual([flow.state.markedClean, flow.state.stopped, flow.relaunches.length], [1, 1, 0]);
  });
}

for (const platform of ["win32", "linux"]) {
  test("a second start during the " + platform + " report closes the box and is opened by a new app", async (t) => {
    const [, , system, fail] = failures.find(([, on]) => on === platform);
    const { flow } = await reported(t, platform, system, fail);
    const script = path.join(dir, "later.splitpage");
    flow.app.emit("second-instance", {}, ["splitpage", "--flag", "later.splitpage", "splitpage://join/x"], dir);
    await nextTasks();
    assert.equal(flow.boxes[0].signal.aborted, true);
    assert.deepEqual([flow.state.exited, flow.lock.held, flow.opened.length], [true, true, 0]);
    assert.deepEqual(flow.relaunches, [{ args: [script, "splitpage://join/x"] }]);
  });
}

// why: app.relaunch starts from the program inside the AppImage's mount, which is gone before it can start anything
async function waiterAfterAFailedStart(t) {
  const before = process.env.APPIMAGE;
  process.env.APPIMAGE = "/opt/My Apps/Splitpage.AppImage";
  try {
    const { flow } = await reported(t, "linux", {}, (started) => started.child().emit("error", new Error("spawn EACCES")));
    flow.app.emit("second-instance", {}, ["splitpage", "later.md"], dir);
    await until(() => flow.state.exited);
    assert.deepEqual(flow.relaunches, []);
    assert.equal(flow.waiters.length, 1);
    return flow.waiters[0];
  } finally {
    if (before === undefined) delete process.env.APPIMAGE; else process.env.APPIMAGE = before;
  }
}

test("the app started after an AppImage is the AppImage, started by a shell that outlives this process", async (t) => {
  const { file, args, options } = await waiterAfterAFailedStart(t);
  assert.equal(file, "/bin/sh");
  assert.equal(args[0], "-c");
  assert.deepEqual(args.slice(2), [String(process.pid), "/opt/My Apps/Splitpage.AppImage", path.join(dir, "later.md")]);
  assert.deepEqual(options, { detached: true, stdio: "ignore" });
});

test("the shell starts the AppImage only once this process has gone", { skip: process.platform !== "linux" && "runs a real shell" }, async (t) => {
  const { file, args, options } = await waiterAfterAFailedStart(t);
  t.mock.timers.reset();
  const ran = path.join(dir, "started-after");
  const image = path.join(dir, "Stand In.AppImage");
  fs.writeFileSync(image, "#!/bin/sh\nprintf '%s\\n' \"$@\" > '" + ran + "'\n", { mode: 0o755 });
  const old = spawn("/bin/sleep", ["30"]);
  const waiter = spawn(file, [args[0], args[1], String(old.pid), image, "a script.md"], options);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(fs.existsSync(ran), false, "it started while the old process was still there");
  old.kill();
  await new Promise(resolve => waiter.on("exit", resolve));
  assert.equal(fs.readFileSync(ran, "utf8"), "a script.md\n");
});

test("a report nobody answers, or that cannot be shown, does not keep the app running", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const shown of [true, false]) {
    const flow = startingInstaller("win32", { spawn: unstartable });
    const result = await flow.quitToInstall(() => {});
    assert.deepEqual([result.ok, result.error], [false, "could-not-run"]);
    if (shown) {
      t.mock.timers.tick(59999);
      await nextTasks();
      assert.equal(flow.state.exited, false);
      t.mock.timers.tick(1);
    } else flow.boxes[0].answer.reject(new Error("no display"));
    await nextTasks();
    assert.equal(flow.state.exited, true);
  }
});

test("a Windows installer that starts is not waited on", async () => {
  const flow = startingInstaller("win32");
  assert.deepEqual(await flow.quitToInstall(() => {}), { ok: true, quitting: true });
  assert.deepEqual(flow.calls, [["spawn", "Splitpage.AppImage", [], { detached: true, stdio: "ignore", windowsHide: false }]]);
  assert.deepEqual([flow.state.exited, flow.boxes.length], [true, 0]);
});

function onlyTheImage(flow, content) {
  assert.deepEqual(fs.readdirSync(flow.layout.home), [path.basename(flow.layout.image)], "a file was left beside the AppImage");
  assert.equal(fs.readFileSync(flow.layout.image, "utf8"), content);
}

test("a Linux update replaces the AppImage and starts it there, keeping the lock until it has started", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flow = startingInstaller("linux", { arrange: (layout) => fs.linkSync(layout.image, path.join(layout.mount, "witness")) });
  await flow.quitToInstall(() => {});
  await flow.startedOrReported();
  t.mock.timers.tick(10000);
  await nextTasks();
  const image = fs.realpathSync(flow.layout.image);
  assert.deepEqual(flow.calls, [["spawn", image, [], { detached: true, stdio: "ignore" }]]);
  assert.deepEqual([flow.state.exited, flow.lock.held, flow.boxes.length], [false, true, 0]);
  const copy = flow.ran.find((tool) => tool.file === "/bin/dd");
  assert.equal(given(copy.args, "conv"), "excl,fsync", "the copy must refuse a taken name and be flushed before the rename");
  onlyTheImage(flow, "new");
  assert.equal(fs.readFileSync(path.join(flow.layout.mount, "witness"), "utf8"), "old", "the running file was written into");
  if (process.platform !== "win32") assert.equal(fs.statSync(image).mode & 0o100, 0o100);
  flow.child().emit("spawn");
  await until(() => flow.state.exited);
  assert.deepEqual(flow.calls.at(-1), ["release"]);
  assert.equal(flow.boxes.length, 0);
});

for (const [what, change, tools] of [
  ["the download was truncated", (layout) => fs.truncateSync(layout.download, 0)],
  ["the download changed without changing size", (layout) => fs.writeFileSync(layout.download, "bad")],
  ["the finished copy differs from the download", () => {}, { "/bin/dd": (args) => fs.writeFileSync(given(args, "of"), "bad") }]
]) {
  test("a Linux update keeps the working AppImage when " + what, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const flow = startingInstaller("linux", { tools });
    change(flow.layout);
    await flow.quitToInstall(() => {});
    await flow.startedOrReported();
    onlyTheImage(flow, "old");
    assert.deepEqual(spawns(flow), []);
    assert.match(flow.boxes[0].detail, /download.*again/i);
    assert.doesNotMatch(flow.boxes[0].detail, /move it yourself/i);
    assert.ok(!flow.ran.some(({ file }) => file === "/bin/chmod"));
    flow.boxes[0].answer.resolve({ response: 0 });
    await until(() => flow.state.exited);
  });
}

for (const when of ["before installation", "during the copy", "in place"]) {
  test("a Linux update preserves a manual AppImage upgrade made " + when, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const upgrade = () => {
      if (when !== "in place") fs.renameSync(flow.layout.image, path.join(flow.layout.mount, "previous"));
      fs.writeFileSync(flow.layout.image, "v10");
      if (when === "in place") fs.utimesSync(flow.layout.image, 1, 1);
    };
    const flow = startingInstaller("linux", { tools: {
      "/bin/dd": (args) => { TOOLS["/bin/dd"](args); if (when === "during the copy") upgrade(); }
    } });
    if (when !== "during the copy") upgrade();
    await flow.quitToInstall(() => {});
    await flow.startedOrReported();
    onlyTheImage(flow, "v10");
    assert.deepEqual(spawns(flow), []);
    assert.match(flow.boxes[0].detail, /AppImage.*changed/i);
    assert.doesNotMatch(flow.boxes[0].detail, /move it yourself/i);
    flow.boxes[0].answer.resolve({ response: 0 });
    await until(() => flow.state.exited);
  });
}

test("a symlink to the AppImage survives, and the file it points to is replaced", async (t) => {
  let link;
  const flow = startingInstaller("linux", {
    arrange(layout) {
      link = path.join(layout.mount, "splitpage-link");
      if (trySymlink(layout.image, link)) layout.env.APPIMAGE = link; else link = null;
    }
  });
  if (!link) return t.skip(NO_SYMLINKS);
  await flow.quitToInstall(() => {});
  await flow.startedOrReported();
  assert.deepEqual(spawns(flow), [[fs.realpathSync(flow.layout.image), []]]);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  onlyTheImage(flow, "new");
  assert.equal(fs.readFileSync(link, "utf8"), "new");
});

const failing = (message) => () => { throw new Error(message); };
function fillsUp(args) {
  fs.writeFileSync(given(args, "of"), "ne");
  throw new Error("No space left on device");
}

const unreplaceable = [
  ["its folder cannot be written", { tools: { "/bin/dd": failing("Permission denied") } }, /Permission denied/],
  ["the disk fills up", { tools: { "/bin/dd": fillsUp } }, /No space left/],
  ["the file cannot be renamed over", { files: () => ({ rename: async () => { throw new Error("EPERM: operation not permitted"); } }) }, /EPERM/],
  ["no AppImage is named", { arrange: (layout) => { delete layout.env.APPIMAGE; } }, /AppImage/],
  ["the AppImage named is not an absolute path", { arrange: (layout) => { layout.env.APPIMAGE = "Splitpage.AppImage"; } }, /AppImage/],
  ["the AppImage named is gone", { arrange: (layout) => { layout.env.APPIMAGE = path.join(layout.mount, "gone.AppImage"); } }, /ENOENT/],
  ["the AppImage named is a folder", { arrange: (layout) => { layout.env.APPIMAGE = layout.updates; } }, /AppImage/],
  ["the AppImage named belongs to another program", { arrange: (layout) => { layout.execPath = process.execPath; } }, /AppImage/]
];

for (const [why, system, failure] of unreplaceable) {
  test("a Linux update is not started when " + why + ", and the download is named", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const flow = startingInstaller("linux", system);
    await flow.quitToInstall(() => {});
    await flow.startedOrReported();
    assert.deepEqual(spawns(flow), []);
    assert.equal(flow.boxes[0].message, "Could not install the update");
    assert.match(flow.boxes[0].detail, failure);
    assert.match(flow.boxes[0].detail, ending(flow.installer));
    assert.deepEqual([flow.state.exited, flow.lock.held], [false, true]);
    onlyTheImage(flow, "old");
    if (process.platform !== "win32") assert.equal(fs.statSync(flow.installer).mode & 0o100, 0o100);
    flow.boxes[0].answer.resolve({ response: 0 });
    await until(() => flow.state.exited);
  });
}

test("an AppImage folder without write access keeps the old file", {
  skip: (process.platform !== "linux" || process.getuid() === 0) && "needs folder permissions that bind"
}, async () => {
  const flow = startingInstaller("linux", { tools: "real", arrange: (layout) => fs.chmodSync(layout.home, 0o555) });
  try {
    await flow.quitToInstall(() => {});
    await flow.startedOrReported();
    assert.match(flow.boxes[0]?.detail ?? "", /Permission denied/);
    onlyTheImage(flow, "old");
  } finally {
    fs.chmodSync(flow.layout.home, 0o755);
    flow.boxes[0]?.answer.resolve({ response: 0 });
    await until(() => flow.state.exited);
  }
});

test("a Linux update is not started in place of a program that is not packaged", async () => {
  const flow = startingInstaller("linux");
  flow.app.isPackaged = false;
  await flow.quitToInstall(() => {});
  await flow.startedOrReported();
  assert.deepEqual([spawns(flow), flow.boxes[0].message], [[], "Could not install the update"]);
  onlyTheImage(flow, "old");
  flow.boxes[0].answer.resolve({ response: 0 });
  await until(() => flow.state.exited);
});

function copiesForEver(args) {
  fs.writeFileSync(given(args, "of"), "ne");
  return "running";
}

const copying = (flow) => flow.ran.find((tool) => tool.file === "/bin/dd");

test("a copy that does not finish is killed at the limit, and nothing is renamed over the AppImage", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flow = startingInstaller("linux", { tools: { "/bin/dd": copiesForEver } });
  await flow.quitToInstall(() => {});
  await until(() => copying(flow) && fs.readdirSync(flow.layout.home).length === 2);
  t.mock.timers.tick(119000);
  await nextTasks();
  assert.deepEqual([flow.boxes.length, copying(flow).child.signals], [0, []]);
  t.mock.timers.tick(1000);
  await until(() => flow.boxes.length);
  assert.deepEqual(copying(flow).child.signals, ["SIGKILL"]);
  assert.equal(flow.boxes[0].message, "Could not install the update");
  assert.match(flow.boxes[0].detail, /took too long/);
  onlyTheImage(flow, "old");
  assert.deepEqual(spawns(flow), []);
  flow.boxes[0].answer.resolve({ response: 0 });
  await until(() => flow.state.exited);
});

test("checking the finished AppImage gets only the time left after copying", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const flow = startingInstaller("linux", { tools: {
    "/bin/dd": (args) => { TOOLS["/bin/dd"](args); t.mock.timers.tick(90000); },
    "/bin/sha256sum": () => "running"
  } });
  await flow.quitToInstall(() => {});
  const check = () => flow.ran.find(({ file }) => file === "/bin/sha256sum");
  await until(check);
  t.mock.timers.tick(29999);
  assert.deepEqual(check().child.signals, []);
  t.mock.timers.tick(1);
  assert.deepEqual(check().child.signals, ["SIGKILL"]);
  await flow.startedOrReported();
  onlyTheImage(flow, "old");
  assert.deepEqual(spawns(flow), []);
  assert.match(flow.boxes[0].detail, /took too long/);
  assert.doesNotMatch(flow.boxes[0].detail, /move it yourself/i);
  flow.boxes[0].answer.resolve({ response: 0 });
  await until(() => flow.state.exited);
});

test("a drive that does not answer is given up on before this process asks it anything", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  const flow = startingInstaller("linux", {
    tools: { "/bin/sh": () => "running" },
    files: () => ({ realpath: async (at) => { asked++; return at; } })
  });
  await flow.quitToInstall(() => {});
  await until(() => flow.ran.length);
  t.mock.timers.tick(120000);
  await until(() => flow.boxes.length);
  assert.match(flow.boxes[0].detail, /took too long/);
  assert.equal(asked, 0);
  flow.boxes[0].answer.resolve({ response: 0 });
  await until(() => flow.state.exited);
});

test("a killed copy that never ends does not hold the quit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flow = startingInstaller("linux", { stuck: true, tools: { "/bin/dd": copiesForEver, "/bin/rm": () => "running" } });
  await flow.quitToInstall(() => {});
  await until(() => copying(flow));
  t.mock.timers.tick(120000);
  assert.deepEqual(copying(flow).child.signals, ["SIGKILL"]);
  for (let waited = 0; waited < 3 && !flow.boxes.length; waited++) {
    await nextTasks();
    t.mock.timers.tick(2000);
  }
  await until(() => flow.boxes.length);
  assert.match(flow.boxes[0].detail, /took too long/);
  flow.boxes[0].answer.resolve({ response: 0 });
  await nextTasks();
  assert.deepEqual([flow.state.exited, spawns(flow)], [true, []]);
});

test("nothing is renamed once the limit has passed, even if the last program ended well", async (t) => {
  const now = Date.now;
  let passed = 0;
  t.mock.method(Date, "now", () => now() + passed);
  const flow = startingInstaller("linux", { tools: { "/bin/chmod": () => { passed = 120000; } } });
  await flow.quitToInstall(() => {});
  await flow.startedOrReported();
  assert.match(flow.boxes[0]?.detail ?? "", /took too long/);
  onlyTheImage(flow, "old");
  flow.boxes[0].answer.resolve({ response: 0 });
  await until(() => flow.state.exited);
});

for (const renamed of [true, false]) {
  test("a rename still running at the limit is waited for, and " + (renamed ? "the new copy starts" : "the box says so"), async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const rename = Promise.withResolvers();
    let asked;
    const flow = startingInstaller("linux", { files: () => ({ rename: (from, to) => { asked = [from, to]; return rename.promise; } }) });
    await flow.quitToInstall(() => {});
    await until(() => asked);
    t.mock.timers.tick(600000);
    await nextTasks();
    assert.deepEqual([flow.boxes.length, spawns(flow).length, flow.state.exited, flow.lock.held], [0, 0, false, true]);
    if (renamed) {
      fs.renameSync(...asked);
      rename.resolve();
      await until(() => flow.child());
      onlyTheImage(flow, "new");
      flow.child().emit("spawn");
    } else {
      rename.reject(new Error("EIO: i/o error"));
      await until(() => flow.boxes.length);
      assert.match(flow.boxes[0].detail, /EIO/);
      onlyTheImage(flow, "old");
      flow.boxes[0].answer.resolve({ response: 0 });
    }
    await until(() => flow.state.exited);
  });
}

test("a file an interrupted install left beside the AppImage is removed by the next one", async () => {
  const flow = startingInstaller("linux", {
    arrange: (layout) => fs.writeFileSync(path.join(layout.home, ".Splitpage.AppImage.update-41"), "half")
  });
  await flow.quitToInstall(() => {});
  await until(() => flow.child());
  onlyTheImage(flow, "new");
});

const realTools = { skip: process.platform !== "linux" && "runs the real Linux programs" };

test("a link waiting at the temporary name is removed and not written through", realTools, async () => {
  let victim;
  const flow = startingInstaller("linux", {
    tools: "real",
    arrange(layout) {
      victim = path.join(layout.mount, "victim");
      fs.writeFileSync(victim, "keep");
      fs.symlinkSync(victim, path.join(layout.home, ".Splitpage.AppImage.update-" + process.pid));
      fs.writeFileSync(path.join(layout.home, ".Splitpage.AppImage.update-41"), "half");
    }
  });
  await flow.quitToInstall(() => {});
  await until(() => flow.child() || flow.boxes.length);
  assert.deepEqual([flow.boxes.length, fs.readFileSync(victim, "utf8")], [0, "keep"]);
  onlyTheImage(flow, "new");
  assert.equal(fs.statSync(flow.layout.image).mode & 0o777, 0o755);
});

test("a folder waiting at the temporary name stops the install and is left alone", realTools, async () => {
  const name = ".Splitpage.AppImage.update-" + process.pid;
  const flow = startingInstaller("linux", {
    tools: "real",
    arrange(layout) {
      fs.mkdirSync(path.join(layout.home, name));
      fs.writeFileSync(path.join(layout.home, name, "inside"), "keep");
    }
  });
  await flow.quitToInstall(() => {});
  await until(() => flow.child() || flow.boxes.length);
  assert.equal(flow.boxes[0]?.message, "Could not install the update");
  assert.equal(fs.readFileSync(path.join(flow.layout.home, name, "inside"), "utf8"), "keep");
  assert.equal(fs.readFileSync(flow.layout.image, "utf8"), "old");
  flow.boxes[0].answer.resolve({ response: 0 });
  await until(() => flow.state.exited);
});

// why: the limit is cut to half a second, and the copy reads a pipe nobody writes to, as from a drive that stopped
const HUNG_INSTALL = `
const [update, image, mount, execPath, source] = process.argv.slice(1);
const fs = require("node:fs");
const later = setTimeout;
globalThis.setTimeout = (fn, ms) => later(fn, ms > 100000 ? 500 : ms);
const app = { isPackaged: true, releaseSingleInstanceLock() {}, quit: () => process.exit(0) };
const dialog = { showMessageBox: async (box) => { console.log(box.message + ": " + box.detail); } };
const handover = { onSecondStart() {}, files: () => [], started() {}, noInstaller() {} };
require(update).installWhileQuitting({ preventDefault() {} }, {
  app, dialog, handover, shell: {}, files: fs.promises, spawn: require("node:child_process").spawn,
  running: { env: { APPIMAGE: image, APPDIR: mount }, execPath }
}, { path: source, image: { target: fs.realpathSync(image), stat: fs.statSync(image, { bigint: true }) } }, "linux");
`;

test("a process whose copy hangs still exits after the report", realTools, async () => {
  const layout = appImageLayout();
  const pipe = path.join(layout.updates, "pipe");
  execFileSync("mkfifo", [pipe]);
  const update = path.join(here, "..", "update-release.ts");
  const old = spawn(process.execPath, ["-e", HUNG_INSTALL, update, layout.image, layout.mount, layout.execPath, pipe]);
  let said = "";
  old.stdout.on("data", (chunk) => { said += chunk; });
  const ended = await new Promise((resolve) => {
    const limit = setTimeout(() => { resolve("still running"); old.kill("SIGKILL"); }, 20000);
    old.on("exit", (code) => { clearTimeout(limit); resolve(code); });
  });
  assert.match(said, /Could not install the update: [\s\S]*took too long/);
  assert.equal(ended, 0);
  assert.equal(fs.readFileSync(layout.image, "utf8"), "old");
  assert.deepEqual(fs.readdirSync(layout.home), ["Splitpage.AppImage"]);
});

test("an AppImage that was replaced and then not started is reported as installed", async () => {
  const flow = startingInstaller("linux");
  await flow.quitToInstall(() => {});
  await flow.startedOrReported();
  flow.child().emit("error", new Error("spawn EACCES"));
  await until(() => flow.boxes.length);
  assert.equal(flow.boxes[0].message, "Could not start the update");
  assert.match(flow.boxes[0].detail, /installed at:\n/);
  assert.match(flow.boxes[0].detail, ending(fs.realpathSync(flow.layout.image)));
  assert.doesNotMatch(flow.boxes[0].detail, /downloaded/);
  onlyTheImage(flow, "new");
  flow.boxes[0].answer.resolve({ response: 0 });
  await until(() => flow.state.exited);
});

test("real programs on Linux are put in place and started, and ones that cannot be are reported",
  { skip: process.platform !== "linux" && "starts real Linux programs" }, async () => {
    const starts = async (body) => {
      const arrange = (layout) => { if (body) fs.writeFileSync(layout.download, body); else fs.rmSync(layout.download); };
      const flow = startingInstaller("linux", { spawn, tools: "real", arrange });
      await flow.quitToInstall(() => {});
      await until(() => flow.state.exited || flow.boxes.length);
      flow.boxes[0]?.answer.resolve({ response: 0 });
      await until(() => flow.state.exited);
      return { flow, reports: flow.boxes.map(box => box.detail) };
    };
    const ran = path.join(dir, "ran");
    const good = await starts("#!/bin/sh\necho \"$0\" > '" + ran + "'\n");
    assert.deepEqual(good.reports, []);
    await until(() => fs.existsSync(ran) && fs.readFileSync(ran, "utf8").endsWith("\n"));
    assert.equal(fs.readFileSync(ran, "utf8"), fs.realpathSync(good.flow.layout.image) + "\n");
    assert.match((await starts("#!" + path.join(dir, "gone") + "\n")).reports[0], /ENOENT/);
    const missing = await starts(null);
    assert.match(missing.reports[0], /No such file/);
    onlyTheImage(missing.flow, "old");
  });

test("the quit that opening the installer held does not clean up a second time", async () => {
  const { state, quitToInstall } = openingInstaller(() => new Promise(resolve => setTimeout(() => resolve(""), 20)));
  await quitToInstall(() => {});
  assert.deepEqual([state.markedClean, state.stopped], [1, 1]);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual([state.exited, state.markedClean, state.stopped], [true, 1, 1]);
});

for (const updating of [false, true]) {
  test("a second start while the quit waits for a file " + (updating ? "starts nothing before an update" : "is opened by a new app"), async () => {
    const { app, state, quitToInstall, onSecondInstance } = quittingApp();
    const relaunches = [];
    const opened = [];
    app.isPackaged = true;
    app.relaunch = (options) => relaunches.push(options.args);
    onSecondInstance((_event, argv) => opened.push(argv));
    app.emit("second-instance", {}, ["splitpage", "early.md"], dir);
    assert.equal(opened.length, 1, "a running app opens it itself");
    const write = heldWrite("Reopen.splitpage");
    await write.atRename;
    if (updating) void quitToInstall(() => {}); else app.quit();
    app.emit("second-instance", {}, ["splitpage", "--flag", "later.md", "splitpage://join/x"], dir);
    app.emit("second-instance", {}, ["splitpage"], dir);
    assert.deepEqual([opened.length, relaunches.length], [1, 0], "nothing opens before the file has landed");
    write.release.resolve();
    await write.saved;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.exited, true);
    assert.deepEqual(relaunches, updating ? [] : [[path.join(dir, "later.md"), "splitpage://join/x"]]);
  });
}

test("a second start during the wait that names no file still starts the app again", async () => {
  const { app, onSecondInstance } = quittingApp();
  const relaunches = [];
  app.isPackaged = true;
  app.relaunch = (options) => relaunches.push(options.args);
  onSecondInstance(() => {});
  const write = heldWrite("Bare.splitpage");
  await write.atRename;
  app.quit();
  app.emit("second-instance", {}, ["splitpage"], dir);
  write.release.resolve();
  await write.saved;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(relaunches, [[]]);
});

async function until(done) {
  // why: setTimeout is mocked in some of these tests, and real file work takes real time
  const late = performance.now() + 10000;
  while (!done() && performance.now() < late) await new Promise(resolve => setImmediate(resolve));
  assert.ok(done(), "setup: what was waited for did not happen");
}

function openFromSecondStart(flow, ...names) {
  for (const name of names) flow.app.emit("second-instance", {}, ["splitpage", name], dir);
}

async function quitToInstallWhileSaving(flow, ...names) {
  const write = heldWrite("Waiting.splitpage");
  await write.atRename;
  const result = flow.quitToInstall(() => {});
  openFromSecondStart(flow, ...names);
  write.release.resolve();
  await write.saved;
  return result;
}

const relaunchedWith = (flow) => flow.relaunches.map((options) => options.args);
const inDir = (...names) => names.map((name) => path.join(dir, name));

for (const [, platform, system, fail] of failures.slice(0, 2)) {
  for (const duringBox of [false, true]) {
    test("files opened while the " + platform + " update waited for a save " + (duringBox ? "and while the box is up " : "")
      + "are opened by a new app when it cannot start", async () => {
      const flow = startingInstaller(platform, system);
      await quitToInstallWhileSaving(flow, "first.md", "second.md");
      if (platform === "linux") await flow.startedOrReported();
      fail(flow);
      await until(() => flow.boxes.length);
      assert.deepEqual([flow.relaunches.length, flow.state.exited, flow.lock.held], [0, false, true]);
      if (duringBox) openFromSecondStart(flow, "third.md");
      else flow.boxes[0].answer.resolve({ response: 0 });
      await until(() => flow.state.exited);
      assert.deepEqual(relaunchedWith(flow), [inDir("first.md", "second.md", ...(duringBox ? ["third.md"] : []))]);
      assert.equal(flow.lock.held, true);
    });
  }
}

test("files opened before a Linux update is started are handed to it, and a later one to another new app", async () => {
  const flow = startingInstaller("linux");
  await quitToInstallWhileSaving(flow, "first.md", "splitpage://join/x");
  openFromSecondStart(flow, "while-copying.md");
  await until(() => flow.child());
  openFromSecondStart(flow, "later.md");
  assert.deepEqual(spawns(flow)[0][1], [path.join(dir, "first.md"), "splitpage://join/x", path.join(dir, "while-copying.md")]);
  flow.child().emit("spawn");
  await until(() => flow.state.exited);
  assert.deepEqual(relaunchedWith(flow), [inDir("later.md")]);
  assert.deepEqual([flow.opened.length, flow.boxes.length], [0, 0]);
});

test("absolute file paths stay together while a Linux update starts", async () => {
  const flow = startingInstaller("linux");
  await flow.quitToInstall(() => {});
  const files = inDir("first.md", "second.md");
  openFromSecondStart(flow, ...files);
  await until(() => flow.child());
  flow.child().emit("spawn");
  await until(() => flow.state.exited);
  assert.deepEqual(spawns(flow)[0][1], files);
  assert.deepEqual(relaunchedWith(flow), []);
});

test("a Linux update keeps separate link launches distinct and rejects two links in one launch", async () => {
  const flow = startingInstaller("linux");
  const link = script => desktopHandoffHref({ deployment: "relay", script });
  await flow.quitToInstall(() => {});
  openFromSecondStart(flow, link("first"), link("second"));
  await until(() => flow.child());
  flow.app.emit("second-instance", {}, ["splitpage", link("bad1"), "notes.md", link("bad2")], dir);
  flow.child().emit("spawn");
  await until(() => flow.state.exited);
  const launches = [spawns(flow)[0][1], ...relaunchedWith(flow)];
  assert.deepEqual(launches.map(args => readDesktopHandoff(args, "splitpage")).filter(Boolean), [
    { deployment: "relay", script: "first" }, { deployment: "relay", script: "second" }
  ]);
  assert.deepEqual(launches.flat().filter(arg => !isDesktopHandoffArgument(arg)), inDir("notes.md"));
});

for (const platform of ["win32", "linux", "darwin"]) {
  test("a " + platform + " update that starts does not have Splitpage start itself again", async () => {
    const flow = startingInstaller(platform);
    await quitToInstallWhileSaving(flow, "first.md");
    if (platform === "linux") {
      await until(() => flow.child());
      flow.child().emit("spawn");
    }
    await until(() => flow.state.exited);
    assert.deepEqual([flow.relaunches.length, flow.opened.length, flow.boxes.length], [0, 0, 0]);
  });
}

test("files opened while an update waited are not dropped when there is no installer left", async () => {
  const flow = quittingApp((_app, _event, handover) => { handover.noInstaller(); return { ok: false, error: "not-downloaded" }; });
  const relaunches = [];
  flow.app.isPackaged = true;
  flow.app.relaunch = (options) => relaunches.push(options.args);
  flow.onSecondInstance(() => {});
  await quitToInstallWhileSaving(flow, "first.md");
  await until(() => flow.state.exited);
  assert.deepEqual(relaunches, [inDir("first.md")]);
});

test("a file still in place is not gone", async () => {
  assert.equal(await checkFileGone(stat, file, 2000), false);
});

test("a missing path is gone", async () => {
  assert.equal(await checkFileGone(stat, path.join(dir, "moved.splitpage"), 2000), true);
});

test("a folder at the path is gone", async () => {
  assert.equal(await checkFileGone(stat, dir, 2000), true);
});

test("a stat that throws at once is gone", async () => {
  assert.equal(await checkFileGone(() => { throw new Error("EACCES"); }, file, 2000), true);
});

test("a stat that answers something without isFile is gone", async () => {
  assert.equal(await checkFileGone(async () => null, file, 2000), true);
  assert.equal(await checkFileGone(async () => ({ isFile: () => false }), file, 2000), true);
});

test("a stat that never answers counts as gone once the time runs out, not before", async () => {
  const started = Date.now();
  let early = null;
  const probe = setTimeout(() => { early = "pending"; }, 40);
  const gone = await checkFileGone(() => new Promise(() => {}), file, 150);
  clearTimeout(probe);
  const took = Date.now() - started;
  assert.equal(gone, true);
  assert.equal(early, "pending");
  assert.ok(took >= 140, "answered after " + took + " ms");
  assert.ok(took < 1500, "answered after " + took + " ms");
});

test("a quick answer settles before the time limit", async () => {
  const started = Date.now();
  assert.equal(await checkFileGone(async () => ({ isFile: () => true }), file, 5000), false);
  assert.ok(Date.now() - started < 1000);
});

test("a copy counts as kept only when the flush answered ok and a draft is on disk", () => {
  assert.equal(copyKept({ ok: true }, true), true);
  assert.equal(copyKept({ ok: true }, false), false);
  assert.equal(copyKept({ ok: false, code: "EBUSY" }, true), false);
  assert.equal(copyKept({ ok: false, code: "EIO" }, false), false);
  assert.equal(copyKept({ ok: false, code: "NO_TAB" }, true), false);
  assert.equal(copyKept({ ok: "yes" }, true), false);
  assert.equal(copyKept(null, true), false);
  assert.equal(copyKept(undefined, true), false);
  assert.equal(copyKept({ ok: true }, "yes"), false);
});

test("a held tab keeps its copy until its one holder lets go", () => {
  const tab = { id: "t1" };
  const flow = {};
  holdKeep(tab, flow);
  assert.equal(tab.keepDraftOnClose, true);
  releaseKeep(tab, flow);
  assert.equal(tab.keepDraftOnClose, false);
});

test("a tab held by two flows stays held until both let go, in either order", () => {
  for (const order of [[0, 1], [1, 0]]) {
    const tab = { id: "t2" };
    const flows = [{}, {}];
    holdKeep(tab, flows[0]);
    holdKeep(tab, flows[1]);
    releaseKeep(tab, flows[order[0]]);
    assert.equal(tab.keepDraftOnClose, true);
    releaseKeep(tab, flows[order[1]]);
    assert.equal(tab.keepDraftOnClose, false);
  }
});

test("letting go of a hold that was never taken leaves the other holder's hold", () => {
  const tab = { id: "t3" };
  const holder = {};
  holdKeep(tab, holder);
  releaseKeep(tab, {});
  assert.equal(tab.keepDraftOnClose, true);
  releaseKeep(tab, holder);
  releaseKeep(tab, holder);
  assert.equal(tab.keepDraftOnClose, false);
});

test("a flow holding a tab twice lets go with one release", () => {
  const tab = { id: "t4" };
  const flow = {};
  holdKeep(tab, flow);
  holdKeep(tab, flow);
  releaseKeep(tab, flow);
  assert.equal(tab.keepDraftOnClose, false);
});

test("a hold nobody releases stays, whatever the other flows do", () => {
  const tab = { id: "t5" };
  const forever = {};
  const flow = {};
  holdKeep(tab, flow);
  holdKeep(tab, forever);
  releaseKeep(tab, flow);
  releaseKeep(tab, flow);
  assert.equal(tab.keepDraftOnClose, true);
});

test("a release on a tab nobody held leaves it unheld", () => {
  const tab = { id: "t6" };
  releaseKeep(tab, {});
  assert.notEqual(tab.keepDraftOnClose, true);
});

function closeCheck(spec) {
  const tabs = new Map();
  for (const t of spec.tabs) tabs.set(t.id, t);
  const order = spec.order || spec.tabs.map((t) => t.id);
  const answers = (spec.answers || []).slice();
  const questions = [];
  const reports = [];
  const holders = [];
  const io = {
    tabs,
    goneFileTabsOf: (ids) => Promise.resolve(ids.map((id) => tabs.get(id)).filter((t) => t && t.gone)),
    unsavedTabsOf: (ids, gone) => {
      if (spec.unsavedThrowsAfter !== undefined && spec.unsavedThrowsAfter-- <= 0) throw new Error("test: unsavedTabsOf failed");
      return ids.map((id) => tabs.get(id)).filter((t) => t && (t.dirty || gone.includes(t)));
    },
    askAboutUnsaved: (list) => {
      if (!list.length) return "discard";
      questions.push(list.map((t) => t.id));
      const answer = answers.length ? answers.shift() : "cancel";
      return typeof answer === "function" ? answer({ tabs, order, list }) : answer;
    },
    keepDraftsOfGoneFiles: (gone, holder) => {
      holders.push(holder);
      for (const t of gone) holdKeep(t, holder);
      const during = spec.duringKeep ? spec.duringKeep({ tabs, order, round: holders.length }) : null;
      return Promise.resolve(during).then(() => gone.filter((t) => t.keepFails));
    },
    report: (verb, err) => reports.push(verb + ": " + err.message)
  };
  const wanted = spec.stillWanted || (() => true);
  return runCloseCheck(io, () => order.filter((id) => tabs.has(id)), spec.verb || "Close window", () => undefined, wanted)
    .then((result) => ({ ...result, questions, reports, tabs, holders }));
}

const tab = (id, extra) => ({ id, ...extra });

test("close check: nothing unsaved and no file gone closes with no question", async () => {
  const r = await closeCheck({ tabs: [tab("a"), tab("b")] });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [], ["a", "b"]]);
});

test("close check: an unsaved tab is asked about, and Stay keeps everything open", async () => {
  const r = await closeCheck({ tabs: [tab("a", { dirty: true }), tab("b")], answers: ["cancel"] });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a"]]]);
});

test("close check: a tab whose file is gone is asked about, and its kept copy stays held after 'close'", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true }), tab("b")], answers: ["discard"] });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [["a"]], ["a", "b"]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, true);
});

test("close check: a copy that was not kept is asked about again, and Stay lets go of the hold", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true, keepFails: true }), tab("b", { dirty: true })], answers: ["discard", "cancel"] });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a", "b"], ["a"]]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
});

test("close check: a tab opened during the copy's wait is asked about in a second round (#509)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true })], answers: ["discard", "discard"],
    duringKeep: ({ tabs, order, round }) => { if (round === 1) { tabs.set("c", tab("c", { dirty: true })); order.push("c"); } }
  });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [["a"], ["c"]], ["a", "c"]]);
});

test("close check: a failed question is reported, answers Stay and lets go of every hold (#508)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true, keepFails: true })],
    answers: ["discard", () => { throw new Error("test: the question failed"); }]
  });
  assert.deepEqual([r.answer, r.reports], ["cancel", ["Close window: test: the question failed"]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
});

test("close check: a close that is no longer wanted after the copy's wait answers Stay and lets go", async () => {
  let wanted = true;
  const r = await closeCheck({
    tabs: [tab("a", { gone: true })], answers: ["discard"], stillWanted: () => wanted,
    duringKeep: () => { wanted = false; }
  });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a"]]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
});

test("close check: a tab moved out during the copy's wait is let go and not closed (#509)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true }), tab("b", { gone: true })], answers: ["discard"],
    duringKeep: ({ order }) => { order.splice(order.indexOf("a"), 1); }
  });
  assert.deepEqual([r.answer, r.tabIds], ["discard", ["b"]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
  assert.equal(r.tabs.get("b").keepDraftOnClose, true);
});

test("close check: a tab moved out whose copy was not kept is not asked about (#509)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true, keepFails: true }), tab("b")], answers: ["discard", "cancel"],
    duringKeep: ({ order }) => { order.splice(order.indexOf("a"), 1); }
  });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [["a"]], ["b"]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
});

test("a confirmed window close goes through when a tab moved out and its copy then ran out of time (#509)", async () => {
  const fileTab = (id, absPath) => ({ id, windowId: "window", source: { kind: "file", absPath }, view: {} });
  const tabs = new Map([["a", fileTab("a", path.join(dir, "moved-away.splitpage"))], ["b", fileTab("b", file)]]);
  const win = new EventEmitter();
  let destroyed = false;
  win.isDestroyed = () => destroyed;
  win.close = () => {
    let prevented = false;
    win.emit("close", { preventDefault() { prevented = true; } });
    if (!prevented) destroyed = true;
  };
  const record = { id: "window", tabIds: ["a", "b"], win };
  const asked = Promise.withResolvers();
  const copy = Promise.withResolvers();
  const answers = ["confirm", "cancel"];
  let questions = 0;
  createCloseQuit({
    tabs, windowsById: new Map([["window", record]]), liveWindows: () => [record],
    tabHasFile: (value) => !!value, tabIsUnsaved: () => false, draftsHasDraft: () => false, bundleCopies: () => undefined,
    requestDraftFlush: () => { asked.resolve(); return copy.promise; },
    consumeTestDialogAnswer: () => { questions++; return answers.shift(); },
    draftsDiscardForUserDecision() { assert.fail("nothing left in the window is unsaved"); },
    draftsDiscardClean(id) { assert.equal(id, "b"); }
  }).attachWindowClose(win, record);
  win.close();
  await asked.promise;
  record.tabIds = ["b"];
  tabs.get("a").windowId = "other";
  copy.resolve({ ok: false, code: "EBUSY" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([questions, destroyed], [1, true]);
  assert.equal(tabs.get("a").keepDraftOnClose, false);
});

const editDuringFirstKeep = (id) => ({ tabs, round }) => { if (round === 1) tabs.get(id).dirty = true; };

test("close check: a tab that was clean at its question and is edited during the copy's wait is asked again, and Stay keeps it (#532)", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true }), tab("b")], answers: ["discard", "cancel"], duringKeep: editDuringFirstKeep("b") });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a"], ["b"]]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
});

test("close check: 'close' to the second question about the edited tab closes both (#532)", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true }), tab("b")], answers: ["discard", "discard"], duringKeep: editDuringFirstKeep("b") });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [["a"], ["b"]], ["a", "b"]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, true);
});

test("close check: a tab already answered 'close' while unsaved is not asked again (#532)", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true }), tab("b", { dirty: true })], answers: ["discard", "cancel"], duringKeep: editDuringFirstKeep("b") });
  assert.deepEqual([r.answer, r.questions], ["discard", [["a", "b"]]]);
});

test("close check: a gone file's tab edited during its own copy's wait stays held, not asked again (#532)", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true })], answers: ["discard", "cancel"], duringKeep: editDuringFirstKeep("a") });
  assert.deepEqual([r.answer, r.questions], ["discard", [["a"]]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, true);
});

test("close check: a tab whose copy was asked about again is not asked a third time (#532)", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true, keepFails: true })], answers: ["discard", "discard", "cancel"], duringKeep: editDuringFirstKeep("a") });
  assert.deepEqual([r.answer, r.questions], ["discard", [["a"], ["a"]]]);
});

test("close check: a tab edited during a later round's wait is asked again too (#532)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true }), tab("b")], answers: ["discard", "discard", "cancel"],
    duringKeep: ({ tabs, order, round }) => {
      if (round === 1) { tabs.set("c", tab("c", { gone: true })); order.push("c"); }
      if (round === 2) tabs.get("b").dirty = true;
    }
  });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a"], ["c"], ["b"]]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
  assert.equal(r.tabs.get("c").keepDraftOnClose, false);
});

test("close check: a tab edited while the second question is open is asked about as well (#532)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true }), tab("b"), tab("d")], duringKeep: editDuringFirstKeep("b"),
    answers: ["discard", ({ tabs }) => { tabs.get("d").dirty = true; return "discard"; }, "discard"]
  });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [["a"], ["b"], ["d"]], ["a", "b", "d"]]);
});

test("close check: a tab opened during the second question is asked about in its own round (#509, #532)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true }), tab("b")], duringKeep: editDuringFirstKeep("b"),
    answers: ["discard", ({ tabs, order }) => { tabs.set("e", tab("e", { dirty: true })); order.push("e"); return "discard"; }, "cancel"]
  });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a"], ["b"], ["e"]]]);
});

test("close check: a tab moved out and edited during the wait is not asked about (#532)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true }), tab("b")], answers: ["discard", "cancel"],
    duringKeep: ({ tabs, order }) => { tabs.get("b").dirty = true; order.splice(order.indexOf("b"), 1); }
  });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [["a"]], ["a"]]);
});

test("close check: a tab closed during the wait is not asked about (#532)", async () => {
  const r = await closeCheck({
    tabs: [tab("a", { gone: true }), tab("b")], answers: ["discard", "cancel"],
    duringKeep: ({ tabs }) => { tabs.get("b").dirty = true; tabs.delete("b"); }
  });
  assert.deepEqual([r.answer, r.questions, r.tabIds], ["discard", [["a"]], ["a"]]);
});

test("close check: a failure in the last re-check is reported and answers Stay (#508, #532)", async () => {
  const r = await closeCheck({ tabs: [tab("a", { gone: true }), tab("b")], answers: ["discard"], unsavedThrowsAfter: 1 });
  assert.deepEqual([r.answer, r.questions, r.reports], ["cancel", [["a"]], ["Close window: test: unsavedTabsOf failed"]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
});

test("close check: with no file gone, nothing is waited on and a clean tab is not asked about", async () => {
  const r = await closeCheck({ tabs: [tab("a"), tab("b", { dirty: true })], answers: ["discard", "cancel"] });
  assert.deepEqual([r.answer, r.questions], ["discard", [["b"]]]);
});

test("quit rechecks queued edits after each question, including a later question", async () => {
  const queueEdit = (id) => ({ tabs }) => {
    setTimeout(() => { tabs.get(id).dirty = true; }, 0);
    return "discard";
  };
  const r = await closeCheck({
    verb: "Quit", tabs: [tab("a", { dirty: true }), tab("b"), tab("c")],
    answers: [queueEdit("b"), queueEdit("c"), "cancel"]
  });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a"], ["b"], ["c"]]]);
});

test("quit rechecks queued edits after the failed-copy question and releases the keep on cancellation", async () => {
  const r = await closeCheck({
    verb: "Quit", tabs: [tab("a", { gone: true, keepFails: true }), tab("b")],
    answers: ["discard", ({ tabs }) => {
      setTimeout(() => { tabs.get("b").dirty = true; }, 0);
      return "discard";
    }, "cancel"]
  });
  assert.deepEqual([r.answer, r.questions], ["cancel", [["a"], ["a"], ["b"]]]);
  assert.equal(r.tabs.get("a").keepDraftOnClose, false);
});

