import { before, after, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { bootApp, closeApp } from "../../src/test/_app-boot.mjs";
import { stopApp } from "../../src/bootstrap/app.ts";
import { documentOpenings, documentSources, documentTransitions, openDocument } from "../../src/bootstrap/wiring/transition-owners.ts";
import { documentEntry } from "../../src/bootstrap/wiring/ports/document-entry.ts";
import { openingStatus } from "../../src/bootstrap/wiring/ports/transitions.ts";
import { notices } from "../../src/bootstrap/wiring/ports/effects.ts";
import { closePrompter } from "../../src/features/prompter/prompter.ts";
import { openRecentInTab } from "../../src/features/common/recent-file.ts";
import { currentCapabilities, currentDocument, holdSessionCommands, liveSession,sharedRecoverySession, sharedSession } from "../../src/bootstrap/wiring/session-owner.ts";
import { openNativeEditor } from "../../src/bootstrap/wiring/native-shared-session.ts";
import { enterSharedSession, leaveRunningSharedSession } from "../../src/bootstrap/wiring/shared-session.ts";
import type { SharedSwitchPorts } from "../../src/bootstrap/wiring/shared-session.ts";
import { mountRowsRenderFeature, stopRowsRenderFeature } from "../../src/bootstrap/wiring/render.ts";
import { confirmSavedNow, unsavedChanges } from "../../src/bootstrap/wiring/save-owners.ts";
import { fileHome, currentHome, setHome } from "../../src/bootstrap/wiring/location-owner.ts";
import { localFileMenuControls, localFilesOwner } from "../../src/bootstrap/wiring/local-files.ts";
import { localFilesOwnerPorts } from "../../src/bootstrap/wiring/ports/local-files.ts";
import { createLocalFilesOwner } from "../../src/application/transitions/local-files.ts";
import { startNewScript, openLongDemo } from "../../src/bootstrap/wiring/file-menu-controls.ts";
import { applyTakenDraft } from "../../src/bootstrap/wiring/drafts.ts";
import { useDesktopForTest, restoreDesktop } from "../../src/adapters/desktop/desktop-port.ts";
import type { DesktopFileEntry } from "../../src/adapters/desktop/desktop-port.ts";
import { startDesktopView } from "../../src/features/desktop/desktop.ts";
import type { DesktopPorts } from "../../src/features/desktop/ports.ts";
import type { DesktopOpenedFile } from "../../src/application/desktop/shell.ts";
import { migrateRows } from "../../src/bootstrap/document-ports.ts";
import { fakeClock } from "../application/session-fakes.ts";

const SOURCE = { schema: 2, docId: "d" + "1".repeat(32), title: "Entry source", rev: 1, rows: [{ id: "R1", audioText: "abc" }] };
const TARGET = { schema: 2, docId: "d" + "2".repeat(32), title: "Opened target", rev: 1, rows: [{ id: "R2", audioText: "Target words" }] };
let serial = 10;
before(async () => { await bootApp(JSON.stringify(SOURCE)); await localFilesOwner().tryResumeLastProject(); });
after(() => { restoreDesktop(); stopApp(); closeApp(); });

function switcher() {
  const log: string[] = [], errors: unknown[] = [], standalone = currentCapabilities(); let held: string | null = null, unstored = false, failure: Error | null = null;
  const ports: SharedSwitchPorts = { opening: openingStatus, commandRefused: undefined, refusal: () => { log.push("refusal"); return null; },
    settle: () => { log.push("settle"); }, detach: () => { setHome("none"); },
    common: standalone, standalone, migrate: migrateRows, docId: () => { log.push("id"); return "d" + String(serial++).padStart(32, "0"); },
    editor: () => "Editor", report: error => { errors.push(error); }, timers: fakeClock(), now: () => 0 };
  const opened: { native?: ReturnType<typeof openNativeEditor>["native"] } = {};
  const enter = () => enterSharedSession(ports, (doc, failed) => {
    const { backend, native } = openNativeEditor(ports, doc, failed);
    opened.native = native;
    return { ...backend, bind: session => { log.push("enter"); backend.bind(session); },
      settle: () => { log.push("binding-settle"); if (failure) throw failure; return held ?? backend.settle(); },
      beforeDocumentSwitch: () => unstored ? "shared-copy-unsaved" : null,
      unbind: () => { log.push("leave"); backend.unbind(); } };
  });
  return { enter, opened, log, errors, hold: (reason: string | null) => { held = reason; }, storing: (pending: boolean) => { unstored = pending; },
    failing: (error: Error | null) => { failure = error; } };
}

function reset() {
  (document.activeElement as HTMLElement | null)?.blur();
  documentTransitions().open({ from: { raw: structuredClone(SOURCE) }, reason: "C8 fixture" });
  setHome("none"); confirmSavedNow(); assert.equal(documentOpenings.openingPending(), false);
}

async function share() {
  reset(); const s = switcher(); stopRowsRenderFeature();
  assert.deepEqual(await s.enter(), { ok: true });
  const native = s.opened.native, session = sharedRecoverySession();
  assert.ok(native);
  assert.ok(session);
  return { ...s, native, session };
}

function close() {
  if (sharedSession()) assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  mountRowsRenderFeature(); setHome("none");
}

async function refusedDuringOpening(s: ReturnType<typeof switcher>) {
  const doc = currentDocument(), epoch = liveSession().epoch(), generation = liveSession().generation();
  assert.equal(documentOpenings.openingPending(), true);
  assert.deepEqual(await s.enter(), { ok: false, reason: "opening-pending" });
  assert.equal(currentDocument() === doc, true);
  assert.deepEqual([liveSession().epoch(), liveSession().generation(), sharedSession(), sharedRecoverySession(), s.log, s.errors], [epoch, generation, false, null, [], []]);
}

async function enterAfterLanding(s: ReturnType<typeof switcher>, title: string) {
  assert.equal(documentOpenings.openingPending(), false); assert.equal(sharedSession(), false); assert.equal(currentDocument()?.title, title);
  (document.activeElement as HTMLElement | null)?.blur();
  stopRowsRenderFeature(); assert.deepEqual(await s.enter(), { ok: true }); assert.deepEqual(s.errors, []);
}

function heldFile(name: string) {
  const read = Promise.withResolvers<string>(), ready = Promise.withResolvers<undefined>();
  const file = Object.assign(new File([], name, { lastModified: 1 }), { text: () => { ready.resolve(undefined); return read.promise; } });
  return { file, read, ready };
}

function atRead(ready: Promise<void>, opening: Promise<unknown>): Promise<void> {
  let began = false;
  const started = ready.then(() => { began = true; });
  const ended = opening.then(() => { assert.equal(began, true, "opening finished without reaching its read"); },
    () => { assert.equal(began, true, "opening failed before reaching its read"); });
  return Promise.race([started, ended]);
}

for (const imported of [false, true]) test("C8 shared entry refuses during asynchronous " + (imported ? "import" : "file open") + " and succeeds after landing", async () => {
  reset(); const s = switcher(), input = heldFile(imported ? "Imported file.txt" : "Target.splitpage");
  const opening = openDocument({ kind: "file", file: input.file, handle: null });
  try {
    await atRead(input.ready.promise, opening); await refusedDuringOpening(s);
    input.read.resolve(imported ? "Imported words" : JSON.stringify(TARGET)); await opening;
    await enterAfterLanding(s, imported ? "Imported file" : "Opened target");
  } finally { input.read.resolve(imported ? "Imported words" : JSON.stringify(TARGET)); await opening.catch(() => {}); close(); }
});

for (const withHandle of [false, true]) test("a file of the shared script that is opened from it is not taken for the script on screen" + (withHandle ? ", with a handle" : ""), async () => {
  const page = await share(), docId = currentDocument()?.docId, input = heldFile("Local copy.splitpage");
  const handle = withHandle ? { name: "Local copy.splitpage", getFile: async () => input.file } : null;
  const text = JSON.stringify({ ...TARGET, docId });
  const opening = openDocument({ kind: "file", file: input.file, handle });
  try {
    await atRead(input.ready.promise, opening);
    assert.deepEqual([sharedSession(), page.native.ydoc.isDestroyed], [true, false]);
    const at = page.native.commands.anchorText({ beat: "R1", cell: "narration" }, 0);
    assert.ok(at.kind === "anchored");
    assert.equal(page.native.commands.typeText(at.range, "Changed meanwhile ", {}).kind, "written");
    input.read.resolve(text);
    assert.equal(await opening, true);
    assert.equal(currentDocument()?.title, "Opened target");
  } finally { input.read.resolve(text); await opening.catch(() => {}); close(); }
});

test("C8 a failed opening and a cancelled picker release their captured opening tokens", async () => {
  reset(); const before = currentDocument(), input = heldFile("Unreadable.splitpage");
  const opening = openDocument({ kind: "file", file: input.file, handle: null });
  await atRead(input.ready.promise, opening); assert.equal(documentOpenings.openingPending(), true);
  input.read.reject(new Error("read failed")); assert.equal(await opening, false);
  assert.equal(documentOpenings.openingPending(), false); assert.equal(currentDocument() === before, true);
  const picked = Promise.withResolvers<never>(), ready = Promise.withResolvers<undefined>(), owner = createLocalFilesOwner();
  const base = localFilesOwnerPorts(localFileMenuControls), stop = owner.startLocalFiles({ ...base,
    files: { ...base.files, openPicker: () => { ready.resolve(undefined); return picked.promise; } } });
  try {
    const choosing = owner.openLocalFile(); await atRead(ready.promise, choosing); assert.equal(documentOpenings.openingPending(), true);
    picked.reject(Object.assign(new Error("cancelled"), { name: "AbortError" })); await choosing;
    assert.equal(documentOpenings.openingPending(), false); assert.equal(currentDocument() === before, true);
  } finally { stop(); }
});

for (const lostEpoch of [false, true]) test("C8 a real asynchronous draft resume " + (lostEpoch ? "retires its lost epoch and keeps the replacement" : "blocks shared entry until its standalone landing"), async () => {
  reset(); const s = switcher();
  const read = Promise.withResolvers<DesktopFileEntry>(), ready = Promise.withResolvers<undefined>();
  useDesktopForTest({ readFile: () => { ready.resolve(undefined); return read.promise; }, setDocumentState: () => {} });
  const target = migrateRows(structuredClone(TARGET)), json = JSON.stringify(target), bytes = new TextEncoder().encode(json);
  const opening = applyTakenDraft({ header: { origin: { kind: "file" }, docIdWrittenOut: true }, file: { id: "draft-file", name: "Draft.splitpage" }, stateJson: json, baseJson: json });
  try {
    await atRead(ready.promise, opening); await refusedDuringOpening(s);
    if (lostEpoch) {
      documentTransitions().startNew({ from: { raw: { title: "Replacement", rows: [{ id: "N", audioText: "New words" }] } }, reason: "epoch replacement" });
      assert.equal(documentOpenings.openingPending(), false);
    }
    read.resolve({ id: "draft-file", name: "Draft.splitpage", lastModified: 1, size: bytes.length, bytes });
    assert.equal(await opening, lostEpoch ? "kept" : "nothing-unsaved");
    await enterAfterLanding(s, lostEpoch ? "Replacement" : "Opened target");
  } finally {
    read.resolve({ id: "draft-file", name: "Draft.splitpage", lastModified: 1, size: bytes.length, bytes });
    await opening.catch(() => {}); restoreDesktop(); close();
  }
});

test("C8 desktop open-with keeps entry pending from file read through standalone landing", async () => {
  reset(); const s = switcher(), read = Promise.withResolvers<File>(), ready = Promise.withResolvers<undefined>();
  let completion: Promise<unknown> | null = null, settled = 0;
  let incoming: ((entry: DesktopOpenedFile) => void) | null = null;
  const ports: DesktopPorts = { entry: documentEntry, opening: { chosen: documentOpenings.chosen, protect: documentOpenings.protect, track: work => {
    const result = documentOpenings.track(work); completion = Promise.resolve(result); return result;
  } }, running: () => true,
    shell: () => ({ onOpenFile: callback => { incoming = callback; }, onRestoreNotice: () => {}, onReassignDocId: () => {}, onMenuCommand: () => {},
      openPrompterInBrowser: async () => ({ ok: false, code: "OPEN_FAILED" }) }),
    canOpenPrompterInBrowser: () => false, sharedScript: () => false, makeHandle: () => ({ getFile: () => { ready.resolve(undefined); return read.promise; } }), wireBlobs: () => {},
    document: { current: currentDocument }, place: { fileHome: () => null }, notices: { show: () => { assert.fail("unexpected desktop notice"); } },
    documents: { open: openDocument }, saves: { unsaved: unsavedChanges, save: async () => {} }, startup: { ready: () => null },
    flushDraft: () => {}, reassignDocId: () => false, documentState: { notify: () => {}, settled: () => { settled++; }, awaitHanded: () => {} }, menuCommands: { run: () => false } };
  const desktop = startDesktopView(ports);
  try {
    desktop.initDesktop(); assert.ok(incoming);
    assert.doesNotThrow(() => { (incoming as (entry: DesktopOpenedFile) => void)({ id: "outside", name: "Outside.splitpage" }); });
    assert.ok(completion); await atRead(ready.promise, completion); await refusedDuringOpening(s);
    read.resolve(Object.assign(new File([], "Outside.splitpage"), { text: async () => JSON.stringify(TARGET) })); await completion;
    assert.equal(settled, 1);
    await enterAfterLanding(s, "Opened target");
  } finally {
    read.resolve(Object.assign(new File([], "Outside.splitpage"), { text: async () => JSON.stringify(TARGET) }));
    if (completion) await completion; desktop.dispose(); close();
  }
});

for (const [when, joining, starting, from] of [["while the tab joins a shared script", true, false, "solo"], ["before the tab has a document", false, true, "solo"],
  ["before the tab has a document, when no session is joined", false, true, "none"], ["while its own shared script is busy", true, false, "shared"]] as const) {
  const lands = from !== "solo";
  test("a file from outside announced " + when + (lands ? " still lands" : " does not end the session joined then"), async t => {
    if (from === "shared") await share(); else reset();
    const opened = Promise.withResolvers<unknown>(), ready = Promise.withResolvers<undefined>();
    let missing = starting, settled = 0, started: ((requestId: number) => void) | undefined, incoming: ((entry: DesktopOpenedFile, requestId?: number) => void) | undefined;
    const ports: DesktopPorts = { entry: documentEntry, opening: { chosen: documentOpenings.chosen, protect: documentOpenings.protect, track: work => {
      const result = documentOpenings.track(work); opened.resolve(result); return result;
    } }, running: () => true,
      shell: () => ({ onOpenFileStarted: callback => { started = callback; }, onOpenFile: callback => { incoming = callback; }, onRestoreNotice: () => {}, onReassignDocId: () => {}, onMenuCommand: () => {},
        openPrompterInBrowser: async () => ({ ok: false, code: "OPEN_FAILED" }) }),
      canOpenPrompterInBrowser: () => false, sharedScript: () => false, makeHandle: () => ({ getFile: async () => new File([SLOW], "Slow.splitpage") }), wireBlobs: () => {},
      document: { current: () => missing ? null : currentDocument() }, place: { fileHome: () => null }, notices: { show: () => { assert.fail("unexpected desktop notice"); } },
      documents: { open: openDocument }, saves: { unsaved: unsavedChanges, save: async () => {} }, startup: { ready: () => ready.promise },
      flushDraft: () => {}, reassignDocId: () => false, documentState: { notify: () => {}, settled: () => { settled++; }, awaitHanded: () => {} }, menuCommands: { run: () => false } };
    const desktop = startDesktopView(ports), release = joining ? holdSessionCommands("session-switching", "entries") : () => {};
    try {
      desktop.initDesktop(); assert.ok(started); assert.ok(incoming);
      started(1);
      release(); missing = false;
      const unchanged = lands ? null : await joinDuringOpening(t, "Entry source", "Slow.splitpage");
      incoming({ id: "slow", name: "Slow.splitpage" }, 1);
      assert.equal(await opened.promise, undefined);
      assert.equal(settled, 1);
      if (unchanged) unchanged(); else assert.deepEqual([currentDocument()?.title, sharedSession()], ["Slow", false]);
    } finally { release(); desktop.dispose(); close(); }
  });
}

for (const kind of ["direct open", "direct new", "New", "demo", "dropped file", "recent file", "preparsed inbound"] as const) test("C8 leaves before the next script lands for " + kind, async () => {
  const page = await share();
  const file = Object.assign(new File([], "Target.splitpage"), { text: async () => JSON.stringify(TARGET) });
  const handle = { getFile: async () => file, name: file.name };
  try {
    if (kind === "direct open") documentTransitions().open({ from: { raw: structuredClone(TARGET) }, reason: "direct open" });
    else if (kind === "direct new") documentTransitions().startNew({ from: { raw: structuredClone(TARGET) }, reason: "direct new" });
    else if (kind === "New") assert.equal(startNewScript(), true);
    else if (kind === "demo") assert.equal(openLongDemo(), true);
    else await openDocument({ kind: "file", file, handle: kind === "recent file" ? handle : null,
      ...(kind === "preparsed inbound" ? { parsed: { state: migrateRows(structuredClone(TARGET)), kind: "splitpage" }, options: { skipSnapshot: true, silent: true } } : {}) });
    assert.equal(sharedSession(), false);
    assert.equal(page.native.isClosingOrClosed(), true);
    await Promise.resolve();
    assert.equal(page.native.ydoc.isDestroyed, true);
    const asked = page.log.filter(item => item === "binding-settle" || item === "leave");
    assert.deepEqual(asked.slice(-2), ["binding-settle", "leave"]); assert.equal(asked.indexOf("leave"), asked.length - 1);
    if (["direct open", "direct new", "New", "demo"].includes(kind)) assert.equal(asked.length, 2);
    assert.deepEqual(page.errors, []);
    if (kind !== "New" && kind !== "demo") assert.equal(currentDocument()?.title, "Opened target");
    if (kind === "New") assert.equal(currentDocument()?.title, "Untitled Script");
    if (kind === "recent file") assert.equal(fileHome()?.handle, handle);
  } finally { close(); }
});

for (const resumed of [false, true]) test("C8 " + (resumed ? "manual resume" : "plain Open") + " stays shared through local access and leaves when the file lands", async () => {
  const page = await share(), input = heldFile("Chosen.splitpage"), ready = Promise.withResolvers<undefined>();
  let reads = 0;
  const handle = { getFile: async () => input.file, queryPermission: async () => "granted", requestPermission: async () => "granted" },
    owner = createLocalFilesOwner(), base = localFilesOwnerPorts(localFileMenuControls);
  const stop = owner.startLocalFiles({ ...base, files: { ...base.files,
    openPicker: async () => { assert.equal(sharedSession(), true); return [handle]; },
    read: async () => { assert.equal(sharedSession(), true); reads++; ready.resolve(undefined); return input.file; } } });
  const opening = resumed ? owner.resumeFromHandle(handle) : owner.openLocalFile();
  try {
    await atRead(ready.promise, opening); await atRead(input.ready.promise, opening);
    assert.equal(reads, 1); assert.equal(documentOpenings.openingPending(), true);
    assert.deepEqual([sharedRecoverySession() === page.session, page.native.ydoc.isDestroyed, page.log.includes("leave")], [true, false, false]);
    input.read.resolve(JSON.stringify(TARGET)); await opening;
    assert.equal(page.native.ydoc.isDestroyed, true);
    await enterAfterLanding(switcher(), "Opened target");
  } finally { input.read.resolve(JSON.stringify(TARGET)); await opening.catch(() => {}); stop(); close(); }
});

test("C8 external prompter opens stay shared through fetching the script and leave when it lands", async () => {
  const page = await share(), ready = Promise.withResolvers<undefined>(), response = Promise.withResolvers<Response>(), previous = globalThis.fetch;
  const hooks = window as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } };
  globalThis.fetch = async () => { assert.equal(sharedSession(), true); ready.resolve(undefined); return response.promise; };
  const opening = hooks.__prompterTest.launchFromScript("1".repeat(64));
  const reply = () => new Response(JSON.stringify({ name: "Reading.splitpage", text: JSON.stringify(TARGET) }), { status: 200 });
  try {
    await atRead(ready.promise, opening); assert.equal(documentOpenings.openingPending(), true);
    assert.deepEqual([sharedRecoverySession() === page.session, page.native.ydoc.isDestroyed, page.log.includes("leave")], [true, false, false]);
    response.resolve(reply()); assert.equal(await opening, true);
    assert.equal(page.native.ydoc.isDestroyed, true);
    await enterAfterLanding(switcher(), "Opened target");
  } finally { response.resolve(reply()); await opening.catch(() => {}); globalThis.fetch = previous; close(); }
});

for (const imported of [false, true]) test("a chosen " + (imported ? "document" : "script") + " waits outside while the last shared words are not stored on this device", async () => {
  const page = await share(), doc = currentDocument();
  const file = Object.assign(new File([], imported ? "Words.txt" : "Target.splitpage"), { text: async () => imported ? "Imported words" : JSON.stringify(TARGET) });
  try {
    page.storing(true);
    assert.equal(await openDocument({ kind: "file", file, handle: null }).catch(String), false);
    assert.equal(startNewScript(), false);
    assert.deepEqual([sharedRecoverySession() === page.session, currentDocument() === doc, page.log.includes("leave")], [true, true, false]);
    page.storing(false);
    assert.equal(await openDocument({ kind: "file", file, handle: null }), true);
    assert.deepEqual([sharedSession(), currentDocument()?.title], [false, imported ? "Words" : "Opened target"]);
  } finally { page.storing(false); close(); }
});

const SLOW = JSON.stringify({ ...TARGET, docId: "d" + "3".repeat(32), title: "Slow" });
const fast = () => openDocument({ kind: "file", file: new File([JSON.stringify(TARGET)], "Target.splitpage"), handle: null });

async function joinDuringOpening(t: TestContext, title: string, late: string) {
  const next = switcher(), told = t.mock.method(notices, "show", () => {});
  await enterAfterLanding(next, title);
  const native = next.opened.native, session = sharedRecoverySession(), row = currentDocument()?.rows[0]?.id;
  assert.ok(native); assert.ok(row);
  const at = native.commands.anchorText({ beat: row, cell: "narration" }, 0);
  assert.ok(at.kind === "anchored");
  assert.equal(native.commands.typeText(at.range, "Words of the second session ", {}).kind, "written");
  told.mock.resetCalls();
  return () => {
    assert.deepEqual([sharedSession(), sharedRecoverySession() === session, native.ydoc.isDestroyed, next.log.includes("leave"), currentDocument()?.title], [true, true, false, false, title]);
    assert.match(currentDocument()?.rows[0]?.audioText ?? "", /^Words of the second session /);
    assert.deepEqual(told.mock.calls.map(call => call.arguments), [[late + " was not opened.", "warn"]]);
  };
}

for (const route of ["a drop", "Open", "Open recent", "a desktop drop", "a document"]) for (const away of ["Leave", "New script"]) {
  test("a file chosen in one shared session through " + route + " does not end the next session after " + away, async t => {
    await share(); const name = route === "a document" ? "Slow.txt" : "Slow.splitpage", input = heldFile(name), words = route === "a document" ? "Slow words" : SLOW;
    const routed = Promise.withResolvers<{ where: "this-tab" }>(), ready = Promise.withResolvers<undefined>();
    const entry = { id: "slow", name }, handle = { name, getFile: async () => input.file, queryPermission: async () => "granted", requestPermission: async () => "granted" };
    const owner = createLocalFilesOwner(), base = localFilesOwnerPorts(localFileMenuControls);
    const stop = owner.startLocalFiles({ ...base, files: { ...base.files, openPicker: async () => [handle], read: async () => input.file, desktopHandle: () => handle },
      desktop: { ...base.desktop, running: () => route === "a desktop drop", openDroppedScript: async () => entry, routeOpen: () => { ready.resolve(undefined); return routed.promise; }, openFailed: () => {} } });
    const opening: Promise<unknown> = route === "Open" ? owner.openLocalFile() : route === "a desktop drop" ? owner.openDroppedFile(input.file)
      : route === "Open recent" ? documentOpenings.track(() => openRecentInTab({ notices, openingActivity: documentOpenings, opening: { open: openDocument }, recentHandle: () => handle,
        recents: { routeOpen: () => { ready.resolve(undefined); return routed.promise; }, read: async () => entry, openFailed: () => {} } } as unknown as Parameters<typeof openRecentInTab>[0], "slow", false, () => true))
      : openDocument({ kind: "file", file: input.file, handle: null });
    try {
      await atRead(route === "Open recent" || route === "a desktop drop" ? ready.promise : input.ready.promise, opening);
      if (away === "Leave") assert.deepEqual(leaveRunningSharedSession(), { ok: true });
      else assert.equal(startNewScript(), true);
      const unchanged = await joinDuringOpening(t, away === "Leave" ? "Entry source" : "Untitled Script", name);
      routed.resolve({ where: "this-tab" }); input.read.resolve(words); await opening;
      unchanged();
    } finally { routed.resolve({ where: "this-tab" }); input.read.resolve(words); await opening.catch(() => {}); stop(); close(); }
  });
}

for (const from of ["shared", "solo"]) for (const slow of ["script", "document", "script read from its handle"]) {
  const name = slow === "document" ? "Slow.txt" : "Slow.splitpage", words = slow === "document" ? "Slow words" : SLOW;
  const openSlow = (file: File) => openDocument(slow.endsWith("handle") ? { kind: "file", read: async () => { await file.text(); return file; }, handle: { name, getFile: async () => file } } : { kind: "file", file, handle: null });
  test("a slow " + slow + " chosen in a " + from + " script keeps nobody out once another file has landed, and does not end the session joined then", async t => {
    if (from === "shared") await share(); else reset();
    const input = heldFile(name), opening = openSlow(input.file);
    try {
      await atRead(input.ready.promise, opening);
      assert.equal(await fast(), true);
      const unchanged = await joinDuringOpening(t, "Opened target", name);
      input.read.resolve(words); assert.equal(await opening, false);
      unchanged();
    } finally { input.read.resolve(words); await opening.catch(() => {}); close(); }
  });

  test("a slow " + slow + " chosen in a " + from + " script still lands after another file when no session was joined, and sharing works", async () => {
    if (from === "shared") await share(); else reset();
    const input = heldFile(name), opening = openSlow(input.file);
    try {
      await atRead(input.ready.promise, opening);
      assert.equal(await fast(), true); assert.equal(currentDocument()?.title, "Opened target");
      input.read.resolve(words); assert.equal(await opening, true);
      await enterAfterLanding(switcher(), "Slow");
    } finally { input.read.resolve(words); await opening.catch(() => {}); close(); }
  });
}

test("a Resume whose read stalls keeps nobody out once a file chosen meanwhile has landed", async t => {
  await share(); const input = heldFile("Target.splitpage"), read = Promise.withResolvers<File>(), ready = Promise.withResolvers<undefined>(), permission = Promise.withResolvers<string>();
  localFileMenuControls().showResumeBanner({ name: "Resumed.splitpage", requestPermission: () => permission.promise, getFile: () => { ready.resolve(undefined); return read.promise; } } as unknown as Parameters<ReturnType<typeof localFileMenuControls>["showResumeBanner"]>[0]);
  (document.getElementById("resume-continue") as HTMLElement).click();
  const opening = openDocument({ kind: "file", file: input.file, handle: null });
  try {
    await atRead(input.ready.promise, opening);
    permission.resolve("granted"); await ready.promise;
    input.read.resolve(JSON.stringify(TARGET)); assert.equal(await opening, true);
    const unchanged = await joinDuringOpening(t, "Opened target", "Resumed.splitpage");
    read.resolve(new File([SLOW], "Resumed.splitpage")); await new Promise(resolve => { setTimeout(resolve, 0); });
    unchanged();
  } finally { permission.resolve("denied"); read.resolve(new File([SLOW], "Resumed.splitpage")); input.read.resolve(JSON.stringify(TARGET)); await opening.catch(() => {}); localFileMenuControls().hideResumeBanner(); close(); }
});

const presenting = () => (window as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } }).__prompterTest.launchFromScript("1".repeat(64));
const sent = (name: string) => new Response(JSON.stringify({ name, text: JSON.stringify(TARGET) }), { status: 200 });

test("a file whose read stalls keeps nobody out once a presenting link has opened its script", async t => {
  await share(); const input = heldFile("Slow.splitpage"), previous = globalThis.fetch, opening = openDocument({ kind: "file", file: input.file, handle: null });
  globalThis.fetch = async () => sent("Reading.splitpage");
  try {
    await atRead(input.ready.promise, opening);
    assert.equal(await presenting(), true);
    const unchanged = await joinDuringOpening(t, "Opened target", "Slow.splitpage");
    input.read.resolve(SLOW); assert.equal(await opening, false);
    unchanged();
  } finally { globalThis.fetch = previous; input.read.resolve(SLOW); await opening.catch(() => {}); closePrompter(); close(); }
});

test("a presenting link followed in one shared session does not end the next one, and Present stays closed", async t => {
  await share(); closePrompter();
  const response = Promise.withResolvers<Response>(), ready = Promise.withResolvers<undefined>(), previous = globalThis.fetch;
  globalThis.fetch = async () => { ready.resolve(undefined); return response.promise; };
  const opening = presenting();
  try {
    await atRead(ready.promise, opening);
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    const unchanged = await joinDuringOpening(t, "Entry source", "Reading.splitpage");
    response.resolve(sent("Reading.splitpage")); assert.equal(await opening, false);
    assert.equal((document.getElementById("prompter") as HTMLElement).hidden, true);
    unchanged();
  } finally { response.resolve(sent("Reading.splitpage")); await opening.catch(() => {}); globalThis.fetch = previous; close(); }
});

test("a file chosen earlier that lands first leaves the later choice to land after it", async () => {
  await share(); const early = heldFile("Early.splitpage"), late = heldFile("Target.splitpage");
  const first = openDocument({ kind: "file", file: early.file, handle: null }), second = openDocument({ kind: "file", file: late.file, handle: null });
  try {
    await atRead(early.ready.promise, first); await atRead(late.ready.promise, second);
    early.read.resolve(SLOW); assert.equal(await first, true);
    assert.deepEqual([currentDocument()?.title, sharedSession()], ["Slow", false]);
    late.read.resolve(JSON.stringify(TARGET)); assert.equal(await second, true);
    await enterAfterLanding(switcher(), "Opened target");
  } finally { early.read.resolve(SLOW); late.read.resolve(JSON.stringify(TARGET)); await Promise.allSettled([first, second]); close(); }
});

for (const away of ["Leave", "New script"]) test(away + " while a file is read ends the shared session, and the chosen file still lands", async () => {
  await share(); const input = heldFile("Target.splitpage"), opening = openDocument({ kind: "file", file: input.file, handle: null });
  try {
    await atRead(input.ready.promise, opening);
    if (away === "Leave") assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    else assert.equal(startNewScript(), true);
    assert.deepEqual([sharedSession(), documentOpenings.openingPending(), currentDocument()?.title], [false, false, away === "Leave" ? "Entry source" : "Untitled Script"]);
    input.read.resolve(JSON.stringify(TARGET)); assert.equal(await opening, true);
    await enterAfterLanding(switcher(), "Opened target");
  } finally { input.read.resolve(JSON.stringify(TARGET)); await opening.catch(() => {}); close(); }
});

const BUSY = " was not opened. The shared script is still busy. Try again in a moment.";
const SAVING = " was not opened. Your last words are still being saved on this device. Try again in a moment.";
for (const imported of [false, true]) for (const [why, message, block] of [
  ["its last words are not stored", SAVING, page => { page.storing(true); return () => { page.storing(false); }; }],
  ["a word is unfinished", BUSY, page => { page.hold("buffer-composition"); return () => { page.hold(null); }; }],
  ["Leave is in progress", BUSY, () => holdSessionCommands("session-switching", "entries")]
] as readonly (readonly [string, string, (page: Awaited<ReturnType<typeof share>>) => () => void])[]) {
  test("a " + (imported ? "document" : "script") + " that cannot take the shared script's place because " + why + " says that it was not opened", async t => {
    const page = await share(), told = t.mock.method(notices, "show", () => {}), name = imported ? "Words.txt" : "Target.splitpage"; let release = () => {};
    const file = Object.assign(new File([], name), { text: async () => { release = block(page); return imported ? "Imported words" : JSON.stringify(TARGET); } });
    try {
      assert.equal(await openDocument({ kind: "file", file, handle: null }).catch(String), false);
      assert.deepEqual(told.mock.calls.map(call => call.arguments), [[name + message, "warn"]]);
      assert.equal(sharedRecoverySession() === page.session, true);
    } finally { release(); close(); }
  });
}

test("a presenting link that cannot take the shared script's place leaves Present closed and gives only the refusal's message", async t => {
  const page = await share(), told = t.mock.method(notices, "show", () => {}), previous = globalThis.fetch;
  closePrompter();
  const hooks = window as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } };
  globalThis.fetch = async () => { page.storing(true); return new Response(JSON.stringify({ name: "Reading.splitpage", text: JSON.stringify(TARGET) }), { status: 200 }); };
  try {
    assert.equal(await hooks.__prompterTest.launchFromScript("1".repeat(64)), false);
    assert.equal((document.getElementById("prompter") as HTMLElement).hidden, true);
    assert.deepEqual(told.mock.calls.map(call => call.arguments), [["Reading.splitpage" + SAVING, "warn"]]);
    assert.equal(sharedRecoverySession() === page.session, true);
  } finally { globalThis.fetch = previous; page.storing(false); close(); }
});

test("an input that fails while it settles refuses the opening and keeps the shared script", async t => {
  const page = await share(), told = t.mock.method(notices, "show", () => {}), failure = new Error("settle failed");
  try {
    page.failing(failure);
    assert.deepEqual(documentEntry.before(), { refused: "leave-failed" });
    assert.deepEqual(documentEntry.replacing(), { refused: "leave-failed" });
    assert.deepEqual([page.errors, told.mock.callCount(), sharedRecoverySession() === page.session], [[failure, failure], 2, true]);
  } finally { page.failing(null); close(); }
});

test("C8 a held binding refuses all entry boundaries before source access or New side effects", async () => {
  const page = await share(); page.hold("buffer-composition");
  const bytes = page.native.encodeState(), doc = currentDocument(); let reads = 0;
  const file = Object.assign(new File([], "Held.splitpage"), { text: async () => { reads++; return JSON.stringify(TARGET); } });
  const owner = createLocalFilesOwner(), base = localFilesOwnerPorts(localFileMenuControls);
  const stop = owner.startLocalFiles({ ...base, files: { ...base.files, openPicker: async () => { reads++; return []; }, read: async () => { reads++; return file; } } });
  const previous = globalThis.fetch;
  globalThis.fetch = async () => { reads++; throw new Error("unexpected fetch"); };
  const unregister = documentSources().register({ id: "C8 custom entry", takes: opening => opening.kind === "custom-entry",
    open: () => { reads++; return true; } });
  try {
    assert.throws(() => documentTransitions().open({ from: { raw: TARGET }, reason: "refused" }), /buffer-composition/);
    assert.throws(() => documentTransitions().startNew({ from: { raw: TARGET }, reason: "refused" }), /buffer-composition/);
    assert.equal(await openDocument({ kind: "file", file }), false);
    assert.equal(await openDocument({ kind: "custom-entry" }), false);
    assert.equal(startNewScript(), false); assert.equal(openLongDemo(), false);
    await owner.openLocalFile();
    const resuming = owner.resumeFromHandle(null);
    assert.equal(documentOpenings.openingPending(), false, "a refused resume never starts an opening");
    await resuming;
    const hooks = window as unknown as { __prompterTest: { launchFromScript: (token: string) => Promise<boolean> } };
    assert.equal(await hooks.__prompterTest.launchFromScript("1".repeat(64)), false);
    assert.equal(reads, 0); assert.equal(currentDocument() === doc, true);
    assert.deepEqual(page.native.encodeState(), bytes);
    assert.equal(page.native.commands.undo().kind, "unchanged");
    assert.equal(page.native.commands.redo().kind, "unchanged");
    assert.equal(sharedRecoverySession(), page.session); assert.equal(documentOpenings.openingPending(), false);
  } finally { unregister(); globalThis.fetch = previous; stop(); page.hold(null); close(); }
});

test("C8 shared reload reads no local file, and a shared edit asks no close question", async () => {
  const page = await share(); let reads = 0;
  const handle = { getFile: async () => { reads++; throw new Error("unexpected local read"); } };
  try {
    for (const kind of ["file", "import"] as const) {
      setHome(kind, { name: "Local.splitpage", handle, format: "splitpage" });
      const bytes = page.native.encodeState();
      if (kind === "file") await localFilesOwner().reloadProjectFromDisk(); else await localFilesOwner().reloadFileFromDisk();
      assert.equal(reads, 0); assert.deepEqual(page.native.encodeState(), bytes); assert.equal(sharedSession(), true);
    }
    setHome("none");
    const at = page.native.commands.anchorText({ beat: "R1", cell: "narration" }, 1);
    assert.ok(at.kind === "anchored");
    assert.equal(page.native.commands.typeText(at.range, "X", {}).kind, "written");
    await Promise.resolve();
    assert.equal(currentDocument()?.rows[0]?.audioText, "aXbc"); assert.equal(unsavedChanges(), false);
    const bytes = page.native.encodeState();
    const event = new window.Event("beforeunload", { cancelable: true }); window.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false); assert.deepEqual(page.native.encodeState(), bytes);
    assert.equal(currentHome().kind, "none");
    assert.equal(page.native.commands.undo().kind, "written");
    assert.equal(page.native.narrationHtml("R1"), "abc");
    assert.equal(page.native.commands.undo().kind, "unchanged");
    assert.equal(page.native.commands.redo().kind, "written");
    assert.equal(page.native.narrationHtml("R1"), "aXbc");
    assert.equal(page.native.commands.redo().kind, "unchanged");
  } finally { close(); }
});
