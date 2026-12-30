import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { desktopHandoffScheme } from "../../shared/shared-script.ts";
import { createDesktopDocumentState } from "../../src/application/desktop/document-state.ts";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.join(here, "..");
const MAIN = stripTypeScriptTypes(fs.readFileSync(path.join(desktop, "main.ts"), "utf8"));
const EXPOSED = ["createTabWindow", "createTab", "tabs", "windowsById", "pendingDraftFlushes", "initDraftStore", "persistShellState", "requestCloseTab", "registerActivate", "desktopState", "fileCopies", "relaySetup", "routeOpenPath", "flushPendingPayload", "registerDocumentIpc", "finishLaunchRestore", "fileIds", "restoreSessionAtLaunch", "activateTab", "moveTabToWindow", "shellStateForWindow", "cycleTab", "savePicks", "buildMenu", "unreachableTabs", "tabCommands", "quitToInstall"];
const { fileFingerprint } = require(path.join(desktop, "file-service.ts"));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeEvent() {
  const event = { prevented: false, preventDefault() { event.prevented = true; } };
  return event;
}

function emitterOf(target) {
  const handlers = new Map();
  target.on = (name, fn) => { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); return target; };
  target.once = target.on;
  target.emit = (name, ...args) => { for (const fn of handlers.get(name) || []) fn(...args); };
  return target;
}

function loadMain(world) {
  const { log, userData } = world;
  const noop = () => {};
  const loose = (base) => new Proxy(base, { get: (t, k) => (k in t ? t[k] : noop) });
  const windows = [];
  let viewCount = 0;
  let quitting = false;

  const tagOfContents = (wc) => world.contentsTags.get(wc) || "?";

  function makeContents() {
    const wc = emitterOf({ id: ++viewCount, destroyed: false });
    wc.isDestroyed = () => wc.destroyed;
    wc.setWindowOpenHandler = (handler) => { wc.openWindow = handler; };
    wc.loadURL = noop;
    wc.focus = () => { world.focused.push(wc); };
    wc.reload = noop;
    wc.setBackgroundThrottling = noop;
    wc.capturePage = () => Promise.resolve();
    wc.close = () => { log(`view closed ${tagOfContents(wc)}`); wc.destroyed = true; };
    wc.send = (channel, reqId, keep) => {
      if (channel !== "splitpage:draft-flush") { world.sent.push({ contents: wc, channel, payload: reqId }); return; }
      const tag = tagOfContents(wc);
      log(`flush ${tag} keep=${keep}`);
      const mode = world.flushAnswer(tag);
      if (mode !== "ok" && mode !== "ok-without-copy") return;
      setTimeout(() => {
        const answer = world.main.pendingDraftFlushes.get(reqId);
        if (!answer) return;
        world.main.pendingDraftFlushes.delete(reqId);
        if (mode === "ok") world.kept.add(world.idOf(tag));
        log(`flush answered ${tag}`);
        if (typeof world.onFlushAnswer === "function") world.onFlushAnswer(tag);
        answer({ ok: true });
      }, 5);
    };
    return wc;
  }

  function probe(label) {
    log(`probe ${label}`);
    world.main.persistShellState();
  }

  function BrowserWindow(options) {
    const win = emitterOf(loose({}));
    win.icon = options.icon;
    win.tag = "W" + (windows.length + 1);
    win.destroyed = false;
    win.webContents = makeContents();
    win.contentView = { addChildView: noop, removeChildView: noop };
    win.isDestroyed = () => win.destroyed;
    win.visible = true;
    win.isVisible = () => win.visible;
    win.isMinimized = () => false;
    win.isMaximized = () => false;
    win.maximizedCalls = 0;
    win.maximize = () => { win.maximizedCalls++; };
    win.getBounds = () => ({ x: 0, y: 0, width: 1400, height: 900 });
    win.getContentBounds = () => ({ x: 0, y: 0, width: 1400, height: 900 });
    win.close = () => {
      if (win.destroyed) return true;
      log(`close ${win.tag}`);
      const event = makeEvent();
      win.emit("close", event);
      if (event.prevented) { log(`close prevented ${win.tag}`); return false; }
      probe(`${win.tag} closing`);
      win.destroyed = true;
      win.emit("closed");
      log(`closed ${win.tag}`);
      if (!quitting && !windows.some((w) => !w.destroyed)) app.emit("window-all-closed");
      return true;
    };
    windows.push(win);
    return win;
  }
  BrowserWindow.getAllWindows = () => windows.filter((w) => !w.destroyed);
  BrowserWindow.getFocusedWindow = () => null;

  function WebContentsView() {
    const view = { webContents: makeContents(), setBackgroundColor: noop, setBounds: noop, setVisible: noop };
    world.views.push(view);
    return view;
  }

  const app = emitterOf({
    isPackaged: false,
    getName: () => "Splitpage",
    getPath: () => userData,
    setPath: noop,
    getVersion: () => "9.9.9",
    isReady: () => false,
    requestSingleInstanceLock: () => true,
    setAppUserModelId: noop,
    whenReady: () => new Promise(() => {}),
    quit() {
      log("app.quit");
      const event = makeEvent();
      app.emit("before-quit", event);
      if (event.prevented) { log("quit prevented"); return; }
      quitting = true;
      probe("quitting");
      for (const w of windows) {
        if (w.destroyed) continue;
        if (!w.close()) { quitting = false; log("quit aborted"); return; }
      }
      app.emit("will-quit", makeEvent());
      log("quit done");
    }
  });

  const dialog = {
    showMessageBoxSync(_parent, options) {
      world.dialogs.push({ parent: _parent, options });
      const detail = String(options.detail || "").split("\n").filter(Boolean).join(" / ");
      log(`ask ${options.message} [${options.buttons.join("|")}] ${detail}`);
      const answer = world.answers.shift();
      if (typeof world.onAsk === "function") world.onAsk();
      if (answer === "throw") throw new Error("dialog failed");
      if (answer === "review") return options.buttons.indexOf("Review");
      if (answer === "discard") return options.buttons.findIndex((b) => /without saving/.test(b));
      return options.cancelId;
    },
    showMessageBox(parent, options) {
      world.notices.push({ parent, options });
      return Promise.resolve({ response: typeof options.cancelId === "number" ? options.cancelId : 0, checkboxChecked: false });
    }
  };

  const electron = loose({
    app, BrowserWindow, WebContentsView, dialog,
    ipcMain: loose({}), Menu: loose({ buildFromTemplate: (template) => { world.menu = template; return { popup() {} }; } }), protocol: loose({}), net: loose({}), shell: loose({ openExternal: (url) => { world.external.push(url); } }),
    session: loose({}), nativeTheme: loose({ shouldUseDarkColors: false }),
    screen: loose({ getAllDisplays: () => [] })
  });

  const realDrafts = require(path.join(desktop, "drafts.ts"));
  const draftStore = {
    init: () => ({ previousSession: "none", drafts: [] }),
    activeDraftId: (id) => world.draftIds.get(id) ?? id,
    hasDraft: (id) => world.kept.has(id),
    isHeld: () => false,
    list: () => [],
    resetSeq: noop,
    hold: (id) => log(`draft hold ${world.tagOf(id)}`),
    discardForUserDecision: (ids, reason) => log(`draft discard [${ids.map(world.tagOf).join(",")}] ${reason}`),
    discardClean: (id) => { log(`draft discardClean ${world.tagOf(id)}`); return Promise.resolve(); },
    markSessionEnd: () => log("draft markSessionEnd"),
    markCleanExit: () => log("draft markCleanExit")
  };
  const realState = require(path.join(desktop, "desktop-state.ts"));
  const realFiles = require(path.join(desktop, "file-service.ts"));
  const stubs = {
    electron,
    "./file-service.ts": {
      ...realFiles,
      readFileEntry: (id, absPath) => world.reads.has(absPath)
        ? world.reads.get(absPath).promise.then(() => realFiles.readFileEntry(id, absPath))
        : world.unreadable.has(absPath)
        ? Promise.reject(Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" }))
        : realFiles.readFileEntry(id, absPath)
    },
    "./drafts.ts": { ...realDrafts, createDraftStore: () => draftStore },
    "./desktop-state.ts": {
      ...realState,
      createDesktopStateStore: (opts) => {
        const store = realState.createDesktopStateStore(opts);
        return { ...store, read: store.read, write: (fn) => { log("state-write"); return store.write(fn); } };
      }
    }
  };
  const fakeRequire = (id) => {
    if (id in stubs) return stubs[id];
    if (id === "node:fs") return { ...fs, readFileSync(file, ...args) {
      return file === path.join(desktop, ".build", "collaboration.json") ? JSON.stringify({ collabUi: world.collabUi }) : fs.readFileSync(file, ...args);
    } };
    return require(id.startsWith(".") ? path.join(desktop, id) : id);
  };

  const mainPath = path.join(desktop, "main.ts");
  const lockElseEnd = MAIN.lastIndexOf("\n}");
  const body = MAIN.slice(0, lockElseEnd) + `\nreturn { ${EXPOSED.join(", ")} };` + MAIN.slice(lockElseEnd);
  const load = vm.runInThisContext(`(function (exports, require, module, __filename, __dirname) {${body}\n})`, { filename: mainPath });
  process.env.SPLITPAGE_TEST = "0";
  process.env.SPLITPAGE_NO_UPDATE_CHECK = "1";
  process.env.SPLITPAGE_USER_DATA = userData;
  const argv = process.argv;
  process.argv = ["electron", "app", ...world.launchArgs(world)];
  try { world.main = load({}, fakeRequire, { exports: {} }, mainPath, desktop); }
  finally { process.argv = argv; }
  const handlers = new Map();
  world.main.registerDocumentIpc({ ipcHandle: (name, handler) => handlers.set(name, handler), ipcOn: (name, handler) => handlers.set(name, handler) });
  world.send = (tab, name, ...args) => handlers.get(`splitpage:${name}`)({ sender: tab.view.webContents }, ...args);
  world.app = app;
  world.windows = windows;
  world.main.initDraftStore();
}

function makeWorld(collabUi = false, launchArgs = () => []) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "lifecycle-order-"));
  const world = {
    userData,
    collabUi,
    launchArgs,
    entries: [],
    sent: [],
    views: [],
    external: [],
    focused: [],
    unreadable: new Set(),
    reads: new Map(),
    answers: [],
    dialogs: [],
    notices: [],
    onAsk: null,
    kept: new Set(),
    draftIds: new Map(),
    flushes: new Map(),
    tags: new Map(),
    contentsTags: new Map(),
    log: (line) => world.entries.push(line),
    tagOf: (id) => world.tags.get(id) || id,
    idOf: (tag) => [...world.tags].find(([, t]) => t === tag)[0],
    flushAnswer: (tag) => world.flushes.get(tag) || "late",
    existing: path.join(userData, "present.md"),
    gone: path.join(userData, "gone.md")
  };
  fs.writeFileSync(world.existing, "# present\n");
  loadMain(world);
  world.window = () => {
    const rec = world.main.createTabWindow({});
    return rec;
  };
  world.tab = (rec, tag, { file, dirty } = {}) => {
    const source = file ? { kind: "file", absPath: file } : { kind: "blank" };
    const tab = world.main.createTab(rec.id, { source, launchIntent: { type: file ? "open-file" : "blank" } });
    tab.title = tag;
    tab.dirty = !!dirty;
    world.tags.set(tab.id, tag);
    world.contentsTags.set(tab.view.webContents, tag);
    return tab;
  };
  world.start = () => { world.entries.length = 0; };
  world.until = async (line, ms = 4000) => {
    const end = Date.now() + ms;
    while (!world.entries.includes(line)) {
      if (Date.now() > end) assert.fail(`timed out waiting for "${line}"; log so far:\n  ${world.entries.join("\n  ")}`);
      await wait(10);
    }
    await wait(50);
  };
  world.dispose = () => fs.rmSync(userData, { recursive: true, force: true });
  return world;
}

const cases = [];
const test = (name, fn, collabUi = false, launchArgs) => cases.push({ name, fn, collabUi, launchArgs });

async function sharedFileTab(world, absPath = world.existing) {
  const window = world.window();
  const source = { kind: "shared", deployment: "relay", script: "script" };
  const tab = world.main.createTab(window.id, { source, launchIntent: { type: "open-shared" } });
  const sender = tab.view.webContents;
  sender.mainFrame = {};
  const event = { sender, senderFrame: sender.mainFrame };
  const record = { deployment: source.deployment, script: source.script, absPath,
    docId: "d" + "a".repeat(32), fingerprint: fileFingerprint(fs.existsSync(absPath) ? fs.readFileSync(absPath) : ""), missing: 0 };
  assert.equal(await world.main.desktopState.write(state => {
    state.sharedScripts = [{ deployment: source.deployment, script: source.script, title: "Shared", relayUrl: "wss://relay.example/", at: 1 }];
    state.sharedFileCopies = [record];
  }), true);
  const saved = await world.main.relaySetup.sharedReference(event, []);
  assert.equal(saved?.reserved, true);
  return { window, tab, event, saved, record };
}

test("a development run gives its window an icon file that exists", (world) => {
  const { win } = world.window();
  assert.ok(fs.existsSync(win.icon), win.icon);
});

for (const attached of [false, true]) {
  test(`stale recovery cleanup keeps the file copy and a newer ${attached ? "attached" : "starting"} recovery`, async world => {
    const { tab, event, saved, record } = await sharedFileTab(world);
    const pick = Promise.withResolvers();
    const write = world.main.fileCopies.write("relay/script", Buffer.from("Copy"), 0, "export", "d" + "b".repeat(32), () => pick.promise);
    const cleanup = world.main.relaySetup.sharedReference(event, [null, saved, "unavailable"]);
    try {
      event.sender.emit("did-navigate");
      await world.main.relaySetup.sharedReference(event, []);
      tab.sharedAttached = attached;
      pick.resolve(null);
      await write;
      assert.equal(await cleanup, false);
      assert.equal(tab.source.kind, "shared");
      assert.equal(tab.sharedAttached, attached);
      assert.deepEqual(world.main.fileCopies.forPath(world.existing), record);
    } finally { pick.resolve(null); await write; await cleanup; }
  }, true);
}

test("opening an associated file takes a fresh slot when recovery releases the previous tab during the file check", async world => {
  const { window, tab, event, saved, record } = await sharedFileTab(world);
  const opening = world.main.routeOpenPath(world.existing, { fromWindowId: window.id });
  assert.equal(await world.main.relaySetup.sharedReference(event, [null, saved]), true);
  const opened = await opening;
  assert.equal(opened?.where, "new-tab");
  assert.notEqual(opened.tabId, tab.id);
  assert.equal(tab.source.kind, "blank");
  assert.deepEqual(world.main.fileCopies.forPath(world.existing), record);
}, true);

for (const [state, takes] of [["is joining a shared script", false], ["has let the shared script go", true], ["reloads while it joins", true]]) for (const via of ["a second launch", "a launch that is still restoring", "Open", "its own Open"]) {
  test(`a file opened through ${via} ${takes ? "takes the blank tab" : "gets its own tab"} when the blank tab ${state}`, async world => {
    const window = world.window(), blank = world.tab(window, "T1"), contents = blank.view.webContents;
    contents.removeListener = () => {};
    if (via !== "a launch that is still restoring") world.main.finishLaunchRestore();
    const opened = await world.send(blank, "native-replica", ["open", "relay/script"]);
    assert.equal(opened.kind, "opened");
    if (state.startsWith("reloads")) contents.emit("did-navigate");
    else if (takes) assert.equal((await world.send(blank, "native-replica", ["close", "relay/script", opened.lease])).kind, "stored");
    blank.ready = true;
    if (via.endsWith("Open")) {
      const answer = await world.main.routeOpenPath(world.existing, { fromWindowId: window.id, ...(via === "its own Open" && { fromTabId: blank.id }) });
      assert.equal(answer.where, takes ? "this-tab" : "new-tab");
    } else world.app.emit("second-instance", {}, ["electron", "app", world.existing], world.userData);
    if (via === "a launch that is still restoring") world.main.finishLaunchRestore();
    await wait(50);
    const [first, second] = window.tabIds.map(id => world.main.tabs.get(id));
    assert.deepEqual([first.source, second?.source], takes ? [{ kind: "file", absPath: world.existing }, undefined] : [{ kind: "blank" }, { kind: "file", absPath: world.existing }]);
    assert.equal(world.sent.some(sent => sent.contents === contents && sent.channel === "splitpage:open-file-started"), takes && via !== "its own Open");
  }, true);
}

async function sentTo(world, tab, channel) {
  const end = Date.now() + 2000;
  for (;;) {
    const found = world.sent.find((s) => s.contents === tab.view.webContents && s.channel === channel);
    if (found) return found.payload;
    if (Date.now() > end) assert.fail(`timed out waiting for ${channel}; sent so far: ${world.sent.map((s) => s.channel).join(", ")}`);
    await wait(10);
  }
}

for (const reused of [false, true]) {
  test(`a file that is gone when it is read gives ${reused ? "the reused" : "its new"} tab back untitled, says so, and opens again later`, async (w) => {
    const rec = w.window();
    const first = w.tab(rec, "T1");
    first.ready = reused;
    const read = Promise.withResolvers();
    w.reads.set(w.existing, read);
    const opened = await w.main.routeOpenPath(w.existing, { fromWindowId: rec.id });
    assert.equal(opened?.where, reused ? "this-tab" : "new-tab");
    if (reused) assert.equal(opened.tabId, first.id);
    const failed = w.main.tabs.get(opened.tabId);
    if (!reused) w.main.flushPendingPayload(failed);
    fs.unlinkSync(w.existing);
    read.resolve();
    const requestId = await sentTo(w, failed, "splitpage:open-file-started");
    assert.equal(typeof requestId, "number");
    assert.deepEqual(await sentTo(w, failed, "splitpage:open-file-failed"), { name: "present.md", requestId });
    assert.equal(failed.source.kind, "blank", "the tab no longer holds the path");
    assert.equal(w.sent.some((s) => s.channel === "splitpage:open-file"), false);

    failed.pristine = false;
    fs.writeFileSync(w.existing, "# present\n");
    const again = await w.main.routeOpenPath(w.existing, { fromWindowId: rec.id, fromTabId: failed.id });
    assert.equal(again?.where, "new-tab", "opening the file again is not sent to the untitled tab");
    const retry = w.main.tabs.get(again.tabId);
    assert.notEqual(retry.id, failed.id);
    w.main.flushPendingPayload(retry);
    assert.equal((await sentTo(w, retry, "splitpage:open-file")).name, "present.md");
  });
}

const ASK_ONE_LEAVE = "ask You have unsaved changes [Leave without saving|Stay] If you leave now, your changes will be lost.";
const ASK_ONE_TAB = "ask You have unsaved changes [Leave without saving|Stay] If you close this tab now, your changes will be lost.";

for (const succeeds of [false, true]) {
  test(`closing an edited tab asks while its pending read will ${succeeds ? "succeed" : "fail"}`, async w => {
    const rec = w.window();
    w.tab(rec, "T1");
    const read = Promise.withResolvers();
    w.reads.set(w.existing, read);
    const opened = w.main.routeOpenPath(w.existing, { fromWindowId: rec.id });
    const tab = w.main.tabs.get(opened.tabId);
    let edited = false;
    const state = createDesktopDocumentState({
      facts: {
        running: () => true, document: () => ({ title: "Untitled Script" }), restoring: () => false,
        unsaved: () => edited, pristine: () => !edited, fileId: () => null
      },
      publish: report => w.send(tab, "set-document-state", report)
    });
    state.awaitHanded("open-file");
    w.send(tab, "renderer-ready");
    state.notify();
    edited = true;
    state.listeners().session();
    try {
      w.answers.push("cancel");
      w.main.requestCloseTab(tab.id);
      await w.until(ASK_ONE_TAB);
      assert.equal(w.main.tabs.get(tab.id), tab);
      assert.equal(w.main.routeOpenPath(w.existing, { fromWindowId: rec.id }).tabId, tab.id, "the edit leaves the pending file claimed");
    } finally {
      if (succeeds) read.resolve();
      else read.reject(new Error("read failed"));
    }
    const result = await sentTo(w, tab, succeeds ? "splitpage:open-file" : "splitpage:open-file-failed");
    assert.equal(result.name, "present.md");
  });
}

test("a file handed over while a tab still reads its own gets a new tab, and a failed read frees only its own path", async w => {
  const rec = w.window();
  w.tab(rec, "T1");
  const second = path.join(w.userData, "next.md");
  fs.writeFileSync(second, "# next\n");
  const olderRead = Promise.withResolvers();
  const newerRead = Promise.withResolvers();
  w.reads.set(w.existing, olderRead);
  w.reads.set(second, newerRead);
  const firstOpen = w.main.routeOpenPath(w.existing, { fromWindowId: rec.id });
  const tab = w.main.tabs.get(firstOpen.tabId);
  w.send(tab, "renderer-ready");

  w.main.finishLaunchRestore();
  w.app.emit("second-instance", {}, ["electron", "app", second], w.userData);
  assert.deepEqual(tab.source, { kind: "file", absPath: w.existing });
  const [newer] = fileTabsFor(w, second);
  w.send(newer, "renderer-ready");
  fs.unlinkSync(w.existing);
  olderRead.reject(new Error("read failed"));
  newerRead.resolve();
  assert.equal((await sentTo(w, newer, "splitpage:open-file")).name, "next.md");
  await sentTo(w, tab, "splitpage:open-file-failed");
  w.send(tab, "set-document-state", { fileId: null });
  assert.equal(w.main.routeOpenPath(second, { fromWindowId: rec.id }).where, "other-tab", "the newer path is still claimed");
  w.reads.delete(w.existing);
  fs.writeFileSync(w.existing, "# present\n");
  assert.notEqual(w.main.routeOpenPath(w.existing, { fromWindowId: rec.id }).where, "other-tab", "the failed path can be opened again");
});

test("a read left over from a page that crashed cannot fail the file its new page is opening", async w => {
  const rec = w.window();
  w.tab(rec, "T1");
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  w.reads.set(w.existing, first);
  const tab = w.main.tabs.get(w.main.routeOpenPath(w.existing, { fromWindowId: rec.id }).tabId);
  w.send(tab, "renderer-ready");
  tab.view.webContents.reload = () => {};
  tab.view.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  w.reads.set(w.existing, second);
  w.send(tab, "renderer-ready");
  first.reject(new Error("read failed"));
  await wait(20);
  second.resolve();
  assert.equal((await sentTo(w, tab, "splitpage:open-file")).name, "present.md");
  assert.equal(w.sent.some(s => s.channel === "splitpage:open-file-failed"), false);
  assert.deepEqual(tab.source, { kind: "file", absPath: w.existing });
});

test("the page settling a failure already sent cannot clear a file claimed since then", async w => {
  const rec = w.window();
  w.tab(rec, "T1");
  const second = path.join(w.userData, "next.md");
  fs.writeFileSync(second, "# next\n");
  const read = Promise.withResolvers();
  w.reads.set(w.existing, read);
  const opened = w.main.routeOpenPath(w.existing, { fromWindowId: rec.id });
  const tab = w.main.tabs.get(opened.tabId);
  w.send(tab, "renderer-ready");
  fs.unlinkSync(w.existing);
  read.resolve();
  const failed = await sentTo(w, tab, "splitpage:open-file-failed");

  w.main.finishLaunchRestore();
  w.app.emit("second-instance", {}, ["electron", "app", second], w.userData);
  assert.equal(w.main.routeOpenPath(second, { fromWindowId: rec.id }).where, "other-tab");
  w.send(tab, "set-document-state", { fileId: null, openRequestId: failed.requestId });
  assert.equal(w.main.routeOpenPath(second, { fromWindowId: rec.id }).where, "other-tab");
  await sentTo(w, tab, "splitpage:open-file");
});

const fileTabsFor = (w, absPath) => [...w.main.tabs.values()].filter((t) => t.source.kind === "file" && t.source.absPath === absPath);
const sentCount = (w, tab, channel) => w.sent.filter((s) => s.contents === tab.view.webContents && s.channel === channel).length;

for (const via of ["second-instance", "open-file"]) {
  test(`a file handed over by ${via} while startup restore is pending opens once, after restore`, async (w) => {
    const second = path.join(w.userData, "next.md");
    fs.writeFileSync(second, "# next\n");
    if (via === "open-file") w.app.isReady = () => true;
    const deliver = (file) => via === "second-instance"
      ? w.app.emit("second-instance", {}, ["electron", "app", file], w.userData)
      : w.app.emit("open-file", makeEvent(), file);
    deliver(w.existing);
    deliver(second);
    assert.equal(w.main.tabs.size, 0, "nothing opens before restore has made a window");
    const rec = w.window();
    w.main.finishLaunchRestore();
    const opened = [w.existing, second].map((file) => fileTabsFor(w, file));
    assert.deepEqual(opened.map((list) => list.length), [1, 1]);
    assert.ok(opened.every(([tab]) => tab.windowId === rec.id));
    assert.deepEqual([...w.main.tabs.values()].map((t) => t.source.absPath), [w.existing, second], "in arrival order");
    w.main.finishLaunchRestore();
    for (const [tab] of opened) w.send(tab, "renderer-ready");
    for (const [tab] of opened) assert.equal((await sentTo(w, tab, "splitpage:open-file")).name, path.basename(tab.source.absPath));
    assert.equal(w.main.tabs.size, 2);
    assert.deepEqual(opened.map(([tab]) => sentCount(w, tab, "splitpage:open-file-started")), [1, 1]);
  });
}

test("a file handed over while startup restore is pending opens in the restored blank tab", async (w) => {
  w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
  const rec = w.window();
  const blank = w.tab(rec, "T1");
  w.main.finishLaunchRestore();
  assert.deepEqual([...w.main.tabs.keys()], [blank.id], "no second tab beside the blank one");
  assert.deepEqual(blank.source, { kind: "file", absPath: w.existing });
  w.send(blank, "renderer-ready");
  assert.equal((await sentTo(w, blank, "splitpage:open-file")).name, "present.md");
  assert.equal(sentCount(w, blank, "splitpage:open-file-started"), 1);
});

test("missing and non-script files handed over by a second instance are named in one notice, and the rest open", async (w) => {
  const rec = w.window();
  w.main.finishLaunchRestore();
  fs.writeFileSync(path.join(w.userData, "report.pdf"), "x");
  w.app.emit("second-instance", {}, ["electron", "app", w.gone, "report.pdf", w.existing], w.userData);
  assert.equal(fileTabsFor(w, w.existing).length, 1);
  assert.equal(w.notices.length, 1);
  assert.equal(w.notices[0].parent, rec.win);
  assert.equal(w.notices[0].options.message, "Could not open 2 files.");
  assert.equal(w.notices[0].options.detail,
    "gone.md isn't there any more — it may have been moved or deleted.\nreport.pdf isn't a file type Splitpage opens.");
  w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
  assert.equal(w.notices.length, 1, "a file that opens adds no notice");
});

test("a missing file handed over while startup restore is pending is named once restore has made a window", async (w) => {
  w.app.emit("second-instance", {}, ["electron", "app", w.gone], w.userData);
  assert.equal(w.notices.length, 0);
  const rec = w.window();
  w.tab(rec, "T1");
  w.main.finishLaunchRestore();
  assert.deepEqual(w.notices.map(({ parent, options }) => [parent, options.message, options.detail]),
    [[rec.win, "Could not open gone.md.", "gone.md isn't there any more — it may have been moved or deleted."]]);
  w.main.finishLaunchRestore();
  assert.equal(w.notices.length, 1);
});

test("missing and non-script files Splitpage is started with are named in one notice after restore, and the rest open", async (w) => {
  assert.equal(w.notices.length, 0);
  w.main.restoreSessionAtLaunch();
  w.main.finishLaunchRestore();
  assert.equal(fileTabsFor(w, w.existing).length, 1);
  const [rec] = w.main.windowsById.values();
  assert.deepEqual(w.notices.map(({ parent, options }) => [parent, options.message, options.detail]), [[
    rec.win, "Could not open 2 files.",
    "gone.md isn't there any more — it may have been moved or deleted.\nreport.pdf isn't a file type Splitpage opens."
  ]]);
  w.main.finishLaunchRestore();
  assert.equal(w.notices.length, 1);
}, false, (w) => [w.gone, path.join(w.userData, "report.pdf"), w.existing]);

test("a refusal named while its window is still hidden waits until that window is shown", async (w) => {
  w.app.emit("second-instance", {}, ["electron", "app", w.gone], w.userData);
  const rec = w.window();
  rec.win.visible = false;
  w.tab(rec, "T1");
  w.main.finishLaunchRestore();
  assert.equal(w.notices.length, 0);
  rec.win.visible = true;
  rec.win.emit("show");
  assert.deepEqual(w.notices.map(({ parent, options }) => [parent, options.message]),
    [[rec.win, "Could not open gone.md."]]);
});

test("a file handed over by a second instance after startup restore opens at once", async (w) => {
  const rec = w.window();
  w.main.finishLaunchRestore();
  w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
  const [tab] = fileTabsFor(w, w.existing);
  assert.equal(tab?.windowId, rec.id);
  w.send(tab, "renderer-ready");
  assert.equal((await sentTo(w, tab, "splitpage:open-file")).name, "present.md");
  assert.equal(sentCount(w, tab, "splitpage:open-file-started"), 1);
});

test("a blank tab that asks where to open a file is answered this tab and is not also sent the file", async (w) => {
  const rec = w.window();
  const asking = w.tab(rec, "T1");
  asking.ready = true;
  const answer = await w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(w.existing) });
  assert.deepEqual(answer, { where: "this-tab" });
  assert.deepEqual(asking.source, { kind: "file", absPath: w.existing });
  await wait(50);
  assert.deepEqual(w.sent.filter((s) => s.contents === asking.view.webContents && /open-file/.test(s.channel)), []);
});

test("a blank tab whose own open fails after a this-tab answer releases the file, and a later open of it opens", async (w) => {
  const rec = w.window();
  const asking = w.tab(rec, "T1");
  asking.ready = true;
  w.main.finishLaunchRestore();
  const answer = await w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(w.existing) });
  assert.deepEqual(answer, { where: "this-tab" });
  assert.deepEqual(asking.source, { kind: "file", absPath: w.existing });
  w.send(asking, "set-document-state", { title: "Untitled Script", dirty: false, pristine: true, docId: null, fileId: null });
  assert.deepEqual(asking.source, { kind: "blank" });
  w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
  const [tab] = fileTabsFor(w, w.existing);
  assert.equal(tab?.id, asking.id);
  assert.equal((await sentTo(w, asking, "splitpage:open-file")).name, "present.md");
});

test("an edited tab that asks where to open a file is answered a new tab, and the new tab is sent the file", async (w) => {
  const rec = w.window();
  const asking = w.tab(rec, "T1");
  asking.ready = true;
  asking.pristine = false;
  const answer = await w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(w.existing) });
  assert.deepEqual(answer, { where: "new-tab" });
  const [target] = fileTabsFor(w, w.existing);
  assert.notEqual(target.id, asking.id);
  w.send(target, "renderer-ready");
  assert.equal((await sentTo(w, target, "splitpage:open-file")).name, "present.md");
  assert.equal(sentCount(w, target, "splitpage:open-file-started"), 1);
  assert.deepEqual(w.sent.filter((s) => s.contents === asking.view.webContents && /open-file/.test(s.channel)), []);
});

function linkTo(w) {
  const linked = path.join(w.userData, "linked");
  fs.symlinkSync(w.userData, linked, "junction");
  return path.join(linked, path.basename(w.existing));
}

for (const openThroughLink of [false, true]) {
  test(`a file another tab has open is found when ${openThroughLink ? "that tab" : "the new open"} goes through a folder link`, async (w) => {
    const rec = w.window();
    const linked = linkTo(w);
    const [first, second] = openThroughLink ? [linked, w.existing] : [w.existing, linked];
    const { tabId } = w.main.routeOpenPath(first, { fromWindowId: rec.id });
    const holder = w.main.tabs.get(tabId);
    const asking = w.tab(w.window(), "T2");
    asking.ready = true;
    const count = w.main.tabs.size;
    assert.deepEqual(await w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(second) }), { where: "other-tab" });
    assert.deepEqual(asking.source, { kind: "blank" });
    assert.deepEqual(await w.send(holder, "route-open", { kind: "file", fileId: w.main.fileIds.register(second) }), { where: "this-tab" }, "its own tab is not refused");
    w.main.finishLaunchRestore();
    w.app.emit("second-instance", {}, ["electron", "app", second], w.userData);
    assert.equal(w.main.tabs.size, count, "a file handed over by the system goes to that tab too");
    assert.deepEqual(holder.source, { kind: "file", absPath: first });
    assert.deepEqual(w.notices, []);
    w.main.requestCloseTab(holder.id);
    await w.until("closed W1");
    assert.deepEqual(await w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(second) }), { where: "this-tab" }, "a closed tab holds nothing");
  });
}

test("a tab restored on a file is found through a folder link before its page is made", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2], active: 2 }]);
  const linked = path.join(path.dirname(linkTo(w)), path.basename(r.paths[0]));
  assert.equal(w.main.routeOpenPath(linked, { fromWindowId: r.rec(0).id }).tabId, restoreId(1));
  assert.equal(w.main.tabs.size, 2);
});

test("a file handed over through a folder link before the launch finishes goes to the tab that has it open", async (w) => {
  const blank = w.tab(w.window(), "T1");
  w.main.activateTab(blank.id);
  const { tabId } = w.main.routeOpenPath(w.existing, { fromWindowId: w.window().id });
  const linked = linkTo(w);
  const count = w.main.tabs.size;
  w.app.emit("second-instance", {}, ["electron", "app", linked], w.userData);
  w.main.finishLaunchRestore();
  assert.equal(w.main.tabs.size, count);
  assert.deepEqual(blank.source, { kind: "blank" }, "the untitled tab does not take the file");
  assert.deepEqual([...w.main.tabs.values()].filter((tab) => tab.source.kind === "file").map((tab) => tab.id), [tabId]);
});

test("a tab that keeps a shared script's file copy is found by the file's real path after a restart", async (w) => {
  const linked = linkTo(w);
  const { window, tab, record } = await sharedFileTab(w, linked);
  tab.sharedAttached = true;
  const written = await w.main.fileCopies.write("relay/script", Buffer.from("Copy"), 0, "check", record.docId, async () => null);
  assert.equal(written.kind, "file-copy-written");
  assert.equal(await w.main.fileCopies.forget("relay/script"), true);
  tab.sharedAttached = false;
  await w.send(tab, "set-document-state", { fileId: written.id });
  assert.deepEqual(tab.source, { kind: "file", absPath: linked });
  assert.equal((await w.main.routeOpenPath(w.existing, { fromWindowId: window.id })).tabId, tab.id);
  assert.equal(w.main.tabs.size, 1);
}, true);

test("a new file copy of a shared script is refused for a file another tab has open through a folder link", async (w) => {
  const { window, record } = await sharedFileTab(w, w.gone);
  const linked = linkTo(w);
  w.main.routeOpenPath(w.existing, { fromWindowId: window.id });
  const before = fs.readFileSync(w.existing);
  const copy = (absPath) => w.main.fileCopies.write("relay/script", Buffer.from("Copy"), 0, "new", "d" + "b".repeat(32), async () => absPath);
  assert.deepEqual(await copy(linked), { kind: "file-copy-problem", problem: "unavailable" });
  assert.deepEqual(fs.readFileSync(w.existing), before);
  assert.deepEqual(w.main.fileCopies.forPath(w.gone), record);
  assert.equal((await copy(path.join(path.dirname(linked), "free.splitpage"))).kind, "file-copy-written");
}, true);

async function untilShown(w, window, tab) {
  const end = Date.now() + 2000;
  while (window.activeTabId !== tab.id) {
    if (Date.now() > end) assert.fail(`timed out waiting for the shared tab; the window shows ${w.tagOf(window.activeTabId)}`);
    await wait(10);
  }
}

for (const launch of [false, true]) {
  test("an alias moved away from a shared copy opens the new script, launch " + launch, async w => {
    const linked = linkTo(w);
    const { window, tab } = await sharedFileTab(w);
    await w.main.fileCopies.readIdentities();
    assert.equal((await w.main.routeOpenPath(linked, { fromWindowId: window.id })).tabId, tab.id);
    const target = path.join(w.userData, "new-target");
    fs.mkdirSync(target);
    fs.unlinkSync(path.dirname(linked));
    fs.symlinkSync(target, path.dirname(linked), "junction");
    fs.writeFileSync(linked, "{}");
    if (launch) {
      w.app.emit("second-instance", {}, ["electron", "app", linked], w.userData);
      w.main.finishLaunchRestore();
    } else await w.main.routeOpenPath(linked, { fromWindowId: window.id });
    assert.equal(fileTabsFor(w, linked).length, 1);
    assert.equal(w.main.fileCopies.forPath(linked), undefined);
  }, true);
}

test("a recorded folder link moved away from a real path no longer owns that path", async w => {
  const linked = linkTo(w);
  const { window } = await sharedFileTab(w, linked);
  await w.main.fileCopies.readIdentities();
  assert.ok(w.main.fileCopies.forPath(w.existing));
  const target = path.join(w.userData, "new-target");
  fs.mkdirSync(target);
  fs.unlinkSync(path.dirname(linked));
  fs.symlinkSync(target, path.dirname(linked), "junction");
  fs.writeFileSync(linked, "{}");
  await w.main.routeOpenPath(w.existing, { fromWindowId: window.id });
  assert.equal(fileTabsFor(w, w.existing).length, 1);
  assert.equal(w.main.fileCopies.forPath(w.existing), undefined);
}, true);

for (const recordedThroughLink of [false, true]) {
  test(`a shared script's file opens the shared script when ${recordedThroughLink ? "its record" : "the open"} goes through a folder link`, async (w) => {
    const linked = linkTo(w);
    const [recorded, asked] = recordedThroughLink ? [linked, w.existing] : [w.existing, linked];
    const { window, tab, record } = await sharedFileTab(w, recorded);
    await w.main.fileCopies.readIdentities();
    assert.deepEqual(await w.main.routeOpenPath(asked, { fromWindowId: window.id }), { where: "other-tab", tabId: tab.id });
    w.main.finishLaunchRestore();
    const other = w.tab(window, "T2");
    w.main.activateTab(other.id);
    assert.equal(window.activeTabId, other.id);
    const count = w.main.tabs.size;
    w.app.emit("second-instance", {}, ["electron", "app", asked], w.userData);
    await untilShown(w, window, tab);
    assert.equal(w.main.tabs.size, count);
    assert.deepEqual(fileTabsFor(w, asked), []);
    assert.deepEqual(w.main.fileCopies.forPath(asked), record);
  }, true);

  test(`a file handed over at launch opens the shared script when ${recordedThroughLink ? "its record" : "the open"} goes through a folder link`, async (w) => {
    const linked = linkTo(w);
    const [recorded, asked] = recordedThroughLink ? [linked, w.existing] : [w.existing, linked];
    const { window, tab } = await sharedFileTab(w, recorded);
    await w.main.fileCopies.readIdentities();
    const blank = w.tab(window, "T2");
    w.main.activateTab(blank.id);
    assert.equal(window.activeTabId, blank.id);
    const count = w.main.tabs.size;
    w.app.emit("second-instance", {}, ["electron", "app", asked], w.userData);
    w.main.finishLaunchRestore();
    await untilShown(w, window, tab);
    assert.equal(w.main.tabs.size, count);
    assert.deepEqual(blank.source, { kind: "blank" }, "the untitled tab does not take the file");
  }, true);
}

for (const launch of [false, true]) {
  const open = async (w, rec) => {
    if (!launch) return w.main.routeOpenPath(w.existing, { fromWindowId: rec.id });
    w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
    w.main.finishLaunchRestore();
  };

  test("a file a shared script is writing opens in no tab, launch " + launch, async w => {
    const rec = w.window();
    const blank = w.tab(rec, "T1");
    blank.ready = true;
    const asked = [];
    w.main.fileCopies.reserved = file => { asked.push(file); return true; };
    assert.equal(await open(w, rec) ?? null, null);
    assert.deepEqual(asked, [w.existing]);
    assert.equal(w.main.tabs.size, 1);
    assert.deepEqual(blank.source, { kind: "blank" });
  }, true);

  test("opening a file whose tab is about to close calls that close off, launch " + launch, async w => {
    const rec = w.window();
    const holder = w.tab(rec, "T1", { file: w.existing });
    const other = w.tab(rec, "T2");
    w.main.activateTab(other.id);
    holder.closeKeepingDraft = true;
    rec.closeKeepingDrafts = true;
    const answer = await open(w, rec);
    if (!launch) assert.deepEqual(answer, { where: "other-tab", tabId: holder.id });
    assert.deepEqual([holder.closeKeepingDraft, rec.closeKeepingDrafts], [false, false]);
    assert.equal(rec.activeTabId, holder.id);
    assert.equal(w.main.tabs.size, 2);
    assert.deepEqual(other.source, { kind: "blank" });
  });
}

test("a file another tab is still saving for the first time is refused with a notice, and opens once that save lets go", async (w) => {
  const holder = w.tab(w.window(), "T1");
  const rec = w.window();
  const asking = w.tab(rec, "T2");
  asking.ready = true;
  const picks = w.main.savePicks;
  assert.equal(await picks.claim(picks.ticket(holder.id), w.existing, true, () => "held"), "held");
  const ask = (file) => w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(file) });
  assert.deepEqual(await ask(w.existing), { where: "cancelled" });
  assert.deepEqual(w.notices.map(({ parent, options }) => [parent, options.message, options.detail]), [[rec.win,
    "present.md is being saved from another tab.",
    "That tab has a save to this file that has not finished. Open it again once that save is done."]]);
  assert.equal(w.main.tabs.size, 2, "no tab is made for it");
  assert.deepEqual(asking.source, { kind: "blank" });
  assert.deepEqual(await ask(linkTo(w)), { where: "cancelled" }, "nor through a folder link");
  picks.release(holder.id, "held");
  assert.deepEqual(await ask(w.existing), { where: "this-tab" });
  assert.equal(w.notices.length, 2);
});

test("the tab that is saving a file may open it in place, and is told when it would open in a new tab", async (w) => {
  const rec = w.window();
  const holder = w.tab(rec, "T1");
  holder.ready = true;
  const picks = w.main.savePicks;
  await picks.claim(picks.ticket(holder.id), w.existing, true, () => "held");
  const ask = () => w.send(holder, "route-open", { kind: "file", fileId: w.main.fileIds.register(w.existing) });
  holder.pristine = false;
  assert.deepEqual(await ask(), { where: "cancelled" });
  assert.deepEqual(w.notices.map(({ options }) => options.message), ["present.md is being saved from this tab."]);
  assert.equal(w.main.tabs.size, 1);
  holder.pristine = true;
  assert.deepEqual(await ask(), { where: "this-tab" });
  assert.equal(w.notices.length, 1);
});

const restoreId = (n) => String(n).repeat(32);
const readState = (w) => JSON.parse(fs.readFileSync(path.join(w.userData, "desktop-state.json"), "utf8"));

for (const [how, leave] of [
  ["closing the last window", (w, window) => window.win.close()],
  ["quitting", (w) => w.app.quit()],
  ["ending the Windows session", (w, window) => window.win.emit("session-end")]
]) {
  test(`${how} straight after a move keeps the window's final place`, async (w) => {
    const window = w.window();
    w.tab(window, "blank");
    await w.main.persistShellState();
    const moved = { x: 220, y: 130, width: 1400, height: 900 };
    window.win.getBounds = () => ({ ...moved });
    window.win.emit("move");
    leave(w, window);
    assert.deepEqual(readState(w).windows[0].bounds, moved);
  });
}
const withPage = (w) => [...w.main.tabs.values()].filter((t) => t.view).map((t) => t.id);

async function restored(w, windows, files = 4) {
  const r = savedSession(w, windows, files);
  w.main.restoreSessionAtLaunch();
  const waiting = () => [...w.main.windowsById.values()].some((r) => !w.main.tabs.get(r.activeTabId)?.view);
  for (let i = 0; i < 400 && waiting(); i++) await wait(10);
  assert.equal(waiting(), false, "each window's shown tab has its page once its file has answered");
  await new Promise((answered) => w.main.unreachableTabs.afterCheck(answered));
  return r;
}

function savedSession(w, windows, files = 4, folder = w.userData) {
  const paths = Array.from({ length: files }, (_, i) => path.join(folder, `restore-${i + 1}.md`));
  for (const [i, file] of paths.entries()) fs.writeFileSync(file, `# restore ${i + 1}\n`);
  const tabOf = (n) => ({ tabId: restoreId(n), source: { kind: "file", absPath: paths[n - 1] }, lastKnownTitle: `Saved ${n}` });
  fs.writeFileSync(path.join(w.userData, "desktop-state.json"), JSON.stringify({
    version: 2, recents: [],
    windows: windows.map(({ tabs, active }, i) => ({ windowId: "ab"[i].repeat(32), bounds: null, maximized: false, activeTabId: restoreId(active), tabs: tabs.map(tabOf) }))
  }));
  for (let n = 1; n <= files; n++) w.tags.set(restoreId(n), `R${n}`);
  return { paths, tab: (n) => w.main.tabs.get(restoreId(n)), rec: (i) => w.main.windowsById.get("ab"[i].repeat(32)) };
}

async function withStat(answer, run) {
  const stat = fs.promises.stat;
  fs.promises.stat = (target, ...args) => answer(String(target), () => stat(target, ...args));
  try { await run(); } finally { fs.promises.stat = stat; }
}
const offline = () => Promise.reject(Object.assign(new Error("EIO: i/o error"), { code: "EIO" }));
const noticesOf = (w) => w.sent.filter((s) => s.channel === "splitpage:restore-notice");

test("a file named at launch goes to the restored tab that holds it through a folder link", async (w) => {
  savedSession(w, [{ tabs: [1, 2], active: 2 }], 2, path.dirname(linkTo(w)));
  w.main.restoreSessionAtLaunch();
  w.main.finishLaunchRestore();
  await wait(100);
  assert.deepEqual([...w.main.tabs.keys()], [1, 2].map(restoreId));
  assert.equal([...w.main.windowsById.values()][0].activeTabId, restoreId(1));
}, false, (w) => {
  const named = path.join(w.userData, "restore-1.md");
  fs.writeFileSync(named, "# restore 1\n");
  return [named];
});

test("the window that holds a file named at launch takes the focus, whichever window is drawn first", async (w) => {
  const { rec } = savedSession(w, [{ tabs: [1], active: 1 }, { tabs: [2], active: 2 }], 2);
  w.main.restoreSessionAtLaunch();
  w.main.finishLaunchRestore();
  await wait(100);
  const shown = [];
  for (const [name, { win }] of [["other", rec(0)], ["asked for", rec(1)]]) {
    win.show = () => shown.push(name + " in front");
    win.showInactive = () => shown.push(name + " behind");
  }
  for (const { win } of [rec(0), rec(1)]) win.webContents.emit("did-fail-load");
  assert.deepEqual(shown, ["other behind", "asked for in front"]);
  assert.deepEqual([rec(0), rec(1)].map(({ id }) => !!w.main.shellStateForWindow(id).behind), [true, false]);
}, false, (w) => {
  const named = path.join(w.userData, "restore-2.md");
  fs.writeFileSync(named, "# restore 2\n");
  return [named];
});

test("a second start before the restored files have answered goes to the tab that holds its file through a folder link", async (w) => {
  savedSession(w, [{ tabs: [1, 2], active: 2 }], 2, path.dirname(linkTo(w)));
  await withStat(async (_target, stat) => { await wait(50); return stat(); }, async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    w.app.emit("second-instance", {}, ["electron", "app", path.join(w.userData, "restore-1.md")], w.userData);
    await wait(300);
  });
  assert.deepEqual([...w.main.tabs.keys()], [1, 2].map(restoreId));
  assert.equal([...w.main.windowsById.values()][0].activeTabId, restoreId(1));
});

test("a tab whose drive comes back after its file was opened under another spelling gives way to that tab", async (w) => {
  const r = savedSession(w, [{ tabs: [1, 2], active: 1 }], 2, path.dirname(linkTo(w)));
  let back = () => {};
  await withStat((target, stat) => target === r.paths[0] ? new Promise((resolve) => { back = () => resolve(stat()); }) : stat(), async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    await wait(2200);
    const opened = w.main.routeOpenPath(path.join(w.userData, "restore-1.md"), { fromWindowId: r.rec(0).id });
    assert.equal(opened.where, "new-tab", "nothing can tell yet that the two are one file");
    w.main.activateTab(restoreId(1));
    back();
    await wait(50);
    assert.deepEqual([...w.main.tabs.keys()], [restoreId(2), opened.tabId]);
    assert.equal(r.rec(0).activeTabId, opened.tabId);
  });
});

const linkedSession = (w, tabs, active) => savedSession(w, [{ tabs, active }], 2, path.dirname(linkTo(w)));
const tryAgain = (w) => {
  for (const { webContents } of w.views) webContents.emit("will-navigate", makeEvent(), "splitpage-retry:");
};

test("Try again on a tab whose file was opened under another spelling gives way to that tab", async (w) => {
  const r = linkedSession(w, [1, 2], 1);
  let opened;
  await withStat((target, stat) => target === r.paths[0] ? offline() : stat(), async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    await wait(100);
    opened = w.main.routeOpenPath(path.join(w.userData, "restore-1.md"), { fromWindowId: r.rec(0).id });
    w.main.activateTab(restoreId(1));
  });
  tryAgain(w);
  await wait(100);
  assert.deepEqual([...w.main.tabs.keys()], [restoreId(2), opened.tabId]);
  assert.equal(r.rec(0).activeTabId, opened.tabId);
  await w.main.persistShellState();
  assert.equal(readState(w).windows[0].tabs.length, 2);
});

test("a tab whose file is opened under another spelling while its drive is being asked gives way to that tab", async (w) => {
  const r = linkedSession(w, [1, 2], 1);
  await withStat(async (_target, stat) => { await wait(50); return stat(); }, async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    const opened = w.main.routeOpenPath(path.join(w.userData, "restore-1.md"), { fromWindowId: r.rec(0).id });
    assert.equal(opened.where, "new-tab");
    await wait(300);
    assert.deepEqual([...w.main.tabs.keys()], [restoreId(2), opened.tabId]);
  });
});

for (const active of [1, 2]) {
  test(`two tabs saved on one file under two spellings come back as one, shown when tab ${active} was`, async (w) => {
    const r = linkedSession(w, [1, 2], active);
    const file = path.join(w.userData, "desktop-state.json");
    const state = readState(w);
    state.windows[0].tabs[1].source.absPath = path.join(w.userData, "restore-1.md");
    fs.writeFileSync(file, JSON.stringify(state));
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    await wait(100);
    const [only, ...more] = w.main.tabs.values();
    assert.deepEqual(more, []);
    assert.equal(r.rec(0).activeTabId, only.id);
    assert.ok(only.view);
  });
}

test("a file queued during the restore leaves a blank tab someone has typed in alone", async (w) => {
  const r = savedSession(w, [{ tabs: [1], active: 1 }], 1);
  await withStat(async (_target, stat) => { await wait(50); return stat(); }, async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    const typed = w.tab(r.rec(0), "T1");
    typed.ready = true;
    typed.pristine = false;
    w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
    await wait(300);
    assert.deepEqual(typed.source, { kind: "blank" });
    assert.equal(fileTabsFor(w, w.existing).length, 1);
  });
});

test("a file queued during the restore leaves a shown tab that still reads its own file alone", async (w) => {
  const r = savedSession(w, [{ tabs: [1, 2], active: 1 }], 2);
  const read = Promise.withResolvers();
  w.reads.set(r.paths[0], read);
  await withStat((target, stat) => target === r.paths[1] ? wait(100).then(stat) : stat(), async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
    await wait(50);
    w.send(r.tab(1), "renderer-ready");
    await wait(200);
  });
  assert.deepEqual(r.tab(1).source, { kind: "file", absPath: r.paths[0] });
  assert.equal(fileTabsFor(w, w.existing).length, 1);
  read.resolve();
  assert.equal((await sentTo(w, r.tab(1), "splitpage:open-file")).name, "restore-1.md");
});

test("a second start during the restore opens its file in the window in use", async (w) => {
  const r = savedSession(w, [{ tabs: [1], active: 1 }, { tabs: [2], active: 2 }], 2);
  await withStat(async (_target, stat) => { await wait(50); return stat(); }, async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    r.rec(1).win.emit("focus");
    w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
    await wait(300);
  });
  assert.equal(fileTabsFor(w, w.existing)[0].windowId, r.rec(1).id);
});

test("a tab opening at launch takes the keyboard, and one opening late takes it only in a window in use", async (w) => {
  for (const [late, inUse, takes] of [[false, false, true], [true, false, false], [true, true, true]]) {
    for (const id of [...w.main.tabs.keys()]) w.main.tabs.delete(id);
    w.main.windowsById.clear();
    const r = savedSession(w, [{ tabs: [1], active: 1 }], 1);
    let back = () => {};
    await withStat((target, stat) => late && target === r.paths[0] ? new Promise((resolve) => { back = () => resolve(stat()); }) : stat(), async () => {
      w.main.restoreSessionAtLaunch();
      r.rec(0).win.isFocused = () => inUse;
      await wait(late ? 2200 : 100);
      back();
      await wait(50);
    });
    assert.ok(r.tab(1).view);
    assert.equal(w.focused.includes(r.tab(1).view.webContents), takes, JSON.stringify({ late, inUse }));
  }
});

test("the notice of a deleted file waits past an unreachable tab for the first page that is shown", async (w) => {
  const r = savedSession(w, [{ tabs: [1, 2, 3], active: 1 }]);
  fs.unlinkSync(r.paths[1]);
  await withStat((target, stat) => target === r.paths[0] ? offline() : stat(), async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    await wait(100);
  });
  assert.equal(r.tab(2), undefined);
  assert.equal(r.tab(1).view, null);
  assert.deepEqual(noticesOf(w), []);
  w.main.activateTab(restoreId(3));
  w.send(r.tab(3), "renderer-ready");
  assert.deepEqual(noticesOf(w).map((s) => [s.contents === r.tab(3).view.webContents, s.payload]),
    [[true, { skipped: [{ name: "restore-2.md", reason: "missing" }] }]]);
});

test("with an unreachable tab shown, Open, Paste, Settings and User guide work in a new blank tab and Save stays inert", async (w) => {
  const r = savedSession(w, [{ tabs: [1], active: 1 }], 1);
  w.main.buildMenu();
  const items = w.menu.flatMap((menu) => Array.isArray(menu.submenu) ? menu.submenu : []);
  const click = (label) => items.find((item) => item.label === label).click();
  const commands = () => w.sent.filter((s) => s.channel === "splitpage:menu-command");
  await withStat(offline, async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    await wait(100);
  });
  click("Save");
  assert.equal(w.main.tabs.size, 1);
  for (const [label, command] of [["Open…", "open"], ["Paste a script…", "paste"], ["Settings…", "settings"], ["User guide", "help"]]) {
    w.main.activateTab(restoreId(1));
    w.sent.length = 0;
    click(label);
    const fresh = w.main.tabs.get(r.rec(0).activeTabId);
    assert.equal(fresh.source.kind, "blank", label);
    assert.deepEqual(commands(), [], "its page is not there yet");
    w.send(fresh, "renderer-ready");
    w.send(fresh, "renderer-ready");
    assert.deepEqual(commands().map((s) => [s.contents === fresh.view.webContents, s.payload]), [[true, command]]);
  }
  click("Save");
  assert.equal(commands().at(-1).payload, "save", "a tab with a page gets every command");
});

for (const via of ["a second start", "a start queued during the restore"]) {
  test(`opening an unreachable tab's file through ${via} once its drive is back opens it in that tab`, async (w) => {
    const r = savedSession(w, [{ tabs: [1, 2], active: 1 }], 2);
    await withStat(offline, async () => {
      w.main.restoreSessionAtLaunch();
      if (via === "a second start") w.main.finishLaunchRestore();
      else w.app.emit("second-instance", {}, ["electron", "app", r.paths[0]], w.userData);
      await wait(100);
      assert.equal(r.tab(1).view, null);
    });
    if (via === "a second start") w.app.emit("second-instance", {}, ["electron", "app", r.paths[0]], w.userData);
    else w.main.finishLaunchRestore();
    assert.equal(w.main.tabs.size, 2);
    assert.ok(r.tab(1).view);
    w.send(r.tab(1), "renderer-ready");
    assert.equal((await sentTo(w, r.tab(1), "splitpage:open-file")).name, "restore-1.md");
  });
}

test("a restored tab enters Recent only once its file is known to be there", async (w) => {
  const r = savedSession(w, [{ tabs: [1, 2, 3, 4], active: 4 }]);
  fs.unlinkSync(r.paths[0]);
  await withStat((target, stat) => target === r.paths[1] ? offline() : stat(), async () => {
    w.main.restoreSessionAtLaunch();
    w.main.finishLaunchRestore();
    await wait(100);
  });
  await w.main.persistShellState();
  assert.deepEqual(readState(w).recents.map((x) => x.absPath), [r.paths[2]]);
});

test("restore makes a page for each window's active tab only and keeps every tab, title, claim and order", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2], active: 2 }, { tabs: [3, 4], active: 3 }]);
  assert.deepEqual(withPage(w), [restoreId(2), restoreId(3)]);
  assert.deepEqual([r.rec(0).tabIds, r.rec(1).tabIds], [[1, 2].map(restoreId), [3, 4].map(restoreId)]);
  assert.deepEqual(w.main.shellStateForWindow(r.rec(0).id).tabs.map((t) => [t.tabId, t.title]).at(0), [restoreId(1), "Saved 1"]);
  const before = readState(w);
  assert.deepEqual(before.windows.map((x) => [x.activeTabId, x.tabs.map((t) => [t.tabId, t.source.absPath])]), [
    [restoreId(2), [1, 2].map((n) => [restoreId(n), r.paths[n - 1]])],
    [restoreId(3), [3, 4].map((n) => [restoreId(n), r.paths[n - 1]])]
  ]);
  assert.equal(before.windows[0].tabs[0].lastKnownTitle, "Saved 1");
  assert.deepEqual(before.recents.map((x) => x.absPath).sort(), [r.paths[0], r.paths[3]], "a tab without a page is still a recent document");
});

test("a restored tab with a draft gets its page at once", async (w) => {
  w.kept.add(restoreId(1));
  await restored(w, [{ tabs: [1, 2, 3], active: 3 }]);
  assert.deepEqual(withPage(w), [restoreId(1), restoreId(3)]);
});

test("showing deferred tabs quickly makes one page each and sends each its own file once", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2, 3], active: 3 }]);
  for (const n of [1, 2, 1, 2, 1]) w.main.activateTab(restoreId(n));
  w.main.cycleTab(r.rec(0).id, 1);
  assert.equal(r.rec(0).activeTabId, restoreId(2));
  assert.deepEqual(withPage(w).sort(), [1, 2, 3].map(restoreId));
  for (const n of [2, 1]) {
    w.send(r.tab(n), "renderer-ready");
    assert.equal((await sentTo(w, r.tab(n), "splitpage:open-file")).name, `restore-${n}.md`);
    w.send(r.tab(n), "renderer-ready");
    assert.equal(sentCount(w, r.tab(n), "splitpage:open-file-started"), 1);
  }
});

test("a deferred tab shown after its file changed or went missing follows the normal open", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2, 3], active: 3 }]);
  fs.writeFileSync(r.paths[0], "# changed outside\n");
  fs.unlinkSync(r.paths[1]);
  for (const n of [1, 2]) { w.main.activateTab(restoreId(n)); w.send(r.tab(n), "renderer-ready"); }
  const entry = await sentTo(w, r.tab(1), "splitpage:open-file");
  assert.equal(Buffer.from(entry.bytes).toString("utf8"), "# changed outside\n");
  assert.equal((await sentTo(w, r.tab(2), "splitpage:open-file-failed")).name, "restore-2.md");
  assert.equal(r.tab(2).source.kind, "blank");
  assert.equal(fs.existsSync(r.paths[1]), false);
});

test("opening a deferred tab's file shows that tab instead of a second one", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2], active: 2 }]);
  w.main.finishLaunchRestore();
  w.app.emit("second-instance", {}, ["electron", "app", r.paths[0]], w.userData);
  assert.equal(w.main.tabs.size, 2);
  assert.equal(r.rec(0).activeTabId, restoreId(1));
  assert.ok(r.tab(1).view);
});

test("closing a deferred tab whose file is gone asks nothing, flushes nothing and leaves the rest", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2, 3], active: 3 }]);
  fs.unlinkSync(r.paths[0]);
  w.start();
  w.main.requestCloseTab(restoreId(1));
  assert.equal(w.main.tabs.has(restoreId(1)), false);
  assert.equal(w.entries.some((line) => /^(ask|flush|view closed)/.test(line)), false);
  assert.deepEqual(withPage(w), [restoreId(3)]);
  await w.main.persistShellState();
  assert.deepEqual(readState(w).windows[0].tabs.map((t) => t.tabId), [2, 3].map(restoreId));
});

test("closing the shown tab gives the deferred neighbour its page", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2, 3], active: 3 }]);
  w.contentsTags.set(r.tab(3).view.webContents, "R3");
  w.main.requestCloseTab(restoreId(3));
  await w.until("view closed R3");
  assert.equal(r.rec(0).activeTabId, restoreId(2));
  assert.deepEqual(withPage(w), [restoreId(2)]);
});

test("moving a deferred tab shows it in the other window, and moving the shown tab away shows its deferred neighbour", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2, 3], active: 3 }, { tabs: [4], active: 4 }]);
  assert.equal(w.main.moveTabToWindow(restoreId(1), r.rec(1).id, 0), true);
  assert.equal(r.tab(1).windowId, r.rec(1).id);
  assert.equal(r.rec(1).activeTabId, restoreId(1));
  assert.ok(r.tab(1).view);
  assert.equal(r.tab(2).view, null);
  assert.equal(w.main.moveTabToWindow(restoreId(3), r.rec(1).id, 0), true);
  assert.equal(r.rec(0).activeTabId, restoreId(2));
  assert.ok(r.tab(2).view);
});

test("quitting with deferred tabs, one of them gone, asks nothing and saves the session for the next launch", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2, 3], active: 3 }]);
  fs.unlinkSync(r.paths[0]);
  w.start();
  w.app.quit();
  await w.until("quit done");
  assert.equal(w.entries.some((line) => /^(ask|flush)/.test(line)), false);
  assert.deepEqual(readState(w).windows[0].tabs.map((t) => [t.tabId, t.source.absPath]), [1, 2, 3].map((n) => [restoreId(n), r.paths[n - 1]]));
});

test("a session end flushes the tabs with a page and passes over deferred ones", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2], active: 2 }]);
  w.contentsTags.set(r.tab(2).view.webContents, "R2");
  w.flushes.set("R2", "ok-without-copy");
  w.start();
  r.rec(0).win.emit("session-end");
  await w.until("flush answered R2");
  assert.deepEqual(w.entries.filter((line) => /^flush R/.test(line)), ["flush R2 keep=false"]);
});

const askMany = (count, leave, titles) =>
  `ask You have unsaved changes in ${count} documents [Review|${leave}|Cancel] ${titles.map((t) => "• " + t).join(" / ")} / If you continue, these changes will be lost.`;
const QUITS_AFTER_LAST_WINDOW = process.platform !== "darwin"
  ? ["app.quit", "probe quitting", "draft markCleanExit", "quit done"]
  : [];

test("window close without files: question, settle, freeze, close", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { dirty: true });
  w.tab(rec, "T2");
  w.answers.push("discard");
  w.start();
  rec.win.close();
  await w.until("closed W1");
  assert.deepEqual(w.entries, [
    "close W1",
    ASK_ONE_LEAVE,
    "draft discard [T1] close-without-saving",
    "draft discardClean T2",
    "probe W1 closing",
    "view closed T1",
    "view closed T2",
    "closed W1",
    ...QUITS_AFTER_LAST_WINDOW
  ]);
});

test("window close cancelled: nothing settled, session writes continue", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { dirty: true });
  w.answers.push("cancel");
  w.start();
  rec.win.close();
  await wait(100);
  w.main.persistShellState();
  assert.deepEqual(w.entries, ["close W1", ASK_ONE_LEAVE, "close prevented W1", "state-write"]);
});

test("closing one of two windows ends its page and leaves session writes on", async (w) => {
  const first = w.window();
  w.tab(first, "T1", { dirty: true });
  const second = w.window();
  w.tab(second, "T2");
  w.answers.push("discard");
  w.start();
  first.win.close();
  await w.until("closed W1");
  assert.deepEqual(w.entries, [
    "close W1",
    ASK_ONE_LEAVE,
    "draft discard [T1] close-without-saving",
    "probe W1 closing",
    "state-write",
    "view closed T1",
    "state-write",
    "closed W1"
  ]);
});

test("window close with a gone file whose kept copy is late: question, wait, recheck, settle, freeze", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.existing, dirty: true });
  w.tab(rec, "T2", { file: w.gone, dirty: true });
  w.answers.push("discard", "discard");
  w.start();
  rec.win.close();
  await w.until("closed W1", 6000);
  assert.deepEqual(w.entries, [
    "close W1",
    "close prevented W1",
    askMany(2, "Close without saving", ["T1", "T2"]),
    "flush T2 keep=true",
    ASK_ONE_LEAVE,
    "draft discard [T1] close-without-saving",
    "close W1",
    "probe W1 closing",
    "view closed T1",
    "view closed T2",
    "closed W1",
    ...QUITS_AFTER_LAST_WINDOW
  ]);
});

test("window close with a gone file whose copy is kept in time asks once", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.gone, dirty: true });
  w.flushes.set("T1", "ok");
  w.answers.push("discard");
  w.start();
  rec.win.close();
  await w.until("closed W1");
  assert.deepEqual(w.entries, [
    "close W1",
    "close prevented W1",
    ASK_ONE_LEAVE,
    "flush T1 keep=true",
    "flush answered T1",
    "close W1",
    "probe W1 closing",
    "view closed T1",
    "closed W1",
    ...QUITS_AFTER_LAST_WINDOW
  ]);
});

test("a gone file whose flush answers ok with no copy on disk is asked about again, and Stay keeps the window", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.gone, dirty: true });
  w.flushes.set("T1", "ok-without-copy");
  w.answers.push("discard", "cancel");
  w.start();
  rec.win.close();
  await w.until("flush answered T1");
  await wait(100);
  w.main.persistShellState();
  assert.deepEqual(w.entries, [
    "close W1",
    "close prevented W1",
    ASK_ONE_LEAVE,
    "flush T1 keep=true",
    "flush answered T1",
    ASK_ONE_LEAVE,
    "state-write"
  ]);
  assert.equal(w.kept.has(w.idOf("T1")), false);
  assert.equal(w.main.tabs.get(w.idOf("T1")).keepDraftOnClose, false, "the keep hold is released");
});

test("a gone file's late copy and a cancelled recheck keep the window open", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.gone, dirty: true });
  w.answers.push("discard", "cancel");
  w.start();
  rec.win.close();
  await wait(1800);
  w.main.persistShellState();
  assert.deepEqual(w.entries, [
    "close W1",
    "close prevented W1",
    ASK_ONE_LEAVE,
    "flush T1 keep=true",
    ASK_ONE_LEAVE,
    "state-write"
  ]);
  assert.equal(w.main.tabs.get(w.idOf("T1")).keepDraftOnClose, false, "the keep hold is released");
});

test("a new edit while the close waits is asked about before closing", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.existing, dirty: true });
  const t2 = w.tab(rec, "T2");
  w.answers.push("discard", "discard");
  w.onAsk = () => { w.onAsk = null; t2.dirty = true; };
  w.start();
  rec.win.close();
  await w.until("closed W1");
  assert.deepEqual(w.entries, [
    "close W1",
    "close prevented W1",
    ASK_ONE_LEAVE,
    ASK_ONE_LEAVE,
    "draft discard [T1,T2] close-without-saving",
    "close W1",
    "probe W1 closing",
    "view closed T1",
    "view closed T2",
    "closed W1",
    ...QUITS_AFTER_LAST_WINDOW
  ]);
});

test("a failing question reports and cancels the close", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.existing, dirty: true });
  w.answers.push("throw");
  const logError = console.error;
  console.error = (line) => w.log(String(line).split(":")[0]);
  try {
    w.start();
    rec.win.close();
    await wait(150);
  } finally { console.error = logError; }
  assert.deepEqual(w.entries, [
    "close W1",
    "close prevented W1",
    ASK_ONE_LEAVE,
    "[splitpage] close check failed (Close window)"
  ]);
});

test("review shows the first unsaved tab and keeps the window", async (w) => {
  const rec = w.window();
  const t1 = w.tab(rec, "T1", { dirty: true });
  w.tab(rec, "T2", { dirty: true });
  w.answers.push("review");
  w.start();
  rec.win.close();
  await wait(50);
  assert.deepEqual(w.entries, ["close W1", askMany(2, "Close without saving", ["T1", "T2"]), "close prevented W1"]);
  assert.equal(rec.activeTabId, t1.id);
});

for (const action of ["close", "quit"]) {
  test(`Review during ${action} explains a clean file that is gone without discarding it`, async (w) => {
    const rec = w.window();
    const gone = w.tab(rec, "Missing script", { file: w.gone });
    w.tab(rec, "Other script", { dirty: true });
    w.answers.push("review");
    w.start();
    if (action === "quit") w.app.quit();
    else rec.win.close();
    await w.until(askMany(2, action === "quit" ? "Quit without saving" : "Close without saving", ["Missing script", "Other script"]));
    assert.equal(rec.activeTabId, gone.id);
    assert.equal(rec.win.isDestroyed(), false);
    assert.equal(gone.dirty, false);
    assert.equal(w.entries.some((line) => line.startsWith("draft discard") || line.startsWith("flush ")), false);
    assert.equal(w.dialogs.length, 2, "Review must explain why this clean file needs attention");
    const notice = w.dialogs[1];
    assert.equal(notice.parent, rec.win);
    assert.match(notice.options.message, /file.*(unavailable|found|read)/i);
    assert.match(notice.options.detail, /Missing script/);
    assert.match(notice.options.detail, /moved|deleted/);
    assert.match(notice.options.detail, /Save a copy/);
    assert.deepEqual(notice.options.buttons, ["OK"]);
  });
}

test("closing a tab: question, settle, view closed", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.existing, dirty: true });
  w.tab(rec, "T2");
  w.answers.push("discard");
  w.start();
  w.main.requestCloseTab(w.idOf("T1"));
  await w.until("view closed T1");
  assert.deepEqual(w.entries, [
    ASK_ONE_TAB,
    "draft discard [T1] leave-without-saving",
    "view closed T1",
    "state-write"
  ]);
  assert.equal(w.main.tabs.has(w.idOf("T1")), false);
});

test("closing an untitled tab and cancelling keeps it", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { dirty: true });
  w.tab(rec, "T2");
  w.answers.push("cancel");
  w.start();
  w.main.requestCloseTab(w.idOf("T1"));
  await wait(50);
  assert.deepEqual(w.entries, [ASK_ONE_TAB]);
  assert.equal(w.main.tabs.has(w.idOf("T1")), true);
});

async function soon(done, ms = 3000) {
  for (const end = Date.now() + ms; !done() && Date.now() < end;) await wait(10);
}

function tabMenuOf(w) {
  w.main.buildMenu();
  const submenu = w.menu.find((menu) => menu.label === "Tab").submenu;
  const items = submenu.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? item.submenu : [])]);
  return (label) => items.find((item) => item.label === label);
}

function closeOthersOf(w, tab) {
  w.main.tabCommands.showTabMenu(tab.id);
  assert.deepEqual(w.menu.map((item) => item.label), ["Close", "Close others"]);
  w.menu[1].click();
}

const openFiles = (w, rec) => rec.tabIds.map((id) => w.main.tabs.get(id).source.absPath && path.basename(w.main.tabs.get(id).source.absPath));

test("Ctrl+1 to Ctrl+8 go to that tab and Ctrl+9 to the last one", async (w) => {
  const rec = w.window();
  const tabs = ["T1", "T2", "T3"].map((tag) => w.tab(rec, tag));
  const item = tabMenuOf(w);
  for (const [label, key, at] of [["Tab 1", "1", 0], ["Tab 3", "3", 2], ["Tab 2", "2", 1], ["Tab 8", "8", 1], ["Last Tab", "9", 2]]) {
    assert.equal(item(label).accelerator, "CmdOrCtrl+" + key);
    item(label).click();
    assert.equal(rec.activeTabId, tabs[at].id, label);
  }
});

test("reopening brings back closed files one at a time, newest first, and skips a tab that never had one", async (w) => {
  const rec = w.window();
  const second = path.join(w.userData, "second.md");
  fs.writeFileSync(second, "# second\n");
  w.tab(rec, "T1");
  const first = w.tab(rec, "F1", { file: w.existing });
  const next = w.tab(rec, "F2", { file: second });
  const untitled = w.tab(rec, "U");
  for (const tab of [first, next, untitled]) {
    w.main.requestCloseTab(tab.id);
    await wait(50);
  }
  assert.equal(rec.tabIds.length, 1);
  const reopen = tabMenuOf(w)("Reopen Closed Tab");
  assert.equal(reopen.accelerator, "CmdOrCtrl+Shift+T");
  reopen.click();
  await soon(() => openFiles(w, rec).includes("second.md"));
  assert.deepEqual(openFiles(w, rec).filter(Boolean), ["second.md"]);
  reopen.click();
  await soon(() => openFiles(w, rec).includes("present.md"));
  assert.deepEqual(openFiles(w, rec).filter(Boolean), ["second.md", "present.md"]);
  const count = rec.tabIds.length;
  reopen.click();
  await wait(50);
  assert.equal(rec.tabIds.length, count);
  assert.equal(w.notices.length, 0);
});

test("reopening goes to a file that is open again, and says so when the file has gone", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  const lost = path.join(w.userData, "lost.md");
  fs.writeFileSync(lost, "# lost\n");
  const gone = w.tab(rec, "G", { file: lost });
  const closed = w.tab(rec, "F", { file: w.existing });
  for (const tab of [gone, closed]) {
    w.main.requestCloseTab(tab.id);
    await wait(50);
  }
  fs.rmSync(lost);
  const again = w.tab(rec, "F again", { file: w.existing });
  w.main.activateTab(rec.tabIds[0]);
  const reopen = tabMenuOf(w)("Reopen Closed Tab");
  const count = rec.tabIds.length;
  reopen.click();
  await soon(() => rec.activeTabId === again.id);
  assert.equal(rec.activeTabId, again.id);
  assert.equal(rec.tabIds.length, count);
  w.main.finishLaunchRestore();
  await wait(50);
  reopen.click();
  await soon(() => w.notices.length > 0);
  assert.equal(rec.tabIds.length, count);
  assert.equal(w.notices.at(-1).options.message, "Could not open lost.md.");
  assert.match(w.notices.at(-1).options.detail, /moved or deleted/);
});

const slowDrive = (ms, run) => withStat(async (_target, stat) => { await wait(ms); return stat(); }, run);

function closedEarlier(w, name) {
  const file = path.join(w.userData, name);
  fs.writeFileSync(file, "# earlier\n");
  return file;
}

test("reopening while a close still waits for its drive keeps that tab, and an earlier closed one comes next", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  const old = w.tab(rec, "O", { file: closedEarlier(w, "old.md") });
  w.main.requestCloseTab(old.id);
  await wait(50);
  const closing = w.tab(rec, "F", { file: w.existing });
  const reopen = tabMenuOf(w)("Reopen Closed Tab");
  await slowDrive(300, async () => {
    w.main.requestCloseTab(closing.id);
    w.main.activateTab(rec.tabIds[0]);
    await wait(50);
    reopen.click();
    assert.equal(rec.activeTabId, closing.id);
    await wait(500);
    assert.equal(w.main.tabs.get(closing.id), closing, "its close was called off");
    assert.deepEqual(openFiles(w, rec).filter(Boolean), ["present.md"]);
  });
  reopen.click();
  await soon(() => openFiles(w, rec).includes("old.md"));
  assert.deepEqual(openFiles(w, rec).filter(Boolean), ["present.md", "old.md"]);
});

for (const others of [true, false]) {
  test(`a tab reopened while Close others still checks is left out of the question${others ? "" : ", and with no other unsaved tab nothing is asked"}`, async (w) => {
    const rec = w.window();
    const kept = w.tab(rec, "K");
    const a = w.tab(rec, "A", { file: closedEarlier(w, "a.md"), dirty: others });
    const b = w.tab(rec, "B", { file: closedEarlier(w, "b.md"), dirty: true });
    w.answers.push("discard");
    await slowDrive(300, async () => {
      closeOthersOf(w, kept);
      await wait(50);
      tabMenuOf(w)("Reopen Closed Tab").click();
      await wait(700);
    });
    assert.deepEqual(w.dialogs.map(({ options }) => options.message), others ? ["You have unsaved changes"] : []);
    assert.equal(w.entries.some((line) => /^draft discard \[.*T?B/.test(line)), false);
    assert.equal(w.main.tabs.has(a.id), false);
    assert.equal(w.main.tabs.get(b.id), b);
    assert.equal(b.dirty, true);
  });
}

test("tabs come back in the order their closes were asked for, however long each drive took", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  const slow = w.tab(rec, "S", { file: w.existing });
  const quick = w.tab(rec, "Q", { file: closedEarlier(w, "quick.md") });
  await withStat((target, stat) => target === w.existing ? wait(200).then(stat) : stat(), async () => {
    w.main.requestCloseTab(slow.id);
    w.main.requestCloseTab(quick.id);
    await wait(400);
  });
  assert.equal(rec.tabIds.length, 1);
  tabMenuOf(w)("Reopen Closed Tab").click();
  await soon(() => openFiles(w, rec).filter(Boolean).length > 0);
  assert.deepEqual(openFiles(w, rec).filter(Boolean), ["quick.md"]);
});

test("a close that is cancelled leaves nothing to reopen", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  const tab = w.tab(rec, "F", { file: w.existing, dirty: true });
  w.answers.push("cancel");
  w.main.requestCloseTab(tab.id);
  await wait(50);
  assert.equal(w.dialogs.length, 1);
  w.main.activateTab(rec.tabIds[0]);
  tabMenuOf(w)("Reopen Closed Tab").click();
  await wait(50);
  assert.equal(rec.activeTabId, rec.tabIds[0]);
  assert.equal(rec.tabIds.length, 2);
});

test("reopening while the only tab of a window still closes keeps the window", async (w) => {
  const rec = w.window();
  const tab = w.tab(rec, "F", { file: w.existing });
  w.tab(w.window(), "T1");
  await slowDrive(300, async () => {
    w.main.requestCloseTab(tab.id);
    await wait(50);
    tabMenuOf(w)("Reopen Closed Tab").click();
    await wait(500);
  });
  assert.equal(rec.win.destroyed, false);
  assert.equal(w.main.tabs.get(tab.id), tab);
  w.main.requestCloseTab(tab.id);
  await w.until("closed W1");
});

test("a closed file whose drive is away is reopened without blocking, named as unreachable, and opens once the drive is back", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  const tab = w.tab(rec, "F", { file: w.existing });
  w.main.finishLaunchRestore();
  w.main.requestCloseTab(tab.id);
  await wait(50);
  const reopen = tabMenuOf(w)("Reopen Closed Tab");
  const statSync = fs.statSync;
  const blocking = [];
  const drive = Promise.withResolvers();
  fs.statSync = (target, ...args) => { blocking.push(String(target)); return statSync(target, ...args); };
  try {
    await withStat((_target, stat) => drive.promise.then(stat), async () => {
      reopen.click();
      await wait(2200);
      drive.resolve();
      await wait(50);
    });
  } finally { fs.statSync = statSync; }
  assert.deepEqual(blocking.filter((target) => target === w.existing), []);
  assert.deepEqual(w.notices.map(({ options }) => [options.message, options.detail]), [["Could not open present.md.",
    "present.md cannot be reached — the drive or network it is on may be offline."]]);
  assert.equal(rec.tabIds.length, 1);
  reopen.click();
  await soon(() => openFiles(w, rec).includes("present.md"));
  assert.deepEqual(openFiles(w, rec).filter(Boolean), ["present.md"]);
});

test("a recent file whose drive does not answer in two seconds is named as unreachable, and opens once it does", async (w) => {
  const rec = w.window();
  const asking = w.tab(rec, "T1");
  asking.ready = true;
  w.main.finishLaunchRestore();
  const ask = () => w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(w.existing) });
  const drive = Promise.withResolvers();
  await withStat((_target, stat) => drive.promise.then(stat), async () => {
    const started = Date.now();
    const answer = await ask().catch(String);
    drive.resolve();
    await wait(50);
    assert.deepEqual(answer, { where: "cancelled" });
    assert.ok(Date.now() - started >= 1900);
    assert.deepEqual(w.notices.map(({ options }) => [options.message, options.detail]), [["Could not open present.md.",
      "present.md cannot be reached — the drive or network it is on may be offline."]]);
  });
  assert.deepEqual(asking.source, { kind: "blank" });
  assert.equal(w.main.tabs.size, 1);
  assert.deepEqual(await ask(), { where: "this-tab" });
  assert.equal(w.notices.length, 1);
});

for (const again of ["later", "at once"]) {
  test(`a file handed over while a quit still checks its tabs calls the quit off and opens, and quitting ${again} still quits`, async (w) => {
    const other = closedEarlier(w, "other.md");
    const rec = w.window();
    const tab = w.tab(rec, "F", { file: w.existing });
    w.flushes.set("?", "ok-without-copy");
    w.main.finishLaunchRestore();
    await slowDrive(300, async () => {
      w.app.quit();
      await wait(50);
      w.app.emit("second-instance", {}, ["electron", "app", other], w.userData);
      if (again === "later") await wait(700);
      assert.equal(rec.win.destroyed, false);
      assert.equal(w.main.tabs.get(tab.id), tab);
      const [opened] = fileTabsFor(w, other);
      assert.equal(rec.activeTabId, opened.id);
      w.send(opened, "renderer-ready");
      assert.equal((await sentTo(w, opened, "splitpage:open-file")).name, "other.md");
      w.start();
      w.app.quit();
      await w.until("quit done");
    });
    assert.equal(rec.win.destroyed, true);
    assert.equal(w.entries.filter((line) => line === "quit done").length, 1);
  });
}

test("a shared script link followed while a quit still checks its tabs calls the quit off", async (w) => {
  const rec = w.window();
  w.tab(rec, "F", { file: w.existing });
  w.main.finishLaunchRestore();
  await slowDrive(300, async () => {
    w.app.quit();
    await wait(50);
    w.app.emit("second-instance", {}, ["electron", "app", `${desktopHandoffScheme(false, "Splitpage")}://open?deployment=relay&script=script`], w.userData);
    await wait(700);
  });
  assert.equal(rec.win.destroyed, false);
  assert.equal(rec.tabIds.length, 2);
}, true);

test("a file handed over while Restart to update still checks the tabs is in the session for the next start", async (w) => {
  const other = closedEarlier(w, "other.md");
  const rec = w.window();
  w.tab(rec, "F", { file: w.existing });
  w.main.finishLaunchRestore();
  await slowDrive(300, async () => {
    void w.main.quitToInstall(() => {});
    await wait(50);
    w.app.emit("second-instance", {}, ["electron", "app", other], w.userData);
    await w.until("quit done");
  });
  assert.deepEqual(readState(w).windows[0].tabs.map((t) => t.source.absPath), [w.existing, other]);
});

for (const what of ["a second start without a file", "the end of the Windows session"]) {
  test(`${what} does not call off a quit that still checks its tabs`, async (w) => {
    const rec = w.window();
    w.tab(rec, "F", { file: w.existing });
    w.main.finishLaunchRestore();
    await slowDrive(300, async () => {
      w.app.quit();
      await wait(50);
      const ending = what !== "a second start without a file";
      if (ending) rec.win.emit("session-end");
      w.app.emit("second-instance", {}, ["electron", "app", ...(ending ? [closedEarlier(w, "other.md")] : [])], w.userData);
      if (!ending) await w.until("quit done");
      else {
        await wait(700);
        w.app.quit();
        assert.ok(w.entries.includes("quit done"), "nothing holds the app any more");
      }
    });
  });
}

for (const file of [true, false]) {
  test(`reopening a crashed ${file ? "file" : "untitled"} tab that kept a draft brings the draft back`, async (w) => {
    const rec = w.window();
    w.tab(rec, "T1");
    const tab = w.tab(rec, "F", { ...(file && { file: w.existing }), dirty: true });
    w.kept.add(tab.id);
    for (let i = 0; i < 3; i++) tab.view.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    assert.equal(tab.crashedNotReloaded, true);
    w.main.requestCloseTab(tab.id);
    await wait(50);
    assert.equal(w.main.tabs.has(tab.id), false);
    w.start();
    tabMenuOf(w)("Reopen Closed Tab").click();
    await wait(50);
    const back = w.main.tabs.get(tab.id);
    assert.equal(back?.launchIntent.type, "restore-draft");
    assert.deepEqual(back.source, file ? { kind: "file", absPath: w.existing } : { kind: "blank" });
    assert.equal(rec.activeTabId, tab.id);
    assert.ok(w.entries.includes("draft hold F"), "nothing written may replace the draft before it is restored");
  });
}

for (const draftKept of [true, false]) {
  test(`a crashed tab's draft ${draftKept ? "is still reached" : "that is gone by then leads to the open file"} after its file was opened and closed again`, async (w) => {
    const rec = w.window();
    w.tab(rec, "T1");
    const first = w.tab(rec, "F", { file: w.existing, dirty: true });
    w.kept.add(first.id);
    for (let i = 0; i < 3; i++) first.view.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    w.main.requestCloseTab(first.id);
    await wait(50);
    const second = w.tab(rec, "F again", { file: w.existing });
    w.main.requestCloseTab(second.id);
    await wait(50);
    if (!draftKept) w.kept.delete(first.id);
    const reopen = tabMenuOf(w)("Reopen Closed Tab");
    reopen.click();
    await soon(() => openFiles(w, rec).includes("present.md"));
    assert.deepEqual(openFiles(w, rec).filter(Boolean), ["present.md"]);
    const count = rec.tabIds.length;
    reopen.click();
    await wait(50);
    assert.equal(w.main.tabs.get(first.id)?.launchIntent.type, draftKept ? "restore-draft" : undefined);
    assert.equal(rec.tabIds.length, draftKept ? count + 1 : count, "the file does not get a second tab");
    assert.equal(w.notices.length, 0);
  });
}

test("the closed list keeps its limit when every entry has a draft", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  const ids = [];
  for (let i = 0; i < 27; i++) {
    const tab = w.tab(rec, "D" + i, { file: w.existing });
    w.kept.add(tab.id);
    ids.push(tab.id);
    w.main.tabCommands.remember(tab);
  }
  for (const id of ids) w.main.tabs.delete(id);
  const reopen = tabMenuOf(w)("Reopen Closed Tab");
  for (let i = 0; i < 27; i++) reopen.click();
  await wait(50);
  assert.deepEqual(ids.filter((id) => w.main.tabs.has(id)), ids.slice(2));
});

for (const how of ["crashed", "unreachable"]) {
  test(`a tab without a page that is ${how} shows the window it is moved to at once`, async (w) => {
    let tab;
    if (how === "crashed") {
      tab = w.tab(w.window(), "F", { file: w.existing });
      for (let i = 0; i < 3; i++) tab.view.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    } else {
      const r = savedSession(w, [{ tabs: [1, 2], active: 1 }], 2);
      await withStat(offline, async () => { w.main.restoreSessionAtLaunch(); await wait(100); });
      tab = r.tab(1);
      assert.equal(tab.view, null);
    }
    w.main.finishLaunchRestore();
    const to = w.window();
    let shown = 0;
    to.win.show = () => { shown++; };
    w.main.moveTabToWindow(tab.id, to.id, 0);
    to.win.emit("ready-to-show");
    await wait(100);
    assert.equal(shown, 1);
  });
}

test("a second start during launch does not hurry a window opened after it", async (w) => {
  w.app.emit("second-instance", {}, ["electron", "app"], w.userData);
  const launched = w.window(), shown = [];
  launched.win.show = () => shown.push("launched");
  w.main.finishLaunchRestore();
  const later = w.window();
  later.win.show = later.win.showInactive = () => shown.push("later");
  launched.win.emit("ready-to-show");
  later.win.emit("ready-to-show");
  assert.deepEqual(shown, ["launched"]);
});

test("a file opened from a tab of a closing window into another window's blank tab is not also opened by the tab that asked", async (w) => {
  const other = closedEarlier(w, "other.md");
  const a = w.window();
  const asking = w.tab(a, "T1");
  asking.ready = true;
  w.tab(a, "F", { file: w.existing });
  const blank = w.tab(w.window(), "T2");
  blank.ready = true;
  w.main.finishLaunchRestore();
  await withStat((target, stat) => target === w.existing ? wait(300).then(stat) : stat(), async () => {
    a.win.close();
    await wait(50);
    assert.deepEqual(await w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(other) }), { where: "other-tab" });
    assert.deepEqual(fileTabsFor(w, other).map((t) => t.id), [blank.id]);
    assert.equal((await sentTo(w, blank, "splitpage:open-file")).name, "other.md");
    await wait(500);
  });
});

test("a tab whose page crashes for good while its file is still being read opens with Try again", async (w) => {
  const tab = w.tab(w.window(), "F", { file: w.existing });
  const read = Promise.withResolvers();
  await withStat((target, stat) => target === w.existing ? offline() : stat(), async () => {
    const crash = () => tab.view.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    crash();
    crash();
    w.reads.set(w.existing, read);
    w.send(tab, "renderer-ready");
    crash();
    assert.equal(tab.crashedNotReloaded, true);
    read.reject(new Error("read failed"));
    await wait(60);
  });
  w.reads.delete(w.existing);
  await opensAfterTryAgain(w, tab, "present.md");
});

for (const why of ["access to it is denied", "a folder now has its name"]) {
  test(`a file that cannot be read because ${why} leaves an untitled tab, and the tab stays`, async (w) => {
    const rec = w.window();
    w.tab(rec, "T1");
    const read = Promise.withResolvers();
    w.reads.set(w.existing, read);
    const tab = w.main.tabs.get(w.main.routeOpenPath(w.existing, { fromWindowId: rec.id }).tabId);
    w.send(tab, "renderer-ready");
    if (why === "a folder now has its name") {
      fs.unlinkSync(w.existing);
      fs.mkdirSync(w.existing);
    }
    const denied = () => Promise.reject(Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }));
    await withStat((target, stat) => why === "access to it is denied" && target === w.existing ? denied() : stat(), async () => {
      read.reject(new Error("read failed"));
      assert.equal((await sentTo(w, tab, "splitpage:open-file-failed")).name, "present.md");
    });
    assert.equal(w.main.tabs.get(tab.id), tab);
    assert.ok(tab.view);
    assert.equal(tab.source.kind, "blank");
  });
}

async function opensAfterTryAgain(w, tab, name) {
  assert.equal(tab.source.kind, "file", "the tab keeps its file");
  assert.equal(tab.view, null, "a notice stands in for its page");
  w.sent.length = 0;
  tryAgain(w);
  await wait(50);
  assert.ok(tab.view);
  w.send(tab, "renderer-ready");
  assert.equal((await sentTo(w, tab, "splitpage:open-file")).name, name);
}

test("a restored tab whose drive went away before it was first shown is kept, and Try again opens it", async (w) => {
  const r = await restored(w, [{ tabs: [1, 2], active: 2 }]);
  w.main.finishLaunchRestore();
  w.unreadable.add(r.paths[0]);
  await withStat((target, stat) => target === r.paths[0] ? offline() : stat(), async () => {
    w.main.activateTab(restoreId(1));
    w.send(r.tab(1), "renderer-ready");
    await wait(60);
    await w.main.persistShellState();
    assert.deepEqual(readState(w).windows[0].tabs.map((t) => t.source.absPath), r.paths.slice(0, 2));
    assert.equal(w.sent.some((s) => s.channel === "splitpage:open-file-failed"), false);
  });
  w.unreadable.delete(r.paths[0]);
  await opensAfterTryAgain(w, r.tab(1), "restore-1.md");
});

for (const why of ["its drive is away", "another program holds the file"]) {
  test(`a page that crashed and reloads while ${why} keeps its tab, and Try again opens it`, async (w) => {
    const rec = w.window();
    const tab = w.tab(rec, "F", { file: w.existing });
    w.unreadable.add(w.existing);
    await withStat((target, stat) => why === "its drive is away" && target === w.existing ? offline() : stat(), async () => {
      const old = tab.view.webContents;
      tab.pristine = false;
      old.emit("render-process-gone", {}, { reason: "crashed" });
      old.emit("did-navigate");
      w.send(tab, "renderer-ready");
      await wait(60);
      old.emit("destroyed");
      assert.equal(w.main.tabs.get(tab.id), tab, "the page that went does not take its tab along");
    });
    w.unreadable.delete(w.existing);
    await opensAfterTryAgain(w, tab, "present.md");
  });
}

test("a tab someone typed in while its file was being read keeps its page and its words when the drive goes away", async (w) => {
  const rec = w.window();
  const read = Promise.withResolvers();
  w.reads.set(w.existing, read);
  const { tabId } = w.main.routeOpenPath(w.existing, { fromWindowId: rec.id });
  const tab = w.main.tabs.get(tabId);
  w.send(tab, "renderer-ready");
  tab.dirty = true;
  tab.pristine = false;
  await withStat(offline, async () => {
    read.reject(new Error("read failed"));
    assert.equal((await sentTo(w, tab, "splitpage:open-file-failed")).name, "present.md");
  });
  assert.ok(tab.view);
  assert.equal(tab.source.kind, "blank");
});

for (const via of ["a second start", "Recent"]) {
  test(`opening a file through ${via} while its tab still closes keeps the tab`, async (w) => {
    const rec = w.window();
    const asking = w.tab(rec, "T1");
    const tab = w.tab(rec, "F", { file: w.existing });
    w.main.finishLaunchRestore();
    await withStat((target, stat) => target === w.existing ? wait(300).then(stat) : stat(), async () => {
      w.main.requestCloseTab(tab.id);
      await wait(50);
      if (via === "Recent") {
        const answer = await w.send(asking, "route-open", { kind: "file", fileId: w.main.fileIds.register(w.existing) });
        assert.deepEqual(answer, { where: "other-tab" });
      } else w.app.emit("second-instance", {}, ["electron", "app", w.existing], w.userData);
      await wait(700);
    });
    assert.equal(w.main.tabs.get(tab.id), tab);
    assert.equal(rec.activeTabId, tab.id);
  });
}

for (const another of [true, false]) {
  test(`a file handed over while the window in use still closes opens ${another ? "in the other window" : "there, and the window stays"}`, async (w) => {
    const other = closedEarlier(w, "other.md");
    const a = w.window();
    const tab = w.tab(a, "F", { file: w.existing });
    const b = another ? w.window() : null;
    if (b) w.tab(b, "T1");
    w.main.finishLaunchRestore();
    a.win.emit("focus");
    await slowDrive(300, async () => {
      a.win.close();
      await wait(50);
      w.app.emit("second-instance", {}, ["electron", "app", other], w.userData);
      await wait(700);
    });
    assert.equal(a.win.destroyed, another);
    assert.equal(w.main.tabs.has(tab.id), !another);
    assert.deepEqual(fileTabsFor(w, other).map((t) => t.windowId), [(b ?? a).id]);
  });
}

test("a file handed over while the shown blank tab closes with others gets a tab of its own", async (w) => {
  const other = closedEarlier(w, "other.md");
  const rec = w.window();
  const kept = w.tab(rec, "K", { file: closedEarlier(w, "kept.md") });
  w.tab(rec, "F", { file: w.existing });
  const blank = w.tab(rec, "T1");
  blank.ready = true;
  w.flushes.set("T1", "ok");
  w.main.finishLaunchRestore();
  await slowDrive(300, async () => {
    closeOthersOf(w, kept);
    await wait(50);
    w.app.emit("second-instance", {}, ["electron", "app", other], w.userData);
    await wait(700);
  });
  assert.deepEqual(openFiles(w, rec), ["kept.md", "other.md"]);
});

for (const answer of ["cancel", "discard"]) {
  test(`Close others asks once for the unsaved ones, and ${answer === "cancel" ? "cancelling keeps them all" : "leaving closes them"}`, async (w) => {
    const rec = w.window();
    const tabs = [w.tab(rec, "T1", { dirty: true }), w.tab(rec, "T2"), w.tab(rec, "T3", { dirty: true })];
    w.main.activateTab(tabs[0].id);
    w.answers.push(answer);
    w.start();
    closeOthersOf(w, tabs[1]);
    await wait(50);
    assert.equal(w.dialogs.length, 1);
    assert.equal(w.dialogs[0].options.message, "You have unsaved changes in 2 documents");
    assert.deepEqual(rec.tabIds, answer === "cancel" ? tabs.map((tab) => tab.id) : [tabs[1].id]);
    if (answer === "discard") {
      assert.equal(rec.activeTabId, tabs[1].id);
      assert.ok(w.entries.includes("draft discard [T1,T3] leave-without-saving"));
    }
  });
}

test("the tab strip is told when its window stops and starts being the active one", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  rec.win.emit("blur");
  assert.equal(w.main.shellStateForWindow(rec.id).behind, true);
  assert.equal(w.sent.at(-1).channel, "splitpage:tabstrip-state");
  assert.equal(w.sent.at(-1).payload.behind, true);
  rec.win.emit("focus");
  assert.equal("behind" in w.main.shellStateForWindow(rec.id), false);
});

test("closing the last tab closes its window", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1");
  w.start();
  w.main.requestCloseTab(w.idOf("T1"));
  await w.until("closed W1");
  assert.deepEqual(w.entries, [
    "close W1",
    "draft discardClean T1",
    "probe W1 closing",
    "view closed T1",
    "closed W1",
    ...QUITS_AFTER_LAST_WINDOW
  ]);
});

test("quit with file tabs: question, settle, freeze, quit", async (w) => {
  const first = w.window();
  w.tab(first, "T1", { file: w.existing, dirty: true });
  const second = w.window();
  w.tab(second, "T2");
  w.answers.push("discard");
  w.start();
  w.app.quit();
  await w.until("quit done");
  assert.deepEqual(w.entries, [
    "app.quit",
    "quit prevented",
    ASK_ONE_LEAVE,
    "draft discard [T1] quit-without-saving",
    "draft discardClean T2",
    "app.quit",
    "probe quitting",
    "close W1",
    "probe W1 closing",
    "view closed T1",
    "closed W1",
    "close W2",
    "probe W2 closing",
    "view closed T2",
    "closed W2",
    "draft markCleanExit",
    "quit done"
  ]);
});

for (const withFile of [false, true]) {
  test(`quit ${withFile ? "with" : "without"} file tabs rechecks an edit queued by another window during the question`, async (w) => {
    const first = w.window();
    w.tab(first, "T1", { file: withFile ? w.existing : undefined, dirty: true });
    const second = w.window();
    const edited = w.tab(second, "T2");
    w.answers.push("discard", "cancel");
    w.onAsk = () => {
      w.onAsk = null;
      setTimeout(() => { edited.dirty = true; w.log("edit delivered T2"); }, 0);
    };
    w.start();
    w.app.quit();
    await w.until("edit delivered T2");
    assert.equal(w.entries.filter((line) => line === ASK_ONE_LEAVE).length, 2, w.entries.join("\n"));
    assert.equal(w.entries.some((line) => line.startsWith("draft discard")), false);
    assert.equal(first.win.isDestroyed(), false);
    assert.equal(second.win.isDestroyed(), false);
    w.main.persistShellState();
    assert.equal(w.entries.at(-1), "state-write");
  });
}

test("quit rechecks an edit queued just before a successful keep flush answers", async (w) => {
  const first = w.window();
  const kept = w.tab(first, "T1", { file: w.gone, dirty: true });
  const second = w.window();
  const edited = w.tab(second, "T2");
  w.flushes.set("T1", "ok");
  w.answers.push("discard", "cancel");
  w.onFlushAnswer = (tag) => {
    assert.equal(tag, "T1");
    setTimeout(() => { edited.dirty = true; w.log("edit delivered T2"); }, 0);
  };
  w.start();
  w.app.quit();
  await w.until("edit delivered T2");
  assert.equal(w.entries.filter((line) => line === ASK_ONE_LEAVE).length, 2, w.entries.join("\n"));
  assert.equal(w.entries.some((line) => line.startsWith("draft discard")), false);
  assert.equal(first.win.isDestroyed(), false);
  assert.equal(second.win.isDestroyed(), false);
  assert.equal(w.kept.has(kept.id), true);
  assert.equal(kept.keepDraftOnClose, false);
});

test("quit without file tabs rechecks before settling", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { dirty: true });
  w.answers.push("discard");
  w.start();
  w.app.quit();
  await w.until("quit done");
  assert.deepEqual(w.entries, [
    "app.quit",
    "quit prevented",
    ASK_ONE_LEAVE,
    "draft discard [T1] quit-without-saving",
    "app.quit",
    "probe quitting",
    "close W1",
    "probe W1 closing",
    "view closed T1",
    "closed W1",
    "draft markCleanExit",
    "quit done"
  ]);
});

const SILENT = "This script is not responding and may have unsaved changes";
const LEAVES = {
  "quitting": (w) => { w.app.quit(); },
  "restarting to update": (w) => { void w.main.quitToInstall(() => {}); },
  "closing the window": (w, tab) => { w.main.windowsById.get(tab.windowId).win.close(); },
  "closing the tab": (w, tab) => { w.main.requestCloseTab(tab.id); }
};

for (const [how, leave] of Object.entries(LEAVES)) {
  for (const file of [true, false]) {
    const setUp = (w) => {
      const tab = w.tab(w.window(), "T1", { file: file ? w.existing : undefined });
      if (how === "closing the tab") w.tab(w.main.windowsById.get(tab.windowId), "T2");
      tab.ready = true;
      w.start();
      return tab;
    };
    const kind = file ? "a file" : "an untitled script";
    const asks = (w) => w.dialogs.filter(({ options }) => options.message === "You have unsaved changes").length;

    test(`${how} asks about words typed into ${kind} that its busy page has not reported yet`, async (w) => {
      const tab = setUp(w);
      w.flushes.set("T1", "ok");
      w.onFlushAnswer = () => w.send(tab, "set-document-state", { title: "T1", dirty: true });
      w.answers.push("cancel");
      leave(w, tab);
      await soon(() => asks(w));
      await wait(50);
      assert.equal(asks(w), 1, w.entries.join("\n"));
      assert.equal(w.main.tabs.get(tab.id), tab);
      assert.equal(w.entries.some((line) => line.startsWith("draft discard")), false);
    });

    test(`${how} asks nothing about ${kind} whose page answers with nothing unsaved`, async (w) => {
      const tab = setUp(w);
      w.flushes.set("T1", "ok");
      leave(w, tab);
      await w.until("view closed T1");
      assert.equal(asks(w), 0);
    });

    test(`${how} asks about ${kind} whose page does not answer in time, and leaving still closes it`, async (w) => {
      const tab = setUp(w);
      w.answers.push("discard");
      leave(w, tab);
      await w.until("view closed T1");
      assert.deepEqual(w.dialogs.map(({ options }) => [options.message, options.detail]), [[SILENT,
        how === "closing the tab" ? "If you close this tab now, any unsaved changes will be lost." : "If you leave now, any unsaved changes will be lost."]]);
    });
  }
}

test("quitting says a silent page may have unsaved changes only beside what is known about the others", async (w) => {
  const rec = w.window();
  const silent = w.tab(rec, "T1");
  silent.ready = true;
  const other = w.tab(rec, "T2");
  other.ready = true;
  const messages = [SILENT, "2 documents are not responding and may have unsaved changes", "You may have unsaved changes in 2 documents", "You have unsaved changes in 2 documents"];
  for (const [i, set] of [
    () => { w.flushes.set("T2", "ok"); },
    () => { w.flushes.delete("T2"); },
    () => { other.dirty = true; },
    () => { silent.dirty = true; }
  ].entries()) {
    set();
    w.answers.push("cancel");
    w.app.quit();
    await soon(() => w.dialogs.length > i);
    await wait(20);
    assert.deepEqual(w.dialogs.map(({ options }) => options.message), messages.slice(0, i + 1));
  }
});

for (const answers of [true, false]) {
  test(`closing a shared script whose page ${answers ? "answers that it could not keep the words" : "does not answer"} says so`, async (w) => {
    const { window, tab } = await sharedFileTab(w);
    tab.sharedAttached = true;
    await w.main.fileCopies.forget("relay/script");
    if (answers) tab.view.webContents.send = (channel, reqId) => {
      const answer = w.main.pendingDraftFlushes.get(reqId);
      if (channel !== "splitpage:draft-flush" || !answer) return;
      w.main.pendingDraftFlushes.delete(reqId);
      answer({ ok: false, code: "EIO" });
    };
    window.win.close();
    await soon(() => w.dialogs.length);
    assert.deepEqual(w.dialogs.map(({ options }) => options.message), [answers ? "You have unsaved changes" : SILENT]);
  }, true);
}

test("quit cancelled: nothing settled, session writes resume", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.existing, dirty: true });
  w.answers.push("cancel");
  w.start();
  w.app.quit();
  await wait(100);
  w.main.persistShellState();
  assert.deepEqual(w.entries, ["app.quit", "quit prevented", ASK_ONE_LEAVE, "state-write"]);
});

test("a second quit while the question waits is held back", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.gone, dirty: true });
  w.answers.push("discard", "cancel");
  w.start();
  w.app.quit();
  await w.until("flush T1 keep=true");
  w.app.quit();
  rec.win.close();
  await wait(1700);
  assert.deepEqual(w.entries, [
    "app.quit",
    "quit prevented",
    ASK_ONE_LEAVE,
    "flush T1 keep=true",
    "app.quit",
    "quit prevented",
    "close W1",
    "close prevented W1",
    ASK_ONE_LEAVE
  ]);
});

test("session end: freeze, mark, flush every unsaved tab, closes go through", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { dirty: true });
  w.tab(rec, "T2", { file: w.gone });
  w.tab(rec, "T3", { file: w.existing });
  w.start();
  rec.win.emit("session-end");
  await w.until("flush T2 keep=true");
  await w.until("flush T3 keep=false");
  w.log("probe after session end");
  w.main.persistShellState();
  rec.win.close();
  const entries = w.entries.slice();
  entries.splice(2, 2, ...entries.slice(2, 4).sort());
  assert.deepEqual(entries, [
    "draft markSessionEnd",
    "flush T1 keep=false",
    "flush T2 keep=true",
    "flush T3 keep=false",
    "probe after session end",
    "close W1",
    "probe W1 closing",
    "view closed T1",
    "view closed T2",
    "view closed T3",
    "closed W1",
    ...QUITS_AFTER_LAST_WINDOW
  ]);
  assert.equal(w.main.tabs.size, 0);
});

test("session end while the quit question waits cancels the quit", async (w) => {
  const rec = w.window();
  w.tab(rec, "T1", { file: w.gone, dirty: true });
  w.answers.push("discard");
  w.start();
  w.app.quit();
  await w.until("flush T1 keep=true");
  rec.win.emit("session-end");
  await wait(1700);
  assert.deepEqual(w.entries, [
    "app.quit",
    "quit prevented",
    ASK_ONE_LEAVE,
    "flush T1 keep=true",
    "draft markSessionEnd",
    "flush T1 keep=false"
  ]);
});

test("session layout identifies the active tab by its new draft slot after keeping the old draft separately", async (w) => {
  const rec = w.window();
  const tab = w.tab(rec, "Startup", { dirty: true });
  const draftId = "b".repeat(32);
  w.draftIds.set(tab.id, draftId);
  w.kept.add(tab.id);

  assert.equal(await w.main.persistShellState(), true);
  const [saved] = w.main.desktopState.read().windows;
  assert.equal(rec.activeTabId, tab.id);
  assert.equal(saved.activeTabId, draftId);
  assert.deepEqual(saved.tabs.map(({ tabId }) => tabId), [draftId]);
});

test("macOS dock activation after the last window closes resumes persisted layout writes", async (w) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "darwin" });
  try {
    w.main.registerActivate();
    let rec = w.window();
    w.tab(rec, "T1");
    await w.main.persistShellState();
    const statePath = path.join(w.userData, "desktop-state.json");
    for (let round = 0; round < 2; round++) {
      const beforeClose = fs.readFileSync(statePath, "utf8");
      w.start();
      rec.win.close();
      assert.equal(w.main.windowsById.size, 0);
      assert.equal(w.entries.includes("app.quit"), false);
      assert.equal(await w.main.persistShellState(), false);
      assert.equal(fs.readFileSync(statePath, "utf8"), beforeClose);
      w.app.emit("activate");
      assert.equal(w.main.windowsById.size, 1);
      rec = [...w.main.windowsById.values()][0];
      rec.bounds = { x: 50 + round, y: 60, width: 1100, height: 800 };
      await w.main.persistShellState();
      const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
      assert.equal(state.windows[0].windowId, rec.id);
      assert.deepEqual(state.windows[0].bounds, rec.bounds);
      assert.equal(state.windows[0].tabs[0].tabId, rec.activeTabId);
    }
  } finally { Object.defineProperty(process, "platform", platform); }
});

for (const platformName of ["darwin", "win32", "linux"]) {
  test(`a window attached during final-close teardown on ${platformName} keeps the saved layout frozen`, async (w) => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: platformName });
    try {
      const rec = w.window();
      w.tab(rec, "T1");
      await w.main.persistShellState();
      const statePath = path.join(w.userData, "desktop-state.json");
      const savedState = fs.readFileSync(statePath, "utf8");
      let duringClose;
      rec.win.on("close", () => {
        w.tab(w.window(), "T2");
        duringClose = w.main.persistShellState();
      });
      rec.win.close();
      assert.equal(await duringClose, false);
      assert.equal(await w.main.persistShellState(), false);
      assert.equal(fs.readFileSync(statePath, "utf8"), savedState);
    } finally { Object.defineProperty(process, "platform", platform); }
  });
}

test("a macOS reopen during an asynchronous quit keeps the completed-close snapshot frozen", async (w) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "darwin" });
  try {
    const rec = w.window();
    w.tab(rec, "T1", { file: w.existing });
    await w.main.persistShellState();
    const statePath = path.join(w.userData, "desktop-state.json");
    const savedState = fs.readFileSync(statePath, "utf8");
    let beforeReopen;
    let duringQuit;
    rec.win.on("close", (event) => { if (!event.prevented) w.app.quit(); });
    rec.win.on("closed", () => {
      beforeReopen = w.main.persistShellState();
      w.tab(w.window(), "T2");
      duringQuit = w.main.persistShellState();
    });
    w.start();
    rec.win.close();
    await w.until("quit done");
    assert.equal(await beforeReopen, false);
    assert.equal(await duringQuit, false);
    assert.equal(fs.readFileSync(statePath, "utf8"), savedState);
  } finally { Object.defineProperty(process, "platform", platform); }
});

for (const ending of ["quit", "session-end"]) {
  test(`creating a window during ${ending} keeps session writes frozen`, async (w) => {
    const rec = w.window();
    w.tab(rec, "T1");
    await w.main.persistShellState();
    if (ending === "quit") w.app.quit();
    else rec.win.emit("session-end");
    w.start();
    w.tab(w.window(), "T2");
    assert.equal(await w.main.persistShellState(), false);
    assert.equal(w.entries.includes("state-write"), false);
  });
}

const pickEndings = [
  ["its tab closes", (tab) => tab.view.webContents.emit("destroyed")],
  ["its page crashes and reloads", (tab) => tab.view.webContents.emit("render-process-gone", {}, { reason: "crashed" })],
  ["its page exits", (tab) => tab.view.webContents.emit("render-process-gone", {}, { reason: "clean-exit" })],
  ["its page navigates", (tab) => tab.view.webContents.emit("did-navigate")],
  ["its window closes", (tab, rec, w) => { rec.win.close(); return w.until("closed W1"); }]
];
for (const [ending, end] of pickEndings) {
  test(`a file picked for a save that has not landed is let go when ${ending}`, async (w) => {
    const rec = w.window();
    const holder = w.tab(rec, "T1");
    const other = w.tab(w.window(), "T2");
    const file = path.join(w.userData, "Picked.md");
    const picks = w.main.savePicks;
    const pick = (tab, id) => picks.claim(picks.ticket(tab.id), file, true, () => id);
    assert.equal(await pick(holder, "held"), "held");
    assert.equal(await pick(other, "refused"), null, "setup: another tab cannot pick the file");
    await end(holder, rec, w);
    assert.equal(await pick(other, "free"), "free");
  });
}

for (const [ending, end] of pickEndings) {
  test(`a picked file main is still writing when ${ending} stays held until the write settles`, async (w) => {
    const rec = w.window();
    const holder = w.tab(rec, "T1");
    const other = w.tab(w.window(), "T2");
    const file = path.join(w.userData, "Picked.md");
    const picks = w.main.savePicks;
    const pick = (tab, id) => picks.claim(picks.ticket(tab.id), file, true, () => id);
    assert.equal(await pick(holder, "held"), "held");
    const gate = Promise.withResolvers();
    const writing = picks.whileWriting("held", () => gate.promise);
    await end(holder, rec, w);
    assert.equal(await pick(other, "refused"), null);
    gate.resolve();
    await writing;
    assert.equal(await pick(other, "free"), "free");
  });
}

for (const [ending, end] of pickEndings) {
  test(`a file its tab was saving in place is let go when ${ending}`, async (w) => {
    const rec = w.window();
    const holder = w.tab(rec, "T1", { file: w.existing });
    const other = w.tab(w.window(), "T2");
    const picks = w.main.savePicks;
    const pick = (id) => picks.claim(picks.ticket(other.id), w.existing, true, () => id);
    picks.hold(holder.id, "home", w.existing);
    assert.equal(await pick("refused"), null);
    await end(holder, rec, w);
    assert.equal(await pick("free"), "free");
  });
}

test("a pick answered after its page navigated away is not kept for the tab", async (w) => {
  const holder = w.tab(w.window(), "T1");
  const other = w.tab(w.window(), "T2");
  const file = path.join(w.userData, "Picked.md");
  const picks = w.main.savePicks;
  const asked = picks.ticket(holder.id);
  holder.view.webContents.emit("did-navigate");
  assert.equal(await picks.claim(asked, file, true, () => "late"), "late");
  assert.equal(await picks.claim(picks.ticket(other.id), file, true, () => "free"), "free");
});

const failures = [];
test("several files handed over at once each open in a tab of their own", async (w) => {
  const rec = w.window();
  const empty = w.tab(rec, "T1");
  empty.ready = true;
  w.main.finishLaunchRestore();
  const other = path.join(w.userData, "other.md");
  fs.writeFileSync(other, "# other\n");
  w.app.emit("second-instance", {}, ["electron", "app", w.existing, other], w.userData);
  assert.deepEqual(empty.source, { kind: "file", absPath: w.existing });
  assert.equal(fileTabsFor(w, other).length, 1);
  assert.equal(w.main.tabs.size, 2);
});

test("a window remembered as maximised with no remembered bounds opens maximised", async (w) => {
  const maximised = w.main.createTabWindow({ maximized: true, bounds: null }), plain = w.window();
  // why: maximising a hidden window shows it, so a waiting window is maximised only as it is shown
  assert.equal(maximised.win.maximizedCalls, 0);
  w.app.emit("second-instance", {}, ["electron", "app"], w.userData);
  assert.equal(maximised.win.maximizedCalls, 1);
  assert.equal(plain.win.maximizedCalls, 0);
});

test("the tab strip and a tab page open no window, send only links outside and stay on their own pages", async (w) => {
  const rec = w.window();
  const tab = w.tab(rec, "T1");
  const pages = [[rec.win.webContents, "splitpage://tabstrip/index.html"], [tab.view.webContents, "splitpage://app/index.html"]];
  for (const [contents, own] of pages) {
    w.external.length = 0;
    for (const url of ["https://example.com/", "mailto:someone@example.com", "file:///secret", "splitpage://app/"]) {
      assert.deepEqual(contents.openWindow({ url }), { action: "deny" }, url);
    }
    assert.deepEqual(w.external, ["https://example.com/", "mailto:someone@example.com"]);
    w.external.length = 0;
    const stays = (url) => { const event = makeEvent(); contents.emit("will-navigate", event, url); return !event.prevented; };
    assert.equal(stays(own), true, own);
    const others = pages.map(([, url]) => url).filter((url) => url !== own);
    const lookalikes = ["splitpage://app.evil/", "splitpage://tabstrip.evil/", "https://x/?splitpage://app/"];
    for (const url of ["http://example.com/", "mailto:someone@example.com", "file:///secret", ...lookalikes, ...others]) assert.equal(stays(url), false, url);
    assert.deepEqual(w.external, ["http://example.com/", "https://x/?splitpage://app/"]);
  }
});

for (const c of cases) {
  const world = makeWorld(c.collabUi, c.launchArgs);
  try {
    await c.fn(world);
    console.log(`ok   - ${c.name}`);
  } catch (err) {
    failures.push(c.name);
    console.log(`FAIL - ${c.name}\n       ${String((err && err.stack) || err).split("\n").slice(0, 30).join("\n       ")}`);
  } finally {
    await wait(20);
    world.dispose();
  }
}

if (failures.length) {
  console.log(`\n${failures.length} FAILED of ${cases.length}`);
  process.exit(1);
}
console.log(`\nALL PASS (${cases.length} cases)`);
