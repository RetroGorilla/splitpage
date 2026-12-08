import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { sharedScriptKey } from "../../shared/shared-script.ts";

const require = createRequire(import.meta.url);
const { createDocumentIpc } = require("../ipc-document.ts");
const { createTabRegistry } = require("../tab-registry.ts");
const { createFileRegistry, pathKey } = require("../file-service.ts");

const T1 = "1".repeat(32);
const T2 = "2".repeat(32);

function harness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "draft-take-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "script.splitpage");
  fs.writeFileSync(file, "{\"rows\":[]}");
  const reg = createTabRegistry({ pathKey, sharedScriptKey });
  const fileIds = createFileRegistry();
  const tab = (id, source) => {
    const made = { id, windowId: "w", source, fileId: null, pendingPayload: null };
    reg.tabs.set(id, made);
    reg.indexTabSource(made);
    return made;
  };
  const handlers = new Map();
  const { registerDocumentIpc } = createDocumentIpc({
    tabOf: event => event.tab, fileIds, recents: { note() {} }, windowsById: reg.windowsById, testMode: false,
    tabs: reg.tabs, pathToTabId: reg.pathToTabId,
    unindexTabSource: reg.unindexTabSource, indexTabSource: reg.indexTabSource,
    applyWindowTitle() {}, pushShellState() {}, persistShellState() {}, docClaims: { record() {} },
    flushPendingPayload() {}, deliverPendingJoin() {}, restoreNotice: { isFor: () => false, deliver() {} },
    routeOpenPath: () => null, routeSharedRecent: () => null, nativeReplicaForDevice: async () => null,
    draftStore: () => ({ take: async () => ({ header: { origin: { kind: "file", filePath: file } }, stateJson: "{}" }) }),
    draftFiniteNumber: () => null, draftBodyTooLarge: () => false, buildDraftHeader: () => ({}),
    draftsPreviousSession: () => "clean-exit", pendingDraftFlushes: new Map()
  });
  registerDocumentIpc({ ipcHandle: (name, handler) => handlers.set(name, handler), ipcOn: () => {} });
  return { reg, file, tab, take: owner => handlers.get("splitpage:draft-take")({ tab: owner }) };
}

test("a draft whose file another tab holds is handed back without the file and leaves the claim alone", async t => {
  const h = harness(t);
  h.tab(T1, { kind: "file", absPath: h.file });
  const draftTab = h.tab(T2, { kind: "blank" });
  const taken = await h.take(draftTab);
  assert.equal(taken.file, null);
  assert.equal(taken.fileProblem, "open-elsewhere");
  assert.deepEqual(draftTab.source, { kind: "blank" });
  assert.equal(draftTab.fileId, null);
  assert.equal(h.reg.pathToTabId.get(pathKey(h.file)), T1);
});

test("a draft whose file no other tab holds reads it and holds it", async t => {
  const h = harness(t);
  const draftTab = h.tab(T2, { kind: "file", absPath: h.file });
  const taken = await h.take(draftTab);
  assert.equal(taken.fileProblem, null);
  assert.equal(taken.file.name, "script.splitpage");
  assert.deepEqual(draftTab.source, { kind: "file", absPath: h.file });
  assert.equal(h.reg.pathToTabId.get(pathKey(h.file)), T2);
});
