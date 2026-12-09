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
const { pathKey } = require("../file-service.ts");

function restoreWith(t, windowTabs, drafts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-claim-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "script.splitpage");
  fs.writeFileSync(file, "{}");
  const windowId = "w".repeat(32);
  const reg = createTabRegistry({ pathKey, sharedScriptKey });
  const window = { id: windowId, activeTabId: null, tabIds: [] };
  const held = [];
  const notices = [];
  const restore = createSessionRestore({
    desktopState: { read: () => ({ windows: [{ windowId, activeTabId: null, tabs: windowTabs(file) }] }) },
    draftsList: () => drafts(file, windowId),
    draftStore: () => ({ hold: id => held.push(id) }),
    tabs: reg.tabs, windowsById: reg.windowsById, pathToTabId: reg.pathToTabId, claimRoutingKey: reg.claimRoutingKey,
    createTabWindow: () => { reg.windowsById.set(window.id, window); return window; },
    createTab: (id, o) => {
      const tab = { id: reg.mintUniqueTabId(o.tabId), windowId: id, source: o.source, launchIntent: o.launchIntent, pendingPayload: o.pendingPayload };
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
