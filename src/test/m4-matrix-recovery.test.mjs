import "./_dom.mjs";
import { bothEditors, renameScript, replaceNarration as typeInto } from "./_m4-solo.mjs";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { splitCell, typeAt } from "./_solo-format4.mjs";
import { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptReplacement, currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import {
  createGates,
  createHeldDesktop,
  createHeldFetch,
  mockClock
} from "./_m4-matrix.mjs";
import { cloneState } from "../core/document/clone.ts";
import { autoSavePolicy, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";

await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { restoreSnapshotFromCard } = await import("../bootstrap/wiring/history-panel.ts");
const { noteSessionEdit } = await import("../bootstrap/wiring/session-owner.ts");
const { confirmSavedNow, setAutoSaveEnabled } = await import("../bootstrap/wiring/save-owners.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const flushEdits = () => undoOwner().flush();
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { startNewScript } = await import("../bootstrap/wiring/file-menu-controls.ts");
const { applyTakenDraft, draftTaker } = await import("../bootstrap/wiring/drafts.ts");
const { takeDesktopDraft } = await import("../bootstrap/startup/desktop-draft.ts");
const { requestSave } = await import("../bootstrap/wiring/save-owners.ts");
const { draftResume, flushDraftNow } = await import("../bootstrap/wiring/recovery-owners.ts");
const { bytesForSync, createMemoryBackend, ensureBytes, has, internDataUrl, isDurableSync, persist, setBackend: setBlobBackend } = await import("../adapters/storage/02c-blobs.ts");
const { addGalleryPicture } = await import("../core/document/gallery.ts");
const homeModule = await import("../bootstrap/wiring/location-owner.ts");
const { documentOpenings, openDocument, keepSnapshot } = await import("../bootstrap/wiring/transition-owners.ts");
const { historyOwner } = await import("../bootstrap/wiring/history.ts");

const require = createRequire(import.meta.url);
const { createDraftStore } = require("../../desktop/drafts.ts");
const { createDocumentIpc } = require("../../desktop/ipc-document.ts");

after(closeApp);

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const idOf = (letter) => "d" + letter.repeat(32);
const drafts = () => window.__desktopTest.drafts;
const pause = () => new Promise((resolve) => setImmediate(resolve));

async function settleIo(turns = 80) {
  for (let turn = 0; turn < turns; turn++) await pause();
}

function script(title, extra) {
  return migrateRows(Object.assign({
    schema: 5, title: title, docId: idOf("4"),
    rows: [
      { id: "r1", visualText: "Wide", audioText: "One.", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }
    ]
  }, extra || {}));
}

function splitpageFile(doc, name) {
  return new File([buildSplitpageFile(exportDocumentOf(doc))], name || "m4.splitpage", { lastModified: 1 });
}

function useDocument(doc) {
  adoptReplacement(doc);
  assert.equal(projectedSession(), soloFormat4Enabled());
  flushEdits();
  confirmSavedNow();
  return doc;
}

function addPicture(rec, name) {
  const row = currentDocument().rows[0];
  if (!soloFormat4Enabled()) {
    addGalleryPicture(row, rec, name);
    return;
  }
  assert.equal(nativeEditorRecords().gallery(row.id, "", target => {
    addGalleryPicture(target, rec, name);
    return true;
  }).changed, true);
}

async function endCase() {
  confirmSavedNow();
  await flushDraftNow();
  useDocument(script("After the case", { docId: idOf("0") }));
  setAutoSaveEnabled(true);
}

async function cleanly(run) {
  try {
    await run();
    assert.equal(projectedSession(), soloFormat4Enabled());
  } finally {
    await endCase();
  }
}

function toasts() {
  return Array.from(document.querySelectorAll("#toast-host .toast:not(.is-leaving)")).map((el) => (el.classList.contains("has-action") ? el.firstChild.nodeValue : el.textContent));
}

async function advance(clock, ms) {
  clock.tick(ms);
  await settleIo();
}

bothEditors("B8", "restoring a draft of an unsaved script writes nothing anywhere", (t) => cleanly(async () => {
  const clock = mockClock(t);
  setAutoSaveEnabled(true);
  const base = script("Restored", { docId: idOf("3") });
  const mine = cloneState(base);
  mine.rows[0].audioText = "Unsaved in the browser.";
  const sent = createHeldFetch({ connection: () => "tab" });
  const uninstall = sent.install();
  try {
    useDocument(script("Before the untitled draft"));
    const outcome = await applyTakenDraft({ header: { origin: { kind: "untitled" }, docIdWrittenOut: false }, stateJson: JSON.stringify(mine) });
    assert.equal(outcome, "applied");
    assert.equal(currentDocument().rows[0].audioText, "Unsaved in the browser.", "the recovered work is on screen");
    assert.equal(unsavedChanges(), true, "and unsaved");
    await advance(clock, 40000);
    assert.deepEqual(sent.requests, [], "nothing was sent anywhere");
    assert.equal(homeModule.currentHome().kind, "none", "no file destination was set");
    assert.equal(autoSavePolicy().pending(), false, "no autosave is armed");
  } finally {
    uninstall();
  }
}));

function withDraftWrites() {
  const written = [];
  const fake = window.__desktopTest.makeFakeBackend();
  fake.writeDraft = (p) => { written.push(p); return Promise.resolve({ ok: true }); };
  window.__desktopTest.setBackend(fake);
  return { last: () => written[written.length - 1], restore: () => window.__desktopTest.restoreBackend() };
}

bothEditors("B10", "a draft whose pictures could not be persisted carries them inline and restores with them", async () => {
  const failing = createMemoryBackend();
  failing.put = () => Promise.reject(new Error("blob store full"));
  setBlobBackend(failing);
  const consoles = [...new Set([window.console, globalThis.console])];
  const warns = consoles.map((c) => c.warn);
  consoles.forEach((c) => { c.warn = () => {}; });
  const desk = withDraftWrites();
  try {
    useDocument(script("Pictures", { docId: idOf("7") }));
    const rec = internDataUrl(PNG);
    addPicture(rec, "p.png");
    typeInto("With a picture.");
    assert.equal((await flushDraftNow()).ok, true);
    const stored = desk.last();
    assert.notEqual(stored, undefined, "the draft was written all the same");
    assert.match(stored.stateJson, /data:image\/png;base64,/, "the picture's bytes travel inside the draft");
    const restored = migrateRows(JSON.parse(stored.stateJson));
    const slot = restored.rows[0].imageRef;
    assert.equal(slot && slot.sha256, rec.sha256, "restoring gives the same picture back");
  } finally {
    desk.restore();
    consoles.forEach((c, i) => { c.warn = warns[i]; });
    setBlobBackend(null);
    await endCase();
  }
});

bothEditors("B10b", "a draft whose pictures are stored locally carries only their refs, and after a restart they come back from the store", async () => {
  const disk = Object.assign(createMemoryBackend(), { name: "disk", persistent: true });
  setBlobBackend(disk);
  const desk = withDraftWrites();
  try {
    useDocument(script("Stored pictures", { docId: idOf("8") }));
    const rec = internDataUrl(PNG);
    assert.deepEqual(await persist([rec.sha256]), [], "setup: the picture is stored");
    assert.equal(isDurableSync(rec.sha256), true);
    addPicture(rec, "q.png");
    typeInto("With a stored picture.");
    assert.equal((await flushDraftNow()).ok, true);
    const stored = desk.last();
    assert.notEqual(stored, undefined, "the draft was written");
    assert.doesNotMatch(stored.stateJson, /data:image\//, "the draft carries no picture bytes");
    assert.match(stored.stateJson, new RegExp(rec.sha256), "the draft names the picture by its hash");

    window.__blobsTest.forgetMemory();
    assert.equal(has(rec.sha256), false, "setup: after the restart the picture is not in memory");
    const restored = migrateRows(JSON.parse(stored.stateJson));
    const slot = restored.rows[0].imageRef;
    assert.equal(slot && slot.sha256, rec.sha256, "restoring gives the same picture back");
    assert.deepEqual(await ensureBytes([rec.sha256]), [], "its bytes come back from the store");
    const bytes = bytesForSync(rec.sha256);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    assert.equal(Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(""), rec.sha256, "and they are the picture's own bytes");
  } finally {
    desk.restore();
    setBlobBackend(null);
    await endCase();
  }
});

bothEditors("B11", "after a restart, the unsaved work left by the closed session comes back as unsaved work and writes nothing", async (t) => {
  mockClock(t);
  const sent = createHeldFetch({ connection: () => "tab" });
  const uninstall = sent.install();
  try {
    useDocument(script("The fresh start"));
    const left = script("Left behind", { docId: idOf("8") });
    left.rows[0].audioText = "Typed before the crash.";
    const outcome = await applyTakenDraft({ header: { origin: { kind: "untitled" }, docIdWrittenOut: false, writtenAt: Date.now() - 60000 }, stateJson: JSON.stringify(left), ageMs: 60000 });
    assert.equal(outcome, "applied");
    assert.equal(currentDocument().title, "Left behind");
    assert.equal(currentDocument().rows[0].audioText, "Typed before the crash.");
    assert.equal(unsavedChanges(), true, "it is marked unsaved");
    assert.ok(toasts().some((x) => /Restored your unsaved script/.test(x) && /save it somewhere/.test(x)), "the user is told it was never saved");
    const gone = await applyTakenDraft({ header: { origin: { kind: "file", fileName: "gone.splitpage" }, docIdWrittenOut: true }, stateJson: JSON.stringify(left) });
    assert.equal(gone, "untitled-copy", "a draft of a file that is no longer there opens as an unsaved copy");
    assert.equal(homeModule.currentHome().kind, "none");
    assert.equal(unsavedChanges(), true);
    assert.deepEqual(sent.requests, [], "nothing was sent anywhere");
  } finally {
    uninstall();
    await endCase();
  }
});

function withHeldDesktop() {
  const fake = window.__desktopTest.makeFakeBackend();
  const held = createHeldDesktop(fake);
  window.__desktopTest.setBackend(held.desktop);
  return { fake: fake, held: held, restore: () => window.__desktopTest.restoreBackend() };
}

bothEditors("K1", "a desktop file-draft restore whose document is replaced across its awaits does not overwrite the replacement", async () => {
  useDocument(script("Before the restore"));
  const original = script("On disk", { docId: idOf("9") });
  const mine = cloneState(original);
  mine.rows[0].audioText = "Unsaved here.";
  const { fake, held, restore } = withHeldDesktop();
  try {
    const picked = await fake.saveFileDialog({ suggestedName: "disk.splitpage" });
    await fake.writeFile(picked.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(original))));
    held.holdOp("readFile");
    const restoring = applyTakenDraft({
      header: { origin: { kind: "file", fileName: picked.name }, docIdWrittenOut: true },
      file: { id: picked.id, name: picked.name },
      stateJson: JSON.stringify(mine),
      baseJson: JSON.stringify(original)
    });
    await held.arrivedAt("readFile");
    startNewScript();
    assert.equal(currentDocument().title, "Untitled Script", "setup: the user replaced the document meanwhile");
    held.releaseOp("readFile");
    const outcome = await restoring;
    assert.ok(!["unreadable", "untitled-copy"].includes(outcome), "setup: the restore read the file");
    assert.equal(outcome, "kept", "the restore tells the desktop app the draft is kept, so it opens nothing over the replacement");
    assert.equal(currentDocument().title, "Untitled Script", "the replacement document is still the open document");
    assert.equal(currentDocument().rows.some((r) => r.audioText === "Unsaved here."), false, "the late restore put none of its text into the replacement");
  } finally {
    held.gates.releaseAll("desktop.readFile");
    restore();
    homeModule.setHome("none");
  }
});

bothEditors("K1b", "a desktop file-draft merge whose document is replaced while its backup is stored does not overwrite the replacement", async () => {
  useDocument(script("Before the restore"));
  const original = script("On disk", { docId: idOf("9") });
  const disk = cloneState(original);
  disk.rows[1].audioText = "Changed on disk.";
  const mine = cloneState(original);
  mine.rows[0].audioText = "Unsaved here.";
  const { fake, held, restore } = withHeldDesktop();
  try {
    const picked = await fake.saveFileDialog({ suggestedName: "disk.splitpage" });
    await fake.writeFile(picked.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(disk))));
    window.__historyTest.injectFault("delay-put");
    const restoring = applyTakenDraft({
      header: { origin: { kind: "file", fileName: picked.name }, docIdWrittenOut: true },
      file: { id: picked.id, name: picked.name },
      stateJson: JSON.stringify(mine),
      baseJson: JSON.stringify(original)
    });
    let finished = false;
    restoring.then(() => { finished = true; }, () => { finished = true; });
    await settleIo(20);
    assert.ok(held.calls.some((c) => c.op === "readFile") && !finished, "setup: the merge is waiting for its backup");
    startNewScript();
    assert.equal(currentDocument().title, "Untitled Script", "setup: the user replaced the document meanwhile");
    window.__historyTest.releaseDelayedPut();
    const outcome = await restoring;
    assert.equal(outcome, "kept", "the restore keeps the draft for the next launch");
    assert.equal(currentDocument().title, "Untitled Script", "the replacement document is still the open document");
    assert.equal(currentDocument().rows.some((r) => r.audioText === "Unsaved here." || r.audioText === "Changed on disk."), false,
      "the late merge put none of its text into the replacement");
    assert.equal(homeModule.currentHome().kind, "none", "and the replacement keeps its own destination");
  } finally {
    window.__historyTest.injectFault(null);
    restore();
    homeModule.setHome("none");
  }
});

function changedFileDraft(rows) {
  const original = script("On disk", { docId: idOf("9"), rows: rows || [
    { id: "r1", visualText: "Wide", audioText: "One.", status: "todo" },
    { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" },
    { id: "r3", visualText: "Far", audioText: "Three.", status: "todo" }
  ] });
  const disk = cloneState(original);
  disk.rows[1].audioText = "Changed on disk.";
  const mine = cloneState(original);
  mine.rows[0].audioText = "Unsaved here.";
  return { original, disk, mine };
}

async function takenFileDraft(fake, { original, disk, mine }) {
  const picked = await fake.saveFileDialog({ suggestedName: "disk.splitpage" });
  await fake.writeFile(picked.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(disk))));
  return {
    header: { origin: { kind: "file", fileName: picked.name }, docIdWrittenOut: true },
    file: { id: picked.id, name: picked.name },
    stateJson: JSON.stringify(mine),
    baseJson: JSON.stringify(original)
  };
}

const DRAFT_TAB = "0123456789abcdef0123456789abcdef";

function storeHeader(p) {
  return {
    title: p.title, docId: p.docId, docIdWrittenOut: p.docIdWrittenOut, schema: p.schema, editSeq: p.editSeq,
    origin: { kind: p.originKind, filePath: null, fileName: null, fileKind: null, importName: null, baseLastModified: null, baseSize: null, server: null },
    placement: null
  };
}

function openDraftStore(dir) {
  return createDraftStore({ dir: dir, fs: require("node:fs"), fsp: require("node:fs/promises"), path: require("node:path"), crypto: require("node:crypto"), appVersion: "test" });
}

async function withHeldDraftStore({ original, mine, originKind = "file" }) {
  const dir = mkdtempSync(join(tmpdir(), "m4-k1-"));
  const store = openDraftStore(dir);
  const header = storeHeader({ title: mine.title, docId: mine.docId, docIdWrittenOut: originKind === "file", schema: mine.schema, editSeq: 1, originKind });
  const stored = await store.write(DRAFT_TAB, header, JSON.stringify(mine), JSON.stringify(original ?? null), -1);
  assert.equal(stored.ok, true, "setup: the last session's draft is on disk: " + JSON.stringify(stored));
  store.hold(DRAFT_TAB);
  const fake = window.__desktopTest.makeFakeBackend();
  fake.writeDraft = (p) => store.write(DRAFT_TAB, storeHeader(p), p.stateJson, p.baseJson === undefined ? null : p.baseJson, p.seq);
  fake.discardDraft = (seq) => store.discardClean(DRAFT_TAB, seq);
  const tab = { id: DRAFT_TAB, pendingPayload: { kind: "open-file" } };
  const listeners = new Map();
  const { registerDocumentIpc } = createDocumentIpc({ tabOf: () => tab, draftStore: () => store });
  registerDocumentIpc({ ipcHandle: () => {}, ipcOn: (name, handler) => listeners.set(name, handler) });
  fake.draftRestoreDone = (outcome) => listeners.get("splitpage:draft-restore-done")({}, { outcome });
  window.__desktopTest.setBackend(createHeldDesktop(fake).desktop);
  return {
    fake: fake,
    take: () => store.take(DRAFT_TAB),
    draftsAfterCrash: async () => {
      const reopened = openDraftStore(dir);
      const { drafts } = reopened.init();
      return Promise.all(drafts.map(({ tabId }) => reopened.take(tabId)));
    },
    afterCrash: async () => {
      const taken = await openDraftStore(dir).take(DRAFT_TAB);
      return taken && typeof taken.stateJson === "string" ? JSON.parse(taken.stateJson) : null;
    },
    restore: async () => {
      window.__desktopTest.restoreBackend();
      confirmSavedNow();
      await flushDraftNow();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

bothEditors("K1-take-edit", "typing during the startup draft read keeps the open script and the draft", () => cleanly(async () => {
  useDocument(script("Startup", { docId: idOf("2") }));
  const mine = script("Previous session", { docId: idOf("8") });
  const desk = await withHeldDraftStore({ mine, originKind: "untitled" });
  const gates = createGates();
  gates.hold("take");
  desk.fake.takeDraft = async () => { await gates.pass("take"); return desk.take(); };
  window.__desktopTest.setBackend(desk.fake);
  draftResume().setRestorePending(true);
  const taker = draftTaker();
  assert.ok(taker);
  const restoring = takeDesktopDraft({ taker, protect: documentOpenings.protect, applyDraft: applyTakenDraft }).resume(() => true);
  try {
    await gates.arrived("take");
    typeInto("Typed while reading the draft.");
    gates.release("take");
    assert.equal(await restoring, "kept");
    assert.equal(currentDocument().title, "Startup");
    assert.equal(currentDocument().rows[0].audioText, "Typed while reading the draft.");
    assert.deepEqual(await desk.afterCrash(), mine);
  } finally {
    gates.releaseAll("take");
    await restoring;
    await desk.restore();
  }
}));

bothEditors("K1-first-save", "a desktop startup draft stays available when the editor is used while it is being taken", (t) => cleanly(async () => {
    mockClock(t);
    useDocument(script("Untitled", { docId: idOf("2") }));
    homeModule.setHome("none");
    const fresh = currentDocument().docId;
    const mine = script("From the previous session", { docId: idOf("8") });
    const desk = await withHeldDraftStore({ mine, originKind: "untitled" });
    const gates = createGates();
    gates.hold("take");
    gates.hold("picker");
    const picked = await desk.fake.saveFileDialog({ suggestedName: "fresh.splitpage" });
    desk.fake.saveFileDialog = async () => { await gates.pass("picker"); return picked; };
    window.__desktopTest.setBackend(desk.fake);
    const restoring = takeDesktopDraft({
      taker: async () => { await gates.pass("take"); return desk.take(); },
      protect: documentOpenings.protect,
      applyDraft: applyTakenDraft
    }).resume(() => true);
    let saving;
    try {
      await gates.arrived("take");
      typeInto("Fresh text typed during startup.");
      saving = requestSave({ kind: "save" });
      await gates.arrived("picker");
      typeInto("Typed after Save was pressed.");
      gates.release("take");
      assert.equal(await restoring, "kept");
      assert.equal(currentDocument().docId, fresh);
      gates.release("picker");
      assert.equal((await saving).kind, "saved");
      const stored = JSON.parse(new TextDecoder().decode((await desk.fake.readFile(picked.id)).bytes));
      assert.equal(stored.docId, fresh);
      assert.equal(currentDocument().docId, fresh);
      assert.equal(homeModule.currentHome().kind, "file");
      assert.match(currentDocument().rows[0].audioText, /Typed after Save was pressed\./);
    } finally {
      gates.releaseAll("take");
      gates.releaseAll("picker");
      await restoring;
      await saving;
      homeModule.setHome("none");
      await desk.restore();
    }
}));

bothEditors("K1-first-save-draft", "a draft flushed while a first Save is held at its desktop write records no file, and restores untitled", (t) => cleanly(async () => {
    mockClock(t);
    const fake = window.__desktopTest.makeFakeBackend();
    const held = createHeldDesktop(fake);
    window.__desktopTest.setBackend(held.desktop);
    let saving;
    try {
      useDocument(script("Untitled", { docId: idOf("6") }));
      homeModule.setHome("none");
      typeInto("Text the first Save captured.");
      held.holdOp("writeFile");
      saving = requestSave({ kind: "save" });
      await held.arrivedAt("writeFile");
      typeInto("Typed while the Save was writing.");
      await flushDraftNow();
      const draft = fake._drafts.current && fake._drafts.current.header;
      assert.ok(draft, "setup: a draft was written while the Save was writing");
      assert.equal(draft.originKind, "untitled", "the draft records no file while the save is writing");
      assert.equal(draft.fileId, null, "and no file id");
      assert.equal(startNewScript(), true, "setup: a new script replaced the document");
      held.releaseOp("writeFile");
      assert.deepEqual(await saving, { kind: "obsolete", here: false });
      const taken = {
        header: { origin: { kind: draft.originKind, fileKind: draft.fileKind, baseLastModified: draft.baseLastModified }, title: draft.title, docId: draft.docId,
          docIdWrittenOut: draft.docIdWrittenOut, writtenAt: Date.now() - 60000 },
        stateJson: draft.stateJson, baseJson: draft.baseJson ?? null, ageMs: 60000
      };
      if (draft.originKind === "file") taken.file = await fake.readFile(draft.fileId);
      assert.equal(await applyTakenDraft(taken), "applied", "the draft restores as unsaved work");
      assert.equal(homeModule.currentHome().kind, "none", "the restored draft has no file home");
      assert.equal(currentDocument().rows[0].audioText, "Typed while the Save was writing.");
      assert.equal(unsavedChanges(), true);
    } finally {
      held.gates.releaseAll("desktop.writeFile");
      await saving;
      homeModule.setHome("none");
      window.__desktopTest.restoreBackend();
    }
}));

async function restoreWhileTyping(taken, { times, type }) {
  window.__historyTest.injectFault("delay-put");
  const restoring = applyTakenDraft(taken);
  let finished = false;
  restoring.then(() => { finished = true; }, () => { finished = true; });
  const fileOnScreen = () => currentDocument().title === "On disk";
  let typed = 0;
  try {
    for (let round = 1; round <= 10; round++) {
      await settleIo(20);
      if (finished) break;
      if (fileOnScreen() && typed < times) {
        type(++typed);
      }
      window.__historyTest.releaseDelayedPut();
      window.__historyTest.injectFault("delay-put");
    }
  } finally {
    window.__historyTest.injectFault(null);
  }
  const outcome = await restoring;
  if (fileOnScreen() && typed === 0) {
    type(++typed);
  }
  return { outcome, typed };
}

bothEditors("K1c", "a desktop file-draft merge opens the file only once its backup is stored, and the merge arrives with it", async () => {
  useDocument(script("Before the restore"));
  const versions = changedFileDraft();
  const { fake, held, restore } = withHeldDesktop();
  try {
    const taken = await takenFileDraft(fake, versions);
    window.__historyTest.injectFault("delay-put");
    const restoring = applyTakenDraft(taken);
    let finished = false;
    restoring.then(() => { finished = true; }, () => { finished = true; });
    await settleIo(20);
    assert.ok(held.calls.some((c) => c.op === "readFile") && !finished, "setup: the restore read the file and waits for its backup");
    assert.equal(currentDocument().title, "Before the restore", "the file is not on screen, so nothing can be typed into it, while its backup is stored");
    window.__historyTest.releaseDelayedPut();
    const outcome = await restoring;
    assert.equal(outcome, "merged", "the restore merged the draft");
    assert.equal(currentDocument().title, "On disk");
    assert.equal(currentDocument().rows[0].audioText, "Unsaved here.", "the draft's work arrived");
    assert.equal(currentDocument().rows[1].audioText, "Changed on disk.", "the file's change is kept");
    assert.equal(unsavedChanges(), true, "the merged work is unsaved");
  } finally {
    window.__historyTest.injectFault(null);
    restore();
    homeModule.setHome("none");
  }
});

bothEditors("K1d", "a line typed back to its last saved text in a resumed file is not overwritten by the draft's version of it", async () => {
  useDocument(script("Before the restore"));
  const versions = changedFileDraft();
  versions.disk.rows[2].audioText = "Disk edit.";
  versions.mine.rows[2].audioText = "Draft edit.";
  const { fake, restore } = withHeldDesktop();
  try {
    const taken = await takenFileDraft(fake, versions);
    const { outcome, typed } = await restoreWhileTyping(taken, { times: 1, type: () => typeInto("Three.", 2) });
    assert.equal(typed, 1, "setup: the user typed into the file once");
    assert.equal(outcome, "merged", "the restore merged the draft");
    assert.equal(currentDocument().rows[2].audioText, "Three.", "the line the user typed is still there");
    assert.equal(currentDocument().rows[0].audioText, "Unsaved here.", "the draft's other work arrived");
  } finally {
    restore();
    homeModule.setHome("none");
  }
});

bothEditors("K1e", "an edit typed into a resumed file, as often as the restore waits, survives a crash right after together with the draft's work", async () => {
  useDocument(script("Before the restore"));
  const versions = changedFileDraft();
  const desk = await withHeldDraftStore(versions);
  try {
    const taken = await takenFileDraft(desk.fake, versions);
    let last = "";
    const { typed } = await restoreWhileTyping(taken, { times: Infinity, type: (n) => {
      last = "Typed " + n + ".";
      typeInto(last, 2);
    } });
    assert.ok(typed >= 1, "setup: the user typed into the file");
    const flushed = await flushDraftNow();
    assert.equal(flushed.ok, true, "the draft write after the restore lands: " + JSON.stringify(flushed));
    const after = await desk.afterCrash();
    assert.ok(after, "a draft is there after the crash");
    assert.equal(after.rows[0].audioText, "Unsaved here.", "the draft's work survives the crash");
    assert.equal(after.rows[1].audioText, "Changed on disk.", "so does the file's change");
    assert.equal(after.rows[2].audioText, last, "and so does the last edit typed into the file");
  } finally {
    await desk.restore();
    homeModule.setHome("none");
  }
});

bothEditors("K1f", "a New Script started as the restore reads the screen after a typed-into backup never receives the draft", async () => {
  useDocument(script("Before the restore"));
  const versions = changedFileDraft();
  const { fake, restore } = withHeldDesktop();
  let unsubscribe = () => {};
  try {
    const taken = await takenFileDraft(fake, versions);
    window.__historyTest.injectFault("delay-put");
    const restoring = applyTakenDraft(taken);
    await settleIo(20);
    let armed = false;
    let replacement = null;
    if (soloFormat4Enabled()) {
      typeInto("Typed while the backup was stored.", 1);
      unsubscribe = historyOwner().onHistoryChange(() => {
        unsubscribe();
        startNewScript();
        replacement = currentDocument();
      });
    } else {
      let typed = "Typed while the backup was stored.";
      Object.defineProperty(currentDocument().rows[1], "audioText", {
        configurable: true,
        enumerable: true,
        get() {
          if (armed) {
            armed = false;
            startNewScript();
            replacement = currentDocument();
          }
          return typed;
        },
        set(value) { typed = value; }
      });
      noteSessionEdit();
      unsubscribe = historyOwner().onHistoryChange(() => { unsubscribe(); armed = true; });
    }
    window.__historyTest.releaseDelayedPut();
    const outcome = await restoring;
    armed = false;
    if (soloFormat4Enabled()) assert.ok(replacement, "the backup notification opened a new script during restore");
    if (!replacement) {
      startNewScript();
      replacement = currentDocument();
    }
    assert.equal(currentDocument(), replacement, "the new script is still the open document (" + outcome + ")");
    assert.equal(currentDocument().title, "Untitled Script");
    assert.equal(currentDocument().rows.some((r) => r.audioText === "Unsaved here." || r.audioText === "Changed on disk."), false,
      "the new script received nothing from the draft or the file (" + outcome + ")");
  } finally {
    unsubscribe();
    window.__historyTest.injectFault(null);
    restore();
    homeModule.setHome("none");
  }
});

bothEditors("K1g", "an edit typed while a file-draft merge stores its backup keeps the draft for the next launch and opens nothing over the edit", async t => {
  useDocument(script("Before the restore"));
  const versions = changedFileDraft();
  const { fake, restore } = withHeldDesktop();
  try {
    const taken = await takenFileDraft(fake, versions);
    window.__historyTest.injectFault("delay-put");
    const restoring = applyTakenDraft(taken);
    await settleIo(20);
    const added = "x";
    if (soloFormat4Enabled()) {
      const later = globalThis.setTimeout;
      t.mock.method(globalThis, "setTimeout", (run, ms, ...args) => later(run, ms === 32 ? 10_000 : ms, ...args));
      typeAt(splitCell("r2"), 0, added);
      assert.equal(splitCell("r2").textContent, added + "Two.");
      assert.equal(currentDocument().rows[1].audioText, "Two.", "the edit is still buffered");
    } else typeInto(added + "Two.", 1);
    window.__historyTest.releaseDelayedPut();
    const outcome = await restoring;
    assert.equal(outcome, "kept", "the draft is kept for the next launch");
    assert.equal(currentDocument().title, "Before the restore", "the file was not opened over the edit");
    assert.equal(currentDocument().rows[1].audioText, added + "Two.", "the edit is still there");
    assert.ok(toasts().some((x) => /edited while the changes from the last session were being restored/.test(x)), "the user is told why");
  } finally {
    window.__historyTest.injectFault(null);
    restore();
    homeModule.setHome("none");
  }
});

bothEditors("K1h", "after typing interrupts a file-draft restore, a crash leaves both the previous draft and the startup edits", async () => {
  useDocument(script("Startup", { docId: idOf("0") }));
  const versions = changedFileDraft();
  const desk = await withHeldDraftStore(versions);
  try {
    const stored = await desk.take();
    const taken = await takenFileDraft(desk.fake, versions);
    window.__historyTest.injectFault("delay-put");
    const restoring = applyTakenDraft({ ...stored, file: taken.file });
    await settleIo(20);
    typeInto("Typed during the backup.");
    window.__historyTest.releaseDelayedPut();
    assert.equal(await restoring, "kept");
    assert.equal(currentDocument().title, "Startup");

    for (const text of ["Typed after the backup.", "Typed before the crash."]) {
      typeInto(text, 1);
      const flushed = await flushDraftNow();
      assert.equal(flushed.ok, true, "the startup draft write lands: " + JSON.stringify(flushed));
    }

    const recovered = await desk.draftsAfterCrash();
    assert.equal(recovered.length, 2);
    const old = recovered.find((draft) => draft.header.docId === versions.mine.docId);
    assert.deepEqual(old?.header, stored.header);
    assert.equal(old?.stateJson, stored.stateJson);
    assert.equal(old?.baseJson, stored.baseJson);
    const startup = recovered.find((draft) => draft.header.docId === idOf("0"));
    assert.deepEqual(JSON.parse(startup.stateJson).rows.map((row) => row.audioText), ["Typed during the backup.", "Typed before the crash."]);

    confirmSavedNow();
    await flushDraftNow();
    const afterClean = await desk.draftsAfterCrash();
    assert.deepEqual(afterClean.map((draft) => draft.header), [stored.header]);
  } finally {
    window.__historyTest.injectFault(null);
    await desk.restore();
    homeModule.setHome("none");
  }
});

bothEditors("K2", "a desktop draft write that lands after the tab navigated is refused, pauses nothing, and the next write lands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "m4-k2-"));
  const store = createDraftStore({ dir: dir, fs: require("node:fs"), fsp: require("node:fs/promises"), path: require("node:path"), crypto: require("node:crypto"), appVersion: "test", testHooks: { writeDelayMs: 120 } });
  const TAB = "0123456789abcdef0123456789abcdef";
  const fake = window.__desktopTest.makeFakeBackend();
  fake.writeDraft = (p) => store.write(TAB, {
    title: p.title, docId: p.docId, docIdWrittenOut: p.docIdWrittenOut, schema: p.schema, editSeq: p.editSeq,
    origin: { kind: p.originKind, filePath: null, fileName: null, fileKind: null, importName: null, baseLastModified: null, baseSize: null, server: null },
    placement: null
  }, p.stateJson, p.baseJson === undefined ? null : p.baseJson, p.seq);
  window.__desktopTest.setBackend(fake);
  try {
    useDocument(script("Navigated"));
    typeInto("Typed before the tab navigated.");
    const flushing = flushDraftNow();
    await settleIo(5);
    store.resetSeq(TAB);
    const late = await flushing;
    assert.equal(late.ok, false);
    assert.equal(late.code, "STALE_SEQ", "the write that landed after the navigation was refused");
    assert.equal(store.hasDraft(TAB), false, "it left no draft behind");
    assert.equal(drafts().status().paused, false, "a stale write does not pause crash recovery");
    typeInto("Typed after the tab navigated.");
    const next = await flushDraftNow();
    assert.equal(next.ok, true, "the next write on the new page lands");
    assert.equal(store.hasDraft(TAB), true);
  } finally {
    window.__desktopTest.restoreBackend();
    confirmSavedNow();
    await flushDraftNow();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function snapshotRestore(setup) {
  const doc = script("History", { docId: idOf("b") });
  await openDocument({ kind: "file", file: splitpageFile(doc), handle: null, options: { skipSnapshot: true, silent: true } });
  confirmSavedNow();
  assert.equal(projectedSession(), soloFormat4Enabled());
  const point = cloneState(currentDocument());
  point.rows[0].audioText = "As it was.";
  const ticket = keepSnapshot("A point to go back to", point);
  await ticket.done;
  const button = document.createElement("button");
  button.setAttribute("data-id", ticket.id);
  window.__historyTest.injectFault("delay-put");
  const restoring = restoreSnapshotFromCard(button);
  let finished = false;
  restoring.then(() => { finished = true; }, () => { finished = true; });
  try {
    await settleIo(20);
    assert.equal(finished, false, "setup: the restore is waiting for its backup");
    typeInto("Typed while the backup was being stored.", 1);
    await setup(doc);
  } finally {
    window.__historyTest.releaseDelayedPut();
  }
  return restoring;
}

bothEditors("H1", "a history restore that completes after a same-id reopen does not overwrite the reopened session", async () => {
  const outcome = await snapshotRestore(async (doc) => {
    const replaced = currentDocument();
    await openDocument({ kind: "file", file: splitpageFile(doc), handle: null, options: { skipSnapshot: true, silent: true } });
    confirmSavedNow();
    assert.notEqual(currentDocument(), replaced, "setup: the reopen put a new document in place");
    assert.equal(currentDocument().docId, replaced.docId, "setup: the reopened document has the same id");
    typeInto("Typed in the reopened session.", 1);
  });
  assert.equal(currentDocument().rows[0].audioText, "One.", "the reopened session's first scene is untouched");
  assert.equal(currentDocument().rows[1].audioText, "Typed in the reopened session.", "its own typing is still there");
  assert.notEqual(outcome, "restored", "the late restore was refused");
});

bothEditors("H1-switch", "a history restore that completes after another document was opened is refused and says so", async () => {
  const other = script("Another script", { docId: idOf("c") });
  const outcome = await snapshotRestore(async () => {
    await openDocument({ kind: "file", file: splitpageFile(other), handle: null, options: { skipSnapshot: true, silent: true } });
    confirmSavedNow();
  });
  assert.equal(outcome, "changed");
  assert.equal(currentDocument().title, "Another script", "the other document is untouched");
  assert.equal(currentDocument().rows[0].audioText, "One.");
  assert.ok(toasts().some((x) => /A different document was opened while restoring, so nothing was restored/.test(x)), "the user is told nothing was restored");
});

bothEditors("H1-reading", "a history restore finishing its backup during picture verification still lets the file open", async t => {
  const received = Promise.withResolvers();
  const held = Promise.withResolvers();
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let opening;
  t.after(() => held.resolve());
  const outcome = await snapshotRestore(async () => {
    t.mock.method(crypto.subtle, "digest", async (algorithm, bytes) => {
      if (bytes.byteLength === Buffer.from(PNG.split(",")[1], "base64").byteLength) { received.resolve(); await held.promise; }
      return digest(algorithm, bytes);
    });
    const file = new File([JSON.stringify({ schema: 2, title: "From file", rows: [{ id: "r1", audioText: "One.", visualImage: PNG }] })], "from-file.splitpage");
    opening = openDocument({ kind: "file", file, options: { skipSnapshot: true, silent: true } });
    await received.promise;
  });
  assert.equal(outcome, "restored");
  assert.equal(currentDocument().rows[0].audioText, "As it was.");
  held.resolve();
  assert.equal(await opening, true);
  assert.equal(currentDocument().title, "From file");
});

bothEditors("H2", "a snapshot holds the document as it was when keepSnapshot was called", async () => {
  useDocument(script("Before the snapshot", { docId: idOf("d") }));
  const ticket = keepSnapshot("Before the edit");
  typeInto("Typed after the snapshot call.");
  renameScript("Renamed after the snapshot call");
  const stored = await ticket.done;
  assert.equal(stored.stored, true);
  const got = await window.__historyTest.read({ docId: idOf("d"), id: ticket.id });
  const held = JSON.parse(got.stateJson);
  assert.equal(held.title, "Before the snapshot", "the title is the one at the call");
  assert.equal(held.rows[0].audioText, "One.", "the text is the one at the call");
});
