import "./_legacy-solo.mjs";
import { bootApp, clearTimers, closeApp, rewireRunningApp } from "./_app-boot.mjs";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mockClock } from "./_m4-matrix.mjs";

const live = [];
const observers = new Set();
const subscribers = [];

const proto = window.EventTarget.prototype;
const realAdd = proto.addEventListener;
const realRemove = proto.removeEventListener;
proto.addEventListener = function (type, listener, options) {
  if (listener) live.push({ target: this, type: type, listener: listener, capture: options === true || !!(options && options.capture) });
  return realAdd.call(this, type, listener, options);
};
proto.removeEventListener = function (type, listener, options) {
  const capture = options === true || !!(options && options.capture);
  const at = live.findIndex((e) => e.target === this && e.type === type && e.listener === listener && e.capture === capture);
  if (at !== -1) live.splice(at, 1);
  return realRemove.call(this, type, listener, options);
};

for (const name of ["MutationObserver", "ResizeObserver"]) {
  const Real = window[name];
  if (typeof Real !== "function") continue;
  const Tracked = class extends Real {
    constructor(...args) {
      super(...args);
      observers.add({ kind: name, observer: this, target: null });
    }
    observe(target, ...rest) {
      for (const entry of observers) if (entry.observer === this) entry.target = target;
      return super.observe(target, ...rest);
    }
    disconnect() {
      for (const entry of observers) if (entry.observer === this) observers.delete(entry);
      return super.disconnect();
    }
  };
  window[name] = Tracked;
  globalThis[name] = Tracked;
}

const { currentDocument, liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const session = liveSession();
const realSubscribe = session.subscribe;
session.subscribe = function (listener) {
  subscribers.push(/\/src\/([\w./-]+\.(?:js|ts)):\d+:\d+/.exec(new Error().stack.split("\n").slice(2).join("\n"))?.[1] ?? "(unknown)");
  return realSubscribe.call(session, listener);
};

await bootApp();

after(closeApp);

const { runIdleRefresh } = await import("../features/tags/production-tags.ts");
const refreshed = { into: null };
await rewireRunningApp({ refresh: (due) => (refreshed.into ? refreshed.into.push(...due) : runIdleRefresh(due)) });

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { noteSessionEdit } = await import("../bootstrap/wiring/session-owner.ts");
const { confirmSavedNow } = await import("../bootstrap/wiring/save-owners.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const flushEdits = () => undoOwner().flush();
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { startNewScript } = await import("../bootstrap/wiring/file-menu-controls.ts");
const { videoFiles } = await import("../bootstrap/wiring/video-files.ts");
const { grant: grantVideoFile, has: hasSessionVideo, url: sessionVideoUrl } = videoFiles;
const { normalizeVideoLink } = await import("../core/document/gallery.ts");
const { requestRefresh } = await import("../bootstrap/wiring/session-owner.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");

function script(title) {
  return migrateRows({
    schema: 5, title: title, docId: "d" + "7".repeat(32),
    rows: [
      { id: "r1", visualText: "Wide", audioText: "One.", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }
    ]
  });
}

function useDocument(doc) {
  loadTestDocument(doc);
  flushEdits();
  confirmSavedNow();
  return doc;
}

async function settle(clock) {
  clock.tick(40000);
  for (let turn = 0; turn < 40; turn++) await new Promise((resolve) => setImmediate(resolve));
  const host = document.getElementById("toast-host");
  for (let turn = 0; host.children.length && turn < 100; turn++) await new Promise((resolve) => window.setTimeout(resolve, 50));
  assert.equal(host.children.length, 0, "transient notices expire before the lifetime ledger");
}

async function discardKeptText(name) {
  const discards = () => [...document.querySelectorAll("#toast-host button")].filter((button) => button.textContent === "Discard");
  for (let turn = 0; !discards().length && turn < 100; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(discards().length, 1, "one sticky offer stays: the never-saved text two replacements back");
  assert.ok(discards()[0].closest(".toast").textContent.includes("“" + name + "” was never saved to a file."));
  discards()[0].click();
}

async function finish(clock) {
  clock.reset();
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
  clearTimers();
}

function targetName(target) {
  if (target === window) return "window";
  if (target === document) return "document";
  if (target === document.body) return "body";
  if (target && target.nodeType === 1) return "element#" + (target.id || target.tagName.toLowerCase());
  return "other";
}

function connected(target) {
  return target === window || target === document || (target && target.nodeType === 1 && target.isConnected);
}

function ledger() {
  const listeners = {};
  for (const e of live) {
    if (!connected(e.target)) continue;
    const key = targetName(e.target) + ":" + e.type;
    listeners[key] = (listeners[key] || 0) + 1;
  }
  const watching = {};
  for (const e of observers) {
    if (e.target && !connected(e.target)) continue;
    const key = e.kind + ":" + (e.target ? targetName(e.target) : "unbound");
    watching[key] = (watching[key] || 0) + 1;
  }
  return { listeners: listeners, observers: watching };
}

const APP_LIFETIME_SUBSCRIPTIONS_TO_THE_SESSION = [];
const APP_LIFETIME_LISTENERS = [
  "document:beforecopy",
  "document:beforecut",
  "document:beforeinput",
  "document:click",
  "document:compositionend",
  "document:compositionstart",
  "document:contextmenu",
  "document:copy",
  "document:cut",
  "document:dragend",
  "document:dragover",
  "document:dragstart",
  "document:drop",
  "document:focusin",
  "document:focusout",
  "document:input",
  "document:keydown",
  "document:mousedown",
  "document:mousemove",
  "document:mouseup",
  "document:paste",
  "document:pointercancel",
  "document:pointerdown",
  "document:scroll",
  "document:securitypolicyviolation",
  "document:selectionchange",
  "document:splitpage:pref",
  "document:toggle",
  "document:touchend",
  "document:undo-owner-cleared",
  "document:visibilitychange",
  "window:beforeinput",
  "window:beforeunload",
  "window:blur",
  "window:click",
  "window:compositionend",
  "window:compositionstart",
  "window:cut",
  "window:dragover",
  "window:dragstart",
  "window:drop",
  "window:focusout",
  "window:input",
  "window:keydown",
  "window:mousedown",
  "window:pagehide",
  "window:paste",
  "window:pointercancel",
  "window:pointerdown",
  "window:pointermove",
  "window:pointerup",
  "window:resize",
  "window:scroll",
  "window:storage",
  "window:submit",
  "window:touchmove",
  "window:wheel"
];
const APP_LIFETIME_UNNAMED_ELEMENT_LISTENERS = [
  "element#a:click",
  "element#button:click",
  "element#div:click",
  "element#div:keydown",
  "element#div:mousedown",
  "element#div:pointerdown",
  "element#div:pointerleave",
  "element#div:pointermove",
  "element#input:change",
  "element#input:input"
];
const APP_LIFETIME_OBSERVERS = ["MutationObserver:element#comments-badge", "MutationObserver:element#comments-panel",
  "MutationObserver:element#file-conflict-modal", "MutationObserver:element#html", "MutationObserver:element#rows"];

test("E9: no app module subscribes to the document session, so none outlives a replacement", () => {
  assert.deepEqual(subscribers, APP_LIFETIME_SUBSCRIPTIONS_TO_THE_SESSION, "the sites that subscribed to the live session during boot");
});

test("E9: a replaced document leaves no listener, observer, timer, refresh or object URL of its own behind", async (t) => {
  const clock = mockClock(t);
  const created = [];
  const revoked = [];
  const make = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { const url = "blob:m4-lifecycle/" + created.length; created.push(url); return url; };
  URL.revokeObjectURL = (url) => { revoked.push(url); };
  t.after(() => { URL.createObjectURL = make; URL.revokeObjectURL = revoke; });

  useDocument(script("First"));
  await settle(clock);
  const before = ledger();
  assert.ok(Object.keys(before.listeners).length > 0, "setup: the app registered its listeners at boot");

  const jobs = [];
  refreshed.into = jobs;
  t.after(() => { refreshed.into = null; });
  const link = normalizeVideoLink({ name: "clip.mp4", size: 5 });

  for (let round = 0; round < 3; round++) {
    useDocument(script("Round " + round));
    grantVideoFile(new File(["12345"], "clip.mp4"), link);
    assert.ok(sessionVideoUrl(link), "the session video has an object URL while its document is open");
    requestRefresh("m4-lifecycle-" + round);
    currentDocument().rows[0].audioText = "Typed in round " + round + ".";
    noteSessionEdit();
    startNewScript();
    assert.equal(currentDocument().title, "Untitled Script", "the replacement happened");
    assert.ok(hasSessionVideo(link), "the file grant survives the replacement");
  }
  jobs.length = 0;
  await openDocument({ kind: "file", file: new File([buildSplitpageFile(exportDocumentOf(script("Opened")))], "a.splitpage", { lastModified: 1 }), handle: null, options: { skipSnapshot: true, silent: true } });
  await openDocument({ kind: "file", file: new File([buildSplitpageFile(exportDocumentOf(script("Opened again")))], "b.splitpage", { lastModified: 1 }), handle: null, options: { skipSnapshot: true, silent: true } });
  clock.tick(60 * 60 * 1000);
  await discardKeptText("Round 2");
  await settle(clock);

  assert.deepEqual(jobs.filter((job) => job.startsWith("m4-lifecycle")), [], "no refresh an old document asked for ran after the replacements");
  assert.deepEqual(created.filter((url) => !revoked.includes(url)), [], "every object URL made for a replaced document is revoked");
  assert.deepEqual(ledger(), before, "the listeners and observers after five replacements are exactly those after boot");
  await finish(clock);
});

test("E9: the listeners and observers that live as long as the app are these", () => {
  const { listeners, observers: watching } = ledger();
  const global = Object.keys(listeners).filter((key) => /^(window|document|body):/.test(key)).sort();
  assert.deepEqual(global, APP_LIFETIME_LISTENERS, "the listeners on the window, the document and the body, by event");
  const unnamedElements = Object.keys(listeners).filter((key) => /^element#(a|button|div|input):/.test(key)).sort();
  assert.deepEqual(unnamedElements, APP_LIFETIME_UNNAMED_ELEMENT_LISTENERS, "the listeners on page elements that have no id");
  assert.deepEqual(Object.keys(watching).sort(), APP_LIFETIME_OBSERVERS, "the observers, by kind and target");
});

test("E9: the session's own dispose stops its timers and drops its listeners", async (t) => {
  const clock = mockClock(t);
  useDocument(script("Disposed"));
  const heard = [];
  const jobs = [];
  refreshed.into = jobs;
  t.after(() => { refreshed.into = null; });
  session.subscribe((change) => heard.push(change.kind));
  currentDocument().rows[0].audioText = "Before dispose.";
  noteSessionEdit();
  assert.deepEqual(heard, ["edit"], "setup: the subscription hears an edit");
  requestRefresh("m4-lifecycle-disposed");
  const doc = currentDocument();
  session.dispose();
  assert.equal(currentDocument(), null, "a disposed session holds no document");
  doc.rows[0].audioText = "After dispose.";
  noteSessionEdit();
  clock.tick(60 * 60 * 1000);
  await settle(clock);
  assert.deepEqual(heard, ["edit"], "nothing is heard after dispose");
  assert.deepEqual(jobs, [], "no refresh runs after dispose");
  await finish(clock);
});
