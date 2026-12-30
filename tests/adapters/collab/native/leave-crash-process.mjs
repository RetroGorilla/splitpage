import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp } from "../../../../src/test/_app-boot.mjs";
import { splitCell, typeAt } from "../../../../src/test/_solo-format4.mjs";
import { makeFakeDesktopBackend } from "../../../../src/adapters/desktop/fake-desktop.ts";
import { createDesktopNativeLocalStore } from "../../../../src/adapters/collab/native/desktop-local-store.ts";
import { startNewScript } from "../../../../src/bootstrap/wiring/file-menu-controls.ts";
import { currentDocument, sharedSession } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { readNativeMembership } from "../../../../shared/native-membership.ts";
import { readSharedScriptCatalogueEntry, readSharedScriptIdentity, sharedScriptKey } from "../../../../shared/shared-script.ts";
import { desktopTestCipher } from "./desktop-local-store-fixture.ts";
import { olderState, seedSession, STORE_OPTIONS } from "./local-store-fixture.ts";
import { sharedHook } from "./shared-hook.ts";
import { structureScript } from "./structure-harness.ts";

const { structuredClone } = globalThis;
const require = createRequire(import.meta.url);
const { createDraftStore } = require("../../../../desktop/drafts.ts");
const { createNativeReplicaIpc } = require("../../../../desktop/native-replica-ipc.ts");
const { createDesktopStateStore } = require("../../../../desktop/desktop-state.ts");
const { createTabRegistry } = require("../../../../desktop/tab-registry.ts");
const { createFileKeys, createFileRegistry, pathKey } = require("../../../../desktop/file-service.ts");
const { createDocumentIpc } = require("../../../../desktop/ipc-document.ts");
const { createSessionRestore } = require("../../../../desktop/session-restore.ts");

Reflect.set(globalThis, "SPLITPAGE_COLLAB_UI", true);

const { phase, directory, format = 4, killAt, typing = false, refuse, hang = false, draftDelay = 0, eraseDelay = 0, stateRefused = false,
  replace = false, waitMs = 0, thenJoin = false } = JSON.parse(process.argv[2]);
const TAB = "f".repeat(32), WINDOW = "e".repeat(32);
const IDENTITY = { deployment: "crash", script: "left" }, NAME = sharedScriptKey(IDENTITY);
const JOINED = { deployment: "crash", script: "joined" };
const WORDS = "Words kept nowhere else";
const report = value => { fs.writeSync(1, "\nREPORT " + JSON.stringify(value) + "\n"); };
const die = () => { process.kill(process.pid, "SIGKILL"); };
const reached = step => { if (killAt === step) { report({ killed: step }); die(); } };

const hung = { ...fs.promises, open: () => new Promise(() => {}) };
const drafts = createDraftStore({
  dir: path.join(directory, "drafts"), fs, fsp: hang ? hung : fs.promises, path, crypto,
  testHooks: {
    ...(refuse && { failNext: { code: refuse, count: 1000 } }),
    ...(typing && { writeDelayMs: 60 }),
    ...(killAt === "draft-half-written" && { killBeforeRenameAt: 1, onKill: () => reached("draft-half-written") })
  }
});
const kept = drafts.init();
const state = createDesktopStateStore({
  filePath: () => path.join(directory, "desktop-state.json"), pathKey,
  shared: { identity: readSharedScriptIdentity, entry: readSharedScriptCatalogueEntry }
});
const registry = createTabRegistry({ pathKey, fileKeys: createFileKeys(), sharedScriptKey });
const tab = { id: TAB, windowId: WINDOW, source: { kind: "blank" }, fileId: null, title: "", dirty: false, launchIntent: { type: "blank" } };
const listed = () => (state.read().sharedScripts ?? []).some(entry => sharedScriptKey(entry) === NAME);
const cipher = desktopTestCipher(crypto.createHash("sha256").update("leave crash").digest());
let membershipRefused = false;
const replicas = createNativeReplicaIpc(directory, readNativeMembership, undefined, { ...cipher, encrypt(token) {
  if (membershipRefused) throw new Error("The membership was not written.");
  return cipher.encrypt(token);
} });
const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false });

let leaving = false;
const writeState = change => leaving && stateRefused ? Promise.resolve(false) : state.write(change);

function persist() {
  return writeState(current => ({ ...current, windows: [{
    windowId: WINDOW, bounds: null, maximized: false, activeTabId: TAB,
    tabs: [{ tabId: TAB, source: tab.source, lastKnownTitle: tab.title }]
  }] }));
}

function setSource(source, sharedAttached) {
  registry.unindexTabSource(tab);
  Object.assign(tab, { source, sharedAttached });
  registry.indexTabSource(tab);
}

const detachSharedTab = () => registry.leaveShared(tab, { kind: "blank" }, persist);

const catalogue = {
  focus: () => false,
  async note(name, raw) {
    const entry = readSharedScriptCatalogueEntry(raw);
    assert.ok(entry);
    setSource({ kind: "shared", ...IDENTITY }, true);
    await persist();
    return state.write(current => ({ ...current, sharedScripts: [entry] }));
  },
  async forgot() {
    reached("copy-erased");
    if (!await writeState(current => ({ ...current, sharedScripts: [] }))) throw new Error("The state was not written.");
  },
  detached: name => registry.departureStored(tab, name, detachSharedTab, persist)
};

async function invoke(request) {
  if (request[0] === "forget") {
    reached("before-erase");
    await delay(eraseDelay);
  }
  return structuredClone(await replicas(sender, structuredClone(request), undefined, catalogue));
}

function documentIpc() {
  const handlers = new Map(), noop = () => {};
  const register = (name, handler) => handlers.set(name, handler);
  createDocumentIpc({
    tabOf: () => tab, tabs: registry.tabs, pathToTabId: registry.pathToTabId, tabOnFile: registry.tabOnFile, fileKeys: createFileKeys(),
    fileIds: createFileRegistry(), unindexTabSource: registry.unindexTabSource, indexTabSource: registry.indexTabSource,
    recents: { note: noop }, windowsById: registry.windowsById, applyWindowTitle: noop, pushShellState: noop, persistShellState: persist,
    docClaims: { record: noop }, testMode: false, flushPendingPayload: noop, deliverPendingJoin: noop, deliverMenuCommand: noop,
    restoreNotice: { isFor: () => false, deliver: noop }, draftStore: () => drafts, detachSharedTab,
    draftFiniteNumber: value => Number.isFinite(value) ? value : null, draftBodyTooLarge: () => false,
    buildDraftHeader: (_tab, payload) => ({ title: payload.title, docId: payload.docId, docIdWrittenOut: false, schema: payload.schema,
      editSeq: payload.editSeq, origin: { kind: payload.originKind }, placement: { windowKey: WINDOW, index: 0, active: true } }),
    pendingDraftFlushes: new Map()
  }).registerDocumentIpc({ ipcHandle: register, ipcOn: register });
  return (name, payload) => handlers.get("splitpage:" + name)({ sender }, payload);
}

function launch() {
  const window = { id: WINDOW, tabIds: [] };
  let made;
  createSessionRestore({
    desktopState: state, draftStore: () => drafts, draftsList: drafts.list, tabs: registry.tabs, windowsById: registry.windowsById,
    pathToTabId: registry.pathToTabId, claimRoutingKey: registry.claimRoutingKey,
    unreachableTabs: { hold() {}, check: () => Promise.resolve(), afterCheck: run => run() },
    createTabWindow() { registry.windowsById.set(WINDOW, window); return window; },
    createTab(_window, spec) {
      made = Object.assign(tab, { source: spec.source, launchIntent: spec.launchIntent });
      registry.tabs.set(TAB, tab);
      window.tabIds.push(TAB);
      return made;
    },
    activateTab() {}, liveWindows: () => [window], firstWindowRecord: () => window, payloadForSource: () => null,
    argvFilesToOpen: [], persistShellState() {}, restoreShared: true, canRestoreShared: listed
  }).restoreSessionAtLaunch(kept);
  return made;
}

function useDesktop(launchIntent) {
  const send = documentIpc();
  const backend = Object.assign(makeFakeDesktopBackend({ history: true, blobs: true }), {
    tabId: TAB, launchIntent, hasDraftToRestore: launchIntent.type === "restore-draft", hadPriorSession: phase === "restart",
    nativeReplica: invoke,
    listRecents: async () => listed() ? [{ shared: true, fileId: `shared:${NAME}`, name: "Left", title: "Left", at: 1 }] : [],
    setDocumentState: docState => { void send("set-document-state", docState); },
    async writeDraft(payload) {
      reached("draft-not-written");
      if (replace && currentDocument().docId === payload.docId) assert.equal(startNewScript(), true);
      await delay(draftDelay);
      const result = await send("draft-write", payload);
      if (result.ok) reached("draft-written");
      return result;
    },
    discardDraft: seq => send("draft-discard", { seq }),
    takeDraft: () => send("draft-take"),
    draftRestoreDone: outcome => { void send("draft-restore-done", { outcome }); }
  });
  Reflect.set(globalThis.window, "splitpageDesktop", backend);
}

async function storedCopy(name) {
  const opened = await createDesktopNativeLocalStore(async request => structuredClone(await replicas(sender, structuredClone(request))))
    .open(name, STORE_OPTIONS);
  assert.equal(opened.kind, "opened");
  try {
    if (!opened.restored) return null;
    return { words: JSON.stringify(opened.session.document()).includes(WORDS), role: (await opened.membership.record())?.role };
  } finally { opened.session.close(); await opened.closed; }
}

const notices = () => [...globalThis.document.querySelectorAll("#toast-host .toast")].map(toast => toast.textContent.trim());

async function failToJoin() {
  const source = seedSession({ A: WORDS }), state = source.encodeState();
  source.close();
  leaving = membershipRefused = true;
  return sharedHook().enterRetained({ ...JOINED, connect: () => () => {}, invitation: { state, token: crypto.randomBytes(32).toString("base64url") } });
}

async function join() {
  registry.tabs.set(TAB, tab);
  useDesktop({ type: "blank" });
  await bootApp(undefined, { onboarded: true });
  report({ joined: await failToJoin() });
  die();
}

async function leave() {
  registry.tabs.set(TAB, tab);
  const source = format === 4 ? seedSession({ A: WORDS }) : null;
  const copy = await createDesktopNativeLocalStore(invoke).open(NAME, STORE_OPTIONS);
  assert.equal(copy.seed(source ? source.encodeState() : olderState(format, structureScript({ A: WORDS }))), true);
  source?.close();
  await copy.membership.join({ role: "owner", token: crypto.randomBytes(32).toString("base64url") });
  copy.session.close();
  assert.equal((await copy.closed).kind, "stored");
  useDesktop({ type: "blank" });
  await bootApp(undefined, { onboarded: true });
  assert.deepEqual(await sharedHook().enterRetained({ ...IDENTITY, relayUrl: "ws://127.0.0.1:9/" }), { ok: true });
  assert.equal(tab.source.kind, "shared");
  reached("before-leave");
  const started = performance.now();
  let left = false;
  leaving = true;
  const leave = sharedHook().leave().finally(() => { left = true; });
  if (typing) {
    const id = currentDocument().rows[0].id;
    while (!left) { typeAt(splitCell(id), 0, "k"); await delay(20); }
  }
  const outcome = await leave, ms = Math.round(performance.now() - started);
  await delay(waitMs);
  report({ outcome, ms, shared: sharedSession(), notices: notices(), ...(thenJoin && { joined: await failToJoin() }) });
  die();
}

async function restart() {
  const { source, launchIntent } = launch();
  const copy = await storedCopy(NAME), joinedCopy = await storedCopy(sharedScriptKey(JOINED));
  const found = { launch: launchIntent.type, source: source.kind, listed: listed(), copy, ...(joinedCopy && { joinedCopy }) };
  if (launchIntent.type !== "open-shared") {
    useDesktop(launchIntent);
    await bootApp(undefined, { onboarded: true });
  }
  report({ ...found, onScreen: JSON.stringify(currentDocument()).includes(WORDS), shared: sharedSession() });
  die();
}

await { join, leave, restart }[phase]();
