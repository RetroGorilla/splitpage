import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { sharedScriptKey } from "../../shared/shared-script.ts";

const require = createRequire(import.meta.url);
const { createSessionRestore } = require("../session-restore.ts");
const { createTabRegistry } = require("../tab-registry.ts");
const { createFileKeys, pathKey } = require("../file-service.ts");
const { createUnreachableTabs, driveAnswers } = require("../unreachable-tabs.ts");

async function restoreWith(t, windowTabs, drafts, { activeTabId = null, store = { hasDraft: () => false }, settle = true, reservedForCopy } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-claim-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "script.splitpage");
  fs.writeFileSync(file, "{}");
  const windowId = "w".repeat(32);
  const fileKeys = createFileKeys();
  const reg = createTabRegistry({ pathKey, fileKeys, sharedScriptKey });
  const window = { id: windowId, activeTabId: null, tabIds: [] };
  const held = [];
  const notices = [];
  const createTab = (id, o) => {
    const tab = { id: reg.mintUniqueTabId(o.tabId), windowId: id, source: o.source, launchIntent: o.launchIntent, pendingPayload: o.pendingPayload, deferred: !!o.deferred, title: o.title };
    reg.tabs.set(tab.id, tab);
    reg.indexTabSource(tab);
    const at = typeof o.index === "number" ? Math.max(0, Math.min(o.index, window.tabIds.length)) : window.tabIds.length;
    window.tabIds.splice(at, 0, tab.id);
    return tab;
  };
  const pages = [];
  function WebContentsView() {
    const on = {};
    const page = { urls: [], click: url => on["will-navigate"]({ preventDefault() {} }, url) };
    pages.push(page);
    return {
      webContents: { loadURL: async url => { page.urls.push(decodeURIComponent(url)); }, on: (name, fn) => { on[name] = fn; },
        setWindowOpenHandler() {}, isDestroyed: () => false, close() { page.closed = true; } },
      setBounds() {}, setVisible() {}, setBackgroundColor() {}
    };
  }
  window.win = { isFocused: () => true, contentView: { addChildView() {}, removeChildView() {} } };
  const open = tab => { tab.deferred = false; };
  const layout = () => {
    for (const id of window.tabIds) {
      const tab = reg.tabs.get(id);
      const active = id === window.activeTabId;
      if (!waiting.cover(tab, window, active, {}) && active) open(tab);
    }
  };
  const waiting = createUnreachableTabs({
    WebContentsView, background: () => "#0F0E0C", tabs: reg.tabs, windowsById: reg.windowsById, fileKeys,
    restoreNotice: { set: (tabId, skipped) => notices.push({ tabId, skipped }), deliver: () => {} },
    tabOnFile: reg.tabOnFile, unindexTabSource: reg.unindexTabSource, persistShellState: () => {},
    hasDraft: id => !!store && store.hasDraft(id), noteRecent: () => {}, activateTab: id => { window.activeTabId = id; layout(); },
    openView: open, layoutWindow: layout, createTab,
    destroyTabView: id => { reg.unindexTabSource(reg.tabs.get(id)); reg.tabs.delete(id); window.tabIds.splice(window.tabIds.indexOf(id), 1); if (window.activeTabId === id) window.activeTabId = window.tabIds[0]; }
  });
  let checked;
  const restore = createSessionRestore({
    reservedForCopy,
    desktopState: { read: () => ({ windows: [{ windowId, activeTabId, tabs: windowTabs(file) }] }) },
    draftsList: () => drafts(file, windowId),
    draftStore: () => store && { hold: id => held.push(id), ...store },
    tabs: reg.tabs, windowsById: reg.windowsById, pathToTabId: reg.pathToTabId, claimRoutingKey: reg.claimRoutingKey,
    unreachableTabs: { hold: waiting.hold, check: () => (checked = waiting.check()), afterCheck: waiting.afterCheck },
    createTabWindow: () => { reg.windowsById.set(window.id, window); return window; },
    createTab,
    activateTab: id => { window.activeTabId = id; layout(); },
    liveWindows: () => [window],
    firstWindowRecord: () => window,
    payloadForSource: s => s && s.kind === "file" ? { kind: "open-file", absPath: s.absPath } : null,
    routeLaunchFile: () => {},
    argvFilesToOpen: [],
    persistShellState: () => {}
  });
  restore.restoreSessionAtLaunch();
  if (settle) await checked;
  const onFile = [...reg.tabs.values()].filter(tab => tab.source.kind === "file" && pathKey(tab.source.absPath) === pathKey(file));
  return { reg, window, held, notices, file, onFile, pages, checked: () => checked };
}

const T1 = "1".repeat(32);
const T2 = "2".repeat(32);
const T3 = "3".repeat(32);

test("a file that is gone is reported missing, and one that cannot be read is reported unreadable", async t => {
  const stat = fs.promises.stat;
  const lockedName = "locked.splitpage";
  t.mock.method(fs.promises, "stat", async (target, ...args) => {
    if (path.basename(String(target)) !== lockedName) return stat(target, ...args);
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  });
  const r = await restoreWith(t,
    file => [
      { tabId: T1, source: { kind: "file", absPath: path.join(path.dirname(file), "gone.splitpage") }, lastKnownTitle: "" },
      { tabId: T2, source: { kind: "file", absPath: path.join(path.dirname(file), lockedName) }, lastKnownTitle: "" }
    ],
    () => []);
  assert.deepEqual(r.notices.map(notice => notice.skipped), [[
    { name: "gone.splitpage", reason: "missing" },
    { name: lockedName, reason: "unreadable" }
  ]]);
});

for (const orphan of [false, true]) {
  test("a draft on a reserved shared copy restores without its file, orphan " + orphan, async t => {
    const r = await restoreWith(t,
      file => orphan ? [{ tabId: T1, source: { kind: "blank" } }] : [{ tabId: T3, source: { kind: "file", absPath: file } }],
      file => [{ tabId: T3, status: "ok", filePath: file }], { reservedForCopy: () => true });
    assert.deepEqual(r.reg.tabs.get(T3).source, { kind: "blank" });
    assert.equal(r.reg.tabs.get(T3).pendingPayload, null);
    assert.equal(r.reg.pathToTabId.has(pathKey(r.file)), false);
    assert.deepEqual(r.held, [T3]);
  });
}

test("a kept draft of a file that cannot be read keeps its link to the file", async t => {
  const stat = fs.promises.stat;
  t.mock.method(fs.promises, "stat", async (target, ...args) => {
    if (path.basename(String(target)) !== "script.splitpage") return stat(target, ...args);
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  });
  const r = await restoreWith(t,
    file => [{ tabId: T3, source: { kind: "file", absPath: file }, lastKnownTitle: "" }],
    file => [{ tabId: T3, status: "ok", filePath: file }]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T3]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T3);
  assert.deepEqual(r.reg.tabs.get(T3).pendingPayload, { kind: "open-file", absPath: r.file });
  assert.deepEqual(r.held, [T3]);
  assert.deepEqual(r.notices, []);
});

for (const draftFirst of [false, true]) {
  test(`a kept draft of a file another tab restores comes back untitled${draftFirst ? ", even placed before that tab" : ""}`, async t => {
    const r = await restoreWith(t,
      file => [{ tabId: T1, source: { kind: "file", absPath: file }, lastKnownTitle: "" }],
      (file, windowKey) => [{ tabId: T2, status: "ok", filePath: file, placement: { windowKey, index: draftFirst ? 0 : 1 } }]);
    assert.deepEqual(r.onFile.map(tab => tab.id), [T1], "only one tab holds the file");
    assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T1);
    const draft = r.reg.tabs.get(T2);
    assert.deepEqual(draft.source, { kind: "blank" });
    assert.equal(draft.launchIntent.type, "restore-draft");
    assert.equal(draft.pendingPayload, null);
    assert.deepEqual(r.held, [T2], "the draft is still held for its restore");
  });
}

test("a tab's own draft whose file another restored tab holds comes back untitled", async t => {
  const r = await restoreWith(t,
    file => [{ tabId: T2, source: { kind: "blank" }, lastKnownTitle: "" }, { tabId: T1, source: { kind: "file", absPath: file }, lastKnownTitle: "" }],
    file => [{ tabId: T2, status: "ok", filePath: file }]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T1]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T1);
  assert.deepEqual(r.reg.tabs.get(T2).source, { kind: "blank" });
});

test("two kept drafts of one file: the first holds it, the second comes back untitled", async t => {
  const r = await restoreWith(t,
    () => [],
    (file, windowKey) => [
      { tabId: T1, status: "ok", filePath: file, placement: { windowKey, index: 0 } },
      { tabId: T2, status: "ok", filePath: file, placement: { windowKey, index: 1 } }
    ]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T1]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T1);
  assert.deepEqual(r.reg.tabs.get(T2).source, { kind: "blank" });
});

test("a kept draft of a file no other tab holds still reopens it", async t => {
  const r = await restoreWith(t, () => [], (file, windowKey) => [{ tabId: T2, status: "ok", filePath: file, placement: { windowKey, index: 0 } }]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T2]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T2);
  assert.deepEqual(r.reg.tabs.get(T2).pendingPayload, { kind: "open-file", absPath: r.file });
});

const fileTab = (tabId, absPath) => ({ tabId, source: { kind: "file", absPath }, lastKnownTitle: "Saved title" });
const deferredIds = r => [...r.reg.tabs.values()].filter(tab => tab.deferred).map(tab => tab.id);
const beside = file => { const other = path.join(path.dirname(file), "other.splitpage"); fs.writeFileSync(other, "{}"); return other; };

test("only an inactive file tab with no draft waits for its page, with its saved title and file to open", async t => {
  const r = await restoreWith(t, file => [fileTab(T1, file), fileTab(T2, beside(file))], () => [], { activeTabId: T2 });
  assert.deepEqual(deferredIds(r), [T1]);
  assert.equal(r.reg.tabs.get(T1).title, "Saved title");
  assert.deepEqual(r.reg.tabs.get(T1).pendingPayload, { kind: "open-file", absPath: r.file });
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T1);
  assert.equal(r.window.activeTabId, T2);
});

for (const [why, store, drafts] of [
  ["its draft can be restored", { hasDraft: id => id === T1 }, file => [{ tabId: T1, status: "ok", filePath: file }]],
  ["its draft is from a newer version", { hasDraft: id => id === T1 }, () => [{ tabId: T1, status: "unsupported" }]],
  ["a draft is on disk but was not listed", { hasDraft: id => id === T1 }, () => []],
  ["the draft check fails", { hasDraft: () => { throw new Error("EIO"); } }, () => []],
  ["the draft store is unavailable", null, () => []]
]) {
  test(`an inactive file tab opens at once when ${why}`, async t => {
    const r = await restoreWith(t, file => [fileTab(T1, file), fileTab(T2, beside(file))], drafts, { activeTabId: T2, store });
    assert.deepEqual(deferredIds(r), []);
    assert.deepEqual([...r.reg.tabs.keys()], [T1, T2]);
  });
}

test("two tabs saved on one path come back as the first of them", async t => {
  const r = await restoreWith(t, file => [fileTab(T1, file), fileTab(T3, file), fileTab(T2, beside(file))], () => [], { activeTabId: T2 });
  assert.deepEqual([...r.reg.tabs.keys()], [T1, T2]);
  assert.deepEqual(deferredIds(r), [T1]);
});

test("a tab restores its standalone draft before trying the persisted shared reference", () => {
  const shared = { deployment: "relay", script: "script", address: "https://relay.example" };
  const tabId = "a".repeat(32);
  const other = "b".repeat(32);
  const window = { id: "window", activeTabId: tabId, tabIds: [] };
  const persisted = {
    windows: [{ windowId: window.id, activeTabId: tabId, tabs: [
      { tabId, source: { kind: "blank" }, shared },
      { tabId: other, source: { kind: "blank" }, shared }
    ] }]
  };
  const tabs = new Map(), windowsById = new Map([[window.id, window]]);
  const held = [];
  let written;
  const restore = createSessionRestore({
    desktopState: { read: () => persisted },
    draftsList: () => [{ tabId, status: "ok" }],
    draftStore: () => ({ hold: id => held.push(id) }),
    tabs, windowsById,
    createTabWindow: () => window,
    createTab: (_window, options) => {
      const tab = { ...options, id: options.tabId };
      tabs.set(tab.id, tab);
      window.tabIds.push(tab.id);
      return tab;
    },
    activateTab: id => { window.activeTabId = id; },
    liveWindows: () => [window],
    firstWindowRecord: () => window,
    payloadForSource: () => null,
    argvFilesToOpen: [],
    restoreShared: true,
    persistShellState: () => { written = [...tabs.values()]; },
    unreachableTabs: { hold: () => {}, check: () => {}, afterCheck: run => run() }
  });
  restore.restoreSessionAtLaunch();
  assert.equal(window.activeTabId, tabId);
  assert.deepEqual(held, [tabId]);
  assert.deepEqual(written.map(tab => [tab.id, tab.launchIntent.type, tab.shared]), [
    [tabId, "restore-draft", shared],
    [other, "blank", shared]
  ]);
});

const throughLink = file => {
  const linked = path.join(path.dirname(file), "linked");
  if (!fs.existsSync(linked)) fs.symlinkSync(path.dirname(file), linked, "junction");
  return path.join(linked, path.basename(file));
};

test("a tab waiting on a file gives way to a kept draft that holds it under another spelling", async t => {
  const r = await restoreWith(t, file => [fileTab(T1, throughLink(file))],
    (file, windowKey) => [{ tabId: T2, status: "ok", filePath: file, placement: { windowKey, index: 1 } }], { activeTabId: T1 });
  assert.deepEqual([...r.reg.tabs.keys()], [T2]);
  assert.equal(r.window.activeTabId, T2);
  assert.deepEqual(r.reg.tabs.get(T2).source, { kind: "file", absPath: r.file });
});

test("a waiting tab with a draft of its own never gives way: it comes back untitled with the draft", async t => {
  const r = await restoreWith(t, file => [fileTab(T1, throughLink(file))],
    (file, windowKey) => [{ tabId: T2, status: "ok", filePath: file, placement: { windowKey, index: 1 } }],
    { activeTabId: T1, store: { hasDraft: () => true } });
  assert.deepEqual([...r.reg.tabs.keys()], [T1, T2]);
  assert.deepEqual([r.reg.tabs.get(T1).source, r.reg.tabs.get(T1).pendingPayload, r.reg.tabs.get(T1).deferred], [{ kind: "blank" }, null, false]);
  assert.equal(r.window.activeTabId, T1);
});

test("everyone asking whether one drive answers shares one question, and a later one asks again", async t => {
  const root = path.parse(os.tmpdir()).root;
  const drive = Promise.withResolvers();
  const stat = t.mock.method(fs.promises, "stat", () => drive.promise);
  const r = await restoreWith(t, file => [fileTab(T1, file), fileTab(T2, beside(file))], () => [], { activeTabId: T1, settle: false });
  const asked = [driveAnswers(r.file), driveAnswers(path.join(root, "elsewhere", "x.md"))];
  const roots = () => stat.mock.calls.filter(call => String(call.arguments[0]) === path.parse(r.file).root).length;
  assert.equal(roots(), 1);
  drive.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
  assert.deepEqual(await Promise.all(asked), [false, false]);
  await r.checked();
  await driveAnswers(r.file);
  assert.equal(roots(), 2);
});

test("a file whose drive does not answer keeps its tab, says so, and opens when the answer comes", async t => {
  const stat = fs.promises.stat;
  const answers = [];
  t.mock.method(fs.promises, "stat", (target, ...args) => path.basename(String(target)) !== "script.splitpage"
    ? stat(target, ...args)
    : new Promise(resolve => answers.push(() => resolve(stat(target, ...args)))));
  const r = await restoreWith(t, file => [fileTab(T1, file)], () => [], { activeTabId: T1, settle: false });
  assert.deepEqual([...r.reg.tabs.keys()], [T1], "the tab is there before the disk is asked");
  assert.match(r.pages[0].urls.at(-1), /Opening script\.splitpage/);
  await r.checked();
  assert.match(r.pages[0].urls.at(-1), /cannot reach script\.splitpage/);
  assert.deepEqual([r.reg.tabs.get(T1).source.absPath, r.reg.tabs.get(T1).deferred, r.notices], [r.file, true, []]);
  answers[0]();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(r.reg.tabs.get(T1).deferred, false);
  assert.equal(r.pages[0].closed, true);
});

test("Try again on a tab that could not be reached opens it once the drive is back", async t => {
  const stat = fs.promises.stat;
  let away = true;
  t.mock.method(fs.promises, "stat", async (target, ...args) => {
    if (away) throw Object.assign(new Error("ENOENT: no such share"), { code: "ENOENT" });
    return stat(target, ...args);
  });
  const r = await restoreWith(t, file => [fileTab(T1, file)], () => [], { activeTabId: T1 });
  assert.match(r.pages[0].urls.at(-1), /cannot reach script\.splitpage/);
  assert.deepEqual(r.notices, []);
  r.pages[0].click("splitpage-retry:");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(r.pages[0].urls.at(-1), /cannot reach/);
  away = false;
  r.pages[0].click("splitpage-retry:");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(r.reg.tabs.get(T1).deferred, false);
  assert.equal(r.pages[0].closed, true);
});

test("a window whose only file is gone gets a blank tab and the notice", async t => {
  const r = await restoreWith(t, file => [fileTab(T1, path.join(path.dirname(file), "gone.splitpage"))], () => [], { activeTabId: T1 });
  assert.deepEqual([...r.reg.tabs.values()].map(tab => tab.source.kind), ["blank"]);
  assert.deepEqual(r.notices.map(n => n.skipped), [[{ name: "gone.splitpage", reason: "missing" }]]);
});
