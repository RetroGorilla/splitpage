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

function restoreWith(t, windowTabs, drafts, { activeTabId = null, store = { hasDraft: () => false } } = {}) {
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
  const restore = createSessionRestore({
    desktopState: { read: () => ({ windows: [{ windowId, activeTabId, tabs: windowTabs(file) }] }) },
    draftsList: () => drafts(file, windowId),
    draftStore: () => store && { hold: id => held.push(id), ...store },
    tabs: reg.tabs, windowsById: reg.windowsById, pathToTabId: reg.pathToTabId, claimRoutingKey: reg.claimRoutingKey, fileKeys,
    createTabWindow: () => { reg.windowsById.set(window.id, window); return window; },
    createTab: (id, o) => {
      const tab = { id: reg.mintUniqueTabId(o.tabId), windowId: id, source: o.source, launchIntent: o.launchIntent, pendingPayload: o.pendingPayload, deferred: !!o.deferred, title: o.title };
      reg.tabs.set(tab.id, tab);
      reg.indexTabSource(tab);
      const at = typeof o.index === "number" ? Math.max(0, Math.min(o.index, window.tabIds.length)) : window.tabIds.length;
      window.tabIds.splice(at, 0, tab.id);
      return tab;
    },
    activateTab: id => { window.activeTabId = id; },
    liveWindows: () => [window],
    firstWindowRecord: () => window,
    payloadForSource: s => s && s.kind === "file" ? { kind: "open-file", absPath: s.absPath } : null,
    routeLaunchFile: () => {},
    argvFilesToOpen: [],
    restoreNotice: { set: (tabId, skipped) => notices.push({ tabId, skipped }) },
    persistShellState: () => {}
  });
  restore.restoreSessionAtLaunch();
  const onFile = [...reg.tabs.values()].filter(tab => tab.source.kind === "file" && pathKey(tab.source.absPath) === pathKey(file));
  return { reg, window, held, notices, file, onFile };
}

const T1 = "1".repeat(32);
const T2 = "2".repeat(32);
const T3 = "3".repeat(32);

test("a file that is gone is reported missing, and one that cannot be read is reported unreadable", t => {
  const statSync = fs.statSync;
  const lockedName = "locked.splitpage";
  t.mock.method(fs, "statSync", (target, ...args) => {
    if (path.basename(String(target)) !== lockedName) return statSync(target, ...args);
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  });
  const r = restoreWith(t,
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

test("a kept draft of a file that cannot be read keeps its link to the file", t => {
  const statSync = fs.statSync;
  t.mock.method(fs, "statSync", (target, ...args) => {
    if (path.basename(String(target)) !== "script.splitpage") return statSync(target, ...args);
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  });
  const r = restoreWith(t,
    file => [{ tabId: T3, source: { kind: "file", absPath: file }, lastKnownTitle: "" }],
    file => [{ tabId: T3, status: "ok", filePath: file }]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T3]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T3);
  assert.deepEqual(r.reg.tabs.get(T3).pendingPayload, { kind: "open-file", absPath: r.file });
  assert.deepEqual(r.held, [T3]);
  assert.deepEqual(r.notices, []);
});

for (const draftFirst of [false, true]) {
  test(`a kept draft of a file another tab restores comes back untitled${draftFirst ? ", even placed before that tab" : ""}`, t => {
    const r = restoreWith(t,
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

test("a tab's own draft whose file another restored tab holds comes back untitled", t => {
  const r = restoreWith(t,
    file => [{ tabId: T2, source: { kind: "blank" }, lastKnownTitle: "" }, { tabId: T1, source: { kind: "file", absPath: file }, lastKnownTitle: "" }],
    file => [{ tabId: T2, status: "ok", filePath: file }]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T1]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T1);
  assert.deepEqual(r.reg.tabs.get(T2).source, { kind: "blank" });
});

test("two kept drafts of one file: the first holds it, the second comes back untitled", t => {
  const r = restoreWith(t,
    () => [],
    (file, windowKey) => [
      { tabId: T1, status: "ok", filePath: file, placement: { windowKey, index: 0 } },
      { tabId: T2, status: "ok", filePath: file, placement: { windowKey, index: 1 } }
    ]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T1]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T1);
  assert.deepEqual(r.reg.tabs.get(T2).source, { kind: "blank" });
});

test("a kept draft of a file no other tab holds still reopens it", t => {
  const r = restoreWith(t, () => [], (file, windowKey) => [{ tabId: T2, status: "ok", filePath: file, placement: { windowKey, index: 0 } }]);
  assert.deepEqual(r.onFile.map(tab => tab.id), [T2]);
  assert.equal(r.reg.pathToTabId.get(pathKey(r.file)), T2);
  assert.deepEqual(r.reg.tabs.get(T2).pendingPayload, { kind: "open-file", absPath: r.file });
});

const fileTab = (tabId, absPath) => ({ tabId, source: { kind: "file", absPath }, lastKnownTitle: "Saved title" });
const deferredIds = r => [...r.reg.tabs.values()].filter(tab => tab.deferred).map(tab => tab.id);
const beside = file => { const other = path.join(path.dirname(file), "other.splitpage"); fs.writeFileSync(other, "{}"); return other; };

test("only an inactive file tab with no draft waits for its page, with its saved title and file to open", t => {
  const r = restoreWith(t, file => [fileTab(T1, file), fileTab(T2, beside(file))], () => [], { activeTabId: T2 });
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
  test(`an inactive file tab opens at once when ${why}`, t => {
    const r = restoreWith(t, file => [fileTab(T1, file), fileTab(T2, beside(file))], drafts, { activeTabId: T2, store });
    assert.deepEqual(deferredIds(r), []);
    assert.deepEqual([...r.reg.tabs.keys()], [T1, T2]);
  });
}

test("a second inactive tab on one path is uncertain and opens at once", t => {
  const r = restoreWith(t, file => [fileTab(T1, file), fileTab(T3, file), fileTab(T2, beside(file))], () => [], { activeTabId: T2 });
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
    persistShellState: () => { written = [...tabs.values()]; }
  });
  restore.restoreSessionAtLaunch();
  assert.equal(window.activeTabId, tabId);
  assert.deepEqual(held, [tabId]);
  assert.deepEqual(written.map(tab => [tab.id, tab.launchIntent.type, tab.shared]), [
    [tabId, "restore-draft", shared],
    [other, "blank", shared]
  ]);
});
