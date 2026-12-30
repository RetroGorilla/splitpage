import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { sharedScriptKey } from "../../shared/shared-script.ts";
import { missingFileCopy } from "../../src/application/recovery/draft-restore.ts";

const require = createRequire(import.meta.url);
const { createDocumentIpc } = require("../ipc-document.ts");
const { createTabRegistry } = require("../tab-registry.ts");
const { createFileKeys, createFileRegistry, pathKey } = require("../file-service.ts");
const { createDraftStore } = require("../drafts.ts");

const T1 = "1".repeat(32);
const T2 = "2".repeat(32);
const T3 = "3".repeat(32);
const TAB_IDS = [T1, T2, T3];

function harness(t, canAttachFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "draft-take-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "script.splitpage");
  fs.writeFileSync(file, "{\"rows\":[]}");
  const fileKeys = createFileKeys();
  const reg = createTabRegistry({ pathKey, fileKeys, sharedScriptKey });
  const fileIds = createFileRegistry();
  const tab = (id, source) => {
    const made = { id, windowId: "w", source, fileId: null, pendingPayload: null, launchIntent: { type: "restore-draft" } };
    reg.tabs.set(id, made);
    reg.indexTabSource(made);
    return made;
  };
  const handlers = new Map();
  const detached = [];
  const makeStore = () => createDraftStore({ dir: path.join(dir, "drafts"), fs, fsp, path, crypto });
  let store = {
    take: async () => ({ header: { origin: { kind: "file", filePath: file } }, stateJson: "{}" }),
    release() {}
  };
  const { registerDocumentIpc } = createDocumentIpc({
    canAttachFile,
    tabOf: event => event.tab, fileIds, recents: { note() {} }, windowsById: reg.windowsById, testMode: false,
    tabs: reg.tabs, pathToTabId: reg.pathToTabId, tabOnFile: reg.tabOnFile, fileKeys,
    unindexTabSource: reg.unindexTabSource, indexTabSource: reg.indexTabSource,
    applyWindowTitle() {}, pushShellState() {}, persistShellState() {}, docClaims: { record() {} },
    flushPendingPayload() {}, deliverPendingJoin() {}, deliverMenuCommand() {}, restoreNotice: { isFor: () => false, deliver() {} },
    routeOpenPath: () => null, routeSharedRecent: () => null, nativeReplicaForDevice: async () => null,
    draftStore: () => store,
    detachSharedTab: owner => { detached.push(owner.id); },
    draftFiniteNumber: value => Number.isFinite(value) ? value : null, draftBodyTooLarge: () => false, buildDraftHeader: () => ({}),
    pendingDraftFlushes: new Map()
  });
  const register = (name, handler) => handlers.set(name, handler);
  registerDocumentIpc({ ipcHandle: register, ipcOn: register });
  const send = (owner, name, ...args) => handlers.get(`splitpage:${name}`)({ tab: owner }, ...args);
  return {
    reg, file, tab, makeStore, detached,
    useStore: next => { store = next; },
    write: owner => send(owner, "draft-write", { seq: 1, stateJson: "{}", baseJson: "null" }),
    take: owner => send(owner, "draft-take"),
    report: (owner, fileId = null) => send(owner, "set-document-state", { dirty: true, fileId }),
    done: (owner, outcome) => send(owner, "draft-restore-done", { outcome })
  };
}

for (const [name, sharedAttached, answer, detached] of [
  ["a stored draft ends the tab's hold on the shared script it left", true, { ok: true, seq: 1, bytes: 2 }, [T1]],
  ["a refused draft leaves the tab on its shared script", true, { ok: false, code: "ENOSPC" }, []],
  ["a stored draft of an ordinary script detaches nothing", false, { ok: true, seq: 1, bytes: 2 }, []]
]) {
  test(name, async t => {
    const h = harness(t);
    const owner = Object.assign(h.tab(T1, sharedAttached ? { kind: "shared", deployment: "crash", script: "left" } : { kind: "blank" }), { sharedAttached });
    const stored = Promise.withResolvers();
    h.useStore({ write: () => stored.promise });
    const writing = h.write(owner);
    await nextTurn();
    assert.deepEqual(h.detached, [], "nothing changes before the store answers");
    stored.resolve(answer);
    assert.deepEqual(await writing, answer);
    assert.deepEqual(h.detached, detached);
  });
}

test("draft take keeps the draft without reattaching a shared copy", async t => {
  const h = harness(t, () => false);
  const owner = h.tab(T1, { kind: "blank" });
  const taken = await h.take(owner);
  assert.equal(taken.stateJson, "{}");
  assert.equal(taken.file, null);
  assert.equal(taken.fileProblem, "open-elsewhere");
  assert.equal(h.reg.pathToTabId.has(pathKey(h.file)), false);
});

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

for (const draftThroughLink of [true, false]) {
  test(`a draft of a file another tab holds is handed back without it when ${draftThroughLink ? "the draft" : "that tab"} reaches the file through a folder link`, async t => {
    const h = harness(t);
    const linkedFolder = path.join(path.dirname(h.file), "Linked");
    fs.symlinkSync(path.dirname(h.file), linkedFolder, "junction");
    const linked = path.join(linkedFolder, "script.splitpage");
    const holding = draftThroughLink ? h.file : linked;
    const drafted = draftThroughLink ? linked : h.file;
    const draftOf = absPath => h.useStore({ take: async () => ({ header: { origin: { kind: "file", filePath: absPath } }, stateJson: "{}" }), release() {} });
    const holder = h.tab(T1, { kind: "blank" });
    draftOf(holding);
    assert.equal((await h.take(holder)).fileProblem, null);
    const draftTab = h.tab(T2, { kind: "blank" });
    draftOf(drafted);
    const taken = await h.take(draftTab);
    assert.equal(taken.fileProblem, "open-elsewhere");
    assert.equal(taken.file, null);
    assert.equal(taken.stateJson, "{}", "the recovered text is still handed over");
    assert.deepEqual(draftTab.source, { kind: "blank" });
    h.reg.unindexTabSource(holder);
    assert.equal((await h.take(draftTab)).fileProblem, null, "the refused draft left nothing held, and the freed file opens");
  });
}

test("a draft whose file no other tab holds reads it and holds it", async t => {
  const h = harness(t);
  const draftTab = h.tab(T2, { kind: "file", absPath: h.file });
  const taken = await h.take(draftTab);
  assert.equal(taken.fileProblem, null);
  assert.equal(taken.file.name, "script.splitpage");
  assert.deepEqual(draftTab.source, { kind: "file", absPath: h.file });
  assert.equal(h.reg.pathToTabId.get(pathKey(h.file)), T2);
});

for (const late of [false, true]) test(`a draft whose drive answers ${late ? "after more than two seconds is handed over without its file" : "within two seconds gets its file back"}`, async t => {
  const h = harness(t);
  const stat = fsp.stat;
  const drive = Promise.withResolvers();
  t.mock.method(fsp, "stat", async (target, ...args) => {
    if (target === path.parse(h.file).root) await drive.promise;
    return stat(target, ...args);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const draftTab = h.tab(T2, { kind: "file", absPath: h.file });
  const taking = h.take(draftTab);
  await nextTurn();
  t.mock.timers.tick(late ? 2000 : 1999);
  await nextTurn();
  await nextTurn();
  drive.resolve();
  const taken = await taking;
  if (late) {
    assert.equal(taken.fileProblem, "unreadable");
    assert.equal(taken.file, null);
    assert.equal(taken.stateJson, "{}", "the recovered text is handed over");
    assert.equal(h.reg.pathToTabId.get(pathKey(h.file)), undefined, "the tab no longer holds the file");
    return;
  }
  assert.equal(taken.fileProblem, null);
  assert.equal(taken.file?.name, "script.splitpage");
  assert.deepEqual(draftTab.source, { kind: "file", absPath: h.file });
});

function deferReads(t, file, readGate) {
  const stat = fsp.stat;
  const readFile = fsp.readFile;
  const info = fs.statSync(file);
  const bytes = fs.readFileSync(file);
  t.mock.method(fsp, "stat", async (target, ...args) => {
    if (target !== file) return stat(target, ...args);
    await readGate();
    return info;
  });
  t.mock.method(fsp, "readFile", (target, ...args) => target === file ? Promise.resolve(bytes) : readFile(target, ...args));
}

function* takeOrders(steps, done = []) {
  if (!steps.length) yield done;
  for (const step of steps) {
    if (step >= TAB_IDS.length && !done.includes(step - TAB_IDS.length)) continue;
    yield* takeOrders(steps.filter(other => other !== step), [...done, step]);
  }
}

test("three file drafts keep one attachment and all recovery data for every order of the awaits", { timeout: 20_000 }, async t => {
  const h = harness(t);
  const writer = h.makeStore();
  writer.init();
  const edits = Array.from(TAB_IDS.keys(), i => JSON.stringify({ rows: [{ id: "row", text: `draft edit ${i + 1}` }] }));
  for (const [i, id] of TAB_IDS.entries()) {
    const header = { schema: 1, title: `Draft ${i + 1}`, origin: { kind: "file", filePath: h.file, fileName: "script.splitpage" } };
    const written = await writer.write(id, header, edits[i], '{"rows":[]}', 1);
    assert.equal(written.ok, true, written.code);
  }
  let readGates;
  let startingRead;
  deferReads(t, h.file, () => readGates[startingRead].promise);
  const orders = [...takeOrders([0, 1, 2, 3, 4, 5])];
  assert.equal(orders.length, 90);
  const violations = [];
  for (const order of orders) {
    h.reg.tabs.clear();
    h.reg.pathToTabId.clear();
    const tabs = TAB_IDS.map((id, i) => h.tab(id, i === 0 ? { kind: "file", absPath: h.file } : { kind: "blank" }));
    const store = h.makeStore();
    store.init();
    const drafts = await Promise.all(TAB_IDS.map(id => store.take(id)));
    for (const id of TAB_IDS) store.hold(id);
    const draftGates = TAB_IDS.map(() => Promise.withResolvers());
    h.useStore({ ...store, take: id => draftGates[TAB_IDS.indexOf(id)].promise });
    readGates = TAB_IDS.map(() => Promise.withResolvers());
    const pending = tabs.map(h.take);
    for (const step of order) {
      if (step < TAB_IDS.length) {
        startingRead = step;
        draftGates[step].resolve(drafts[step]);
        await nextTurn();
        h.report(tabs[step]);
      } else {
        readGates[step - TAB_IDS.length].resolve();
        await nextTurn();
      }
    }
    const taken = await Promise.all(pending);
    assert.deepEqual(taken.map(result => result.stateJson), edits);
    for (const [i, tab] of tabs.entries()) {
      const entry = taken[i].file;
      h.done(tab, entry ? "applied" : "untitled-copy");
      h.report(tab, entry?.id);
    }
    const attached = tabs.filter(tab => tab.source.kind === "file");
    const notice = "The file these recovered changes belong to (script.splitpage) is already open in another tab — they are open here as an unsaved copy.";
    if (attached.length !== 1 || attached[0] !== tabs[0] || h.reg.pathToTabId.get(pathKey(h.file)) !== T1 ||
        !taken[0].file || taken.slice(1).some(result => result.file || missingFileCopy(result, "script.splitpage").notice !== notice)) {
      violations.push(`${order.join(",")} attached ${attached.length}`);
    }

    const afterCrash = h.makeStore();
    const recovered = afterCrash.init();
    assert.equal(recovered.previousSession, "running");
    assert.deepEqual(recovered.drafts.map(draft => draft.tabId).sort(), TAB_IDS);
    const reread = await Promise.all(TAB_IDS.map(id => afterCrash.take(id)));
    assert.deepEqual(reread.map(result => result.stateJson), edits);
  }
  assert.equal(violations.length, 0, `expected one attachment and two copies in every ordering, saw ${violations.slice(0, 5).join(" | ")}`);
});

test("a pending draft claims its file through the initial state report and frees it on cancellation", { timeout: 3000 }, async t => {
  const h = harness(t);
  const first = h.tab(T1, { kind: "blank" });
  const second = h.tab(T2, { kind: "blank" });
  const blockedRead = Promise.withResolvers();
  const reading = Promise.withResolvers();
  let reads = 0;
  deferReads(t, h.file, () => {
    if (++reads !== 1) return;
    reading.resolve();
    return blockedRead.promise;
  });
  const pending = h.take(first);
  await reading.promise;
  h.report(first);
  const claimant = h.reg.pathToTabId.get(pathKey(h.file));
  h.done(first, "kept");
  const claimAfterCancel = h.reg.pathToTabId.has(pathKey(h.file));
  try {
    const taken = await h.take(second);
    assert.equal(taken.file?.name, "script.splitpage");
  } finally {
    blockedRead.resolve();
  }
  const cancelled = await pending;
  assert.equal(claimant, T1);
  assert.equal(claimAfterCancel, false);
  assert.equal(cancelled, null);
  assert.deepEqual(first.source, { kind: "blank" });
  assert.equal(h.reg.pathToTabId.get(pathKey(h.file)), T2);
});

test("the restored file keeps its path when startup reports untitled before the draft is read", { timeout: 3000 }, async t => {
  const h = harness(t);
  const owner = h.tab(T1, { kind: "file", absPath: h.file });
  const copy = h.tab(T2, { kind: "blank" });
  h.report(owner);
  const taken = await h.take(copy);
  assert.equal(taken.fileProblem, "open-elsewhere");
  assert.equal(taken.file, null);
  assert.equal(h.reg.pathToTabId.get(pathKey(h.file)), owner.id);
});

test("a draft taken while another tab's read of the file fails is not told the file is open elsewhere", { timeout: 3000 }, async t => {
  const h = harness(t);
  const first = h.tab(T1, { kind: "file", absPath: h.file });
  const second = h.tab(T2, { kind: "blank" });
  const readFile = fsp.readFile;
  const locked = Promise.withResolvers();
  const reading = Promise.withResolvers();
  let reads = 0;
  t.mock.method(fsp, "readFile", async (target, ...args) => {
    if (target !== h.file || ++reads !== 1) return readFile(target, ...args);
    reading.resolve();
    await locked.promise;
    throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
  });
  const firstTake = h.take(first);
  await reading.promise;
  const secondTake = h.take(second);
  await nextTurn();
  locked.resolve();
  const [firstTaken, secondTaken] = await Promise.all([firstTake, secondTake]);
  assert.equal(firstTaken.fileProblem, "unreadable");
  assert.equal(firstTaken.file, null);
  assert.deepEqual(first.source, { kind: "blank" });
  assert.equal(secondTaken.fileProblem, null);
  assert.equal(secondTaken.file?.name, "script.splitpage");
  assert.equal(h.reg.pathToTabId.get(pathKey(h.file)), T2);
});

test("both drafts of a deleted file report it missing and leave the file unclaimed", { timeout: 3000 }, async t => {
  const h = harness(t);
  const first = h.tab(T1, { kind: "file", absPath: h.file });
  const second = h.tab(T2, { kind: "blank" });
  fs.unlinkSync(h.file);
  const taken = await Promise.all([h.take(second), h.take(first)]);
  assert.deepEqual(taken.map(result => result.fileProblem), ["missing", "missing"]);
  assert.deepEqual(taken.map(result => result.file), [null, null]);
  assert.equal(h.reg.pathToTabId.has(pathKey(h.file)), false);
});
