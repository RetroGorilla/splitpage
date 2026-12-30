import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp, until } from "./_app-boot.mjs";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { createHeldFetch, createHeldFileHandle, createHeldImageDecode, pngDataUrl } from "./_m4-matrix.mjs";
import { holdSaveToNewFile, SAVES } from "./_save-lands.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { setHome, currentHome } from "../bootstrap/wiring/location-owner.ts";
import { requestSave, fileConflicts, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { restoreMergeSnapshot } from "../bootstrap/wiring/session-merge.ts";
import { rowSlots } from "../core/document/gallery.ts";

await bootApp(undefined, { onboarded: true });
const decode = createHeldImageDecode({ dataUrl: pngDataUrl(229, 56, 59) });
const uninstall = decode.install();
const objectUrls = [URL.createObjectURL, URL.revokeObjectURL];
URL.createObjectURL = () => "blob:save-during-wait";
URL.revokeObjectURL = () => {};
after(() => {
  uninstall();
  [URL.createObjectURL, URL.revokeObjectURL] = objectUrls;
  closeApp();
});

const { documentTransitions, keepSnapshot } = await import("../bootstrap/wiring/transition-owners.ts");
const { showFlowStep } = await import("../bootstrap/wiring/flow.ts");
const { openAnnotator, closeAnnotator } = await import("../features/gallery/annotate.ts");
const { openGalleryOverlay, closeGalleryOverlay } = await import("../features/gallery/overlay.ts");
const { thumbnailsOnBeatClick } = await import("../bootstrap/wiring/gallery.ts");
const { videoFiles } = await import("../bootstrap/wiring/video-files.ts");
const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
const { importControls } = await import("../bootstrap/wiring/imports.ts");
const { prompterState } = await import("../bootstrap/wiring/ports/preferences.ts");
const { openCommentComposer, closeCommentComposer } = await import("../features/comments/comments.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const VIDEO = "https://youtu.be/dQw4w9WgXcQ";
const POSTER = { href: VIDEO, poster: true };
const fixture = (title = "Waits", first = {}) => ({ title, rows: [
  { id: "r1", visualText: "Wide", audioText: "One.", ...first },
  { id: "r2", visualText: "Close", audioText: "Two.", visualImage: PNG },
  { id: "r3", visualText: "Drone", audioText: "Three.", imageLinks: [{ ...POSTER }] }
] });
const find = (selector) => document.querySelector(selector);
const slotsOf = (id) => rowSlots(currentDocument().rows.find((r) => r.id === id));
const click = (el) => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const png = (name = "shot.png") => new window.File(["picture"], name, { type: "image/png" });

function give(input, files) {
  Object.defineProperty(input, "files", { configurable: true, value: files });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function paste(rowId, files, text = "") {
  const cell = find('#rows .cell-editable[data-field="audioText"][data-id="' + rowId + '"]');
  cell.focus();
  document.getSelection().collapse(cell.firstChild, 0);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  const getData = (type) => type === "text/plain" ? text : "";
  Object.defineProperty(event, "clipboardData", { value: { files, types: text ? ["text/plain"] : ["Files"], getData } });
  cell.dispatchEvent(event);
}

function heldThumbnails(t) {
  const bytes = Uint8Array.from(Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64"));
  const held = createHeldFetch({ answer: () => ({ bytes, headers: { "content-type": "image/png" } }) });
  held.gates.hold("fetch");
  window.__videoTest.setFetch(held.fetch);
  t.after(() => { held.gates.releaseAll("fetch"); window.__videoTest.setFetch(null); });
  return held;
}

const openAnother = (first) => { documentTransitions().open({ from: { raw: fixture("Another", first) }, reason: "another-script" }); };
const MEANWHILE = [...SAVES.map(([kind, what]) => [kind, what + " lands"]), ["another", "another script is opened"]];

// why: the other script has the same beats, so only the script check can keep the late result out of it
function waits(title, run) {
  for (const [kind, what] of MEANWHILE) testOnBothEditors(title + " when " + what + " during the wait", async (t) => {
    const said = [];
    t.mock.method(notices, "show", (message) => { said.push(message); });
    t.mock.method(notices, "showAction", (message) => { said.push(message); });
    openSoloDocument(migrateRows(fixture()));
    t.after(() => { decode.gates.releaseAll("image.decode"); decode.gates.releaseAll("image.encode"); });
    const prepare = async (first) => kind === "another" ? async () => openAnother(first) : holdSaveToNewFile(t, kind);
    await run(t, { prepare, kept: kind !== "another", told: () => "told: " + said.join(" | ") });
  });
}

waits("a picture picked for a beat", async (t, { prepare, kept, told }) => {
  const meanwhile = await prepare();
  click(find('#rows [data-action="image-add"][data-id="r1"]'));
  decode.holdDecode();
  give(find("#file-input"), [png()]);
  await decode.arrivedAtDecode();
  await meanwhile();
  decode.releaseDecode();
  await settle();
  assert.equal(slotsOf("r1").length, kept ? 1 : 0, told());
});

waits("a replacement picture being compressed", async (t, { prepare, kept, told }) => {
  const meanwhile = await prepare();
  const before = slotsOf("r2")[0].ref.sha256;
  click(find('#rows [data-action="image-replace"][data-id="r2"]'));
  decode.holdDecode();
  give(find("#file-input"), [png("other.png")]);
  await decode.arrivedAtDecode();
  await meanwhile();
  decode.releaseDecode();
  await settle();
  assert.equal(slotsOf("r2")[0].ref.sha256 !== before, kept, told());
});

waits("a saved annotation", async (t, { prepare, kept, told }) => {
  t.after(closeAnnotator);
  const meanwhile = await prepare();
  assert.equal(openAnnotator("r2", 0), true);
  await until(() => find("#annotate-img").getAttribute("src"), "the picture is shown");
  find("#annotate-img").onload();
  await settle();
  for (const type of ["pointerdown", "pointerup"]) {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(event, "pointerId", { value: 7 });
    Object.defineProperty(event, "pointerType", { value: "pen" });
    find("#annotate-frame").dispatchEvent(event);
  }
  decode.holdEncode();
  find("#annotate-done").click();
  await decode.arrivedAtEncode();
  await meanwhile();
  decode.releaseEncode();
  await settle();
  assert.equal(!!slotsOf("r2")[0].annotation, kept, told());
});

waits("several thumbnails being added", async (t, { prepare, kept, told }) => {
  const meanwhile = await prepare();
  showFlowStep("packaging");
  t.after(() => showFlowStep("split"));
  await until(() => find("#workspace .pk-file"), "Packaging is drawn");
  decode.holdDecode();
  give(find("#workspace .pk-file"), [png("a.png"), png("b.png")]);
  await decode.arrivedAtDecode();
  await meanwhile();
  decode.releaseDecode();
  await settle();
  await settle();
  assert.equal(currentDocument().packaging?.thumbnails.length ?? 0, kept ? 2 : 0, told());
});

waits("a pasted picture", async (t, { prepare, kept, told }) => {
  const meanwhile = await prepare();
  decode.holdDecode();
  paste("r1", [png()]);
  await decode.arrivedAtDecode();
  await meanwhile();
  decode.releaseDecode();
  await settle();
  assert.equal(slotsOf("r1").length, kept ? 1 : 0, told());
});

waits("a pasted video", async (t, { prepare, kept, told }) => {
  const videos = [];
  t.mock.setter(window.HTMLMediaElement.prototype, "src", function () { videos.push(this); });
  t.mock.method(window.HTMLMediaElement.prototype, "load", () => {});
  const take = (at) => new window.File(["take"], "take.mp4", { type: "video/mp4", lastModified: at });
  paste("r1", [take(1)]);
  await until(() => videos.length === 1, "the first frame is asked for");
  videos[0].onerror();
  await settle();
  const meanwhile = await prepare();
  paste("r3", [take(2)]);
  await until(() => videos.length === 2, "the second frame is asked for");
  await meanwhile();
  videos[1].onerror();
  await settle();
  const link = slotsOf("r3").flatMap((slot) => slot.links).find((found) => found.name === "take.mp4");
  assert.equal(!!link, kept, told());
  // why: a second file of one name and size plays only for the beat it was recorded on
  if (kept) assert.equal(videoFiles.has(link, { rowId: "r3" }), true, "the clip plays on its beat");
});

waits("a retried thumbnail", async (t, { prepare, kept, told }) => {
  const held = heldThumbnails(t);
  const meanwhile = await prepare();
  openGalleryOverlay("r3", 0);
  t.after(closeGalleryOverlay);
  find('[data-gact="retry-thumb"]').click();
  await held.gates.arrived("fetch");
  await meanwhile();
  held.gates.releaseAll("fetch");
  await settle();
  assert.equal(!!slotsOf("r3")[0].ref, kept, told());
});

waits("a thumbnail asked for by clicking a beat", async (t, { prepare, kept, told }) => {
  const held = heldThumbnails(t);
  const meanwhile = await prepare();
  thumbnailsOnBeatClick("r3");
  await held.gates.arrived("fetch");
  await meanwhile();
  held.gates.releaseAll("fetch");
  await settle();
  assert.equal(!!slotsOf("r3")[0].ref, kept, told());
});

waits("a pasted link's thumbnail", async (t, { prepare, kept, told }) => {
  const held = heldThumbnails(t);
  const meanwhile = await prepare({ imageLinks: [{ ...POSTER }] });
  paste("r1", [], VIDEO);
  await held.gates.arrived("fetch");
  await meanwhile();
  held.gates.releaseAll("fetch");
  await settle();
  assert.equal(!!slotsOf("r1")[0].ref, kept, told());
});

waits("resuming while permission is asked", async (t, { prepare, kept, told }) => {
  const next = migrateRows({ title: "Resumed", docId: "d" + "7".repeat(32), rows: [{ id: "x1", audioText: "There" }] });
  const file = createHeldFileHandle({ name: "resumed.splitpage", text: buildSplitpageFile(exportDocumentOf(next)) });
  const asked = Promise.withResolvers();
  const answer = Promise.withResolvers();
  file.handle.requestPermission = () => { asked.resolve(); return answer.promise; };
  const meanwhile = await prepare();
  localFileMenuControls().showResumeBanner(file.handle);
  t.after(() => localFileMenuControls().hideResumeBanner());
  find("#resume-continue").click();
  await asked.promise;
  await meanwhile();
  answer.resolve("granted");
  for (let i = 0; i < 20 && currentDocument().title !== "Resumed"; i++) await settle();
  assert.equal(currentDocument().title, kept ? "Resumed" : "Another", told());
});

waits("the import preview of typed words", async (t, { prepare, kept }) => {
  const real = window.setTimeout;
  const later = [];
  const meanwhile = await prepare();
  importControls().openImportModal();
  t.after(() => importControls().closeImportModal());
  t.mock.method(window, "setTimeout", function (run, ms, ...rest) {
    if (ms === 150) { later.push(run); return 0; }
    return real.call(window, run, ms, ...rest);
  });
  const area = find("#import-textarea");
  area.value = "Fresh words";
  area.dispatchEvent(new window.Event("input", { bubbles: true }));
  await meanwhile();
  later.forEach((run) => run());
  assert.equal(find("#import-preview").textContent.includes("Fresh words"), kept);
});

waits("the prompter's wake lock", async (t, { prepare, kept }) => {
  const asked = Promise.withResolvers();
  const lock = Promise.withResolvers();
  let released = 0;
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: () => { asked.resolve(); return lock.promise; } } });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  t.after(() => { delete navigator.wakeLock; delete document.visibilityState; prompterState.setOpen(false); });
  const meanwhile = await prepare();
  prompterState.setOpen(true);
  document.dispatchEvent(new window.Event("visibilitychange"));
  await asked.promise;
  await meanwhile();
  lock.resolve({ release: async () => { released++; }, addEventListener() {} });
  await settle();
  assert.equal(released, kept ? 0 : 1);
});

waits("a picture for a comment", async (t, { prepare, kept, told }) => {
  const meanwhile = await prepare();
  openCommentComposer({ id: "c_wait", rowId: "r1", field: "audioText", quotedText: "One" });
  t.after(() => closeCommentComposer(true));
  decode.holdDecode();
  give(find("#comment-image-input"), [png()]);
  await decode.arrivedAtDecode();
  await meanwhile();
  decode.releaseDecode();
  await settle();
  assert.equal(!!find("#comment-body-editable img"), kept, told());
});

const BACKUP = "Before restoring an earlier version";
const backupsOf = async (docId) => {
  const { entries } = await historyOwner().listDocHistory(docId);
  const stored = await Promise.all(entries.filter((entry) => entry.label === BACKUP).map((entry) => historyOwner().getHistorySnapshot({ docId, id: entry.id })));
  return stored.map((snapshot) => JSON.parse(snapshot.stateJson).rows[0].audioText);
};

for (const step of ["read", "backed up"]) {
  waits("a version being restored, while it is " + step + ",", async (t, { prepare, kept, told }) => {
    const docId = currentDocument().docId;
    const earlier = keepSnapshot("Earlier", { ...structuredClone(currentDocument()), title: "Earlier" });
    assert.equal((await earlier.done).stored, true);
    replaceNarration("Newer.");
    const meanwhile = await prepare();
    const arrived = Promise.withResolvers(), gate = Promise.withResolvers();
    t.after(gate.resolve);
    const hold = async (answer) => { const value = await answer; arrived.resolve(); await gate.promise; return value; };
    const owner = historyOwner();
    const { getHistorySnapshot, captureSnapshot } = owner;
    if (step === "read") t.mock.method(owner, "getHistorySnapshot", (query) => hold(getHistorySnapshot(query)), { times: 1 });
    else t.mock.method(owner, "captureSnapshot", (...args) => {
      const ticket = captureSnapshot(...args);
      return args[0] === BACKUP ? { ...ticket, done: hold(ticket.done) } : ticket;
    });
    // why: with no copy of the old history, only a backup under the script's new id can bring the words back
    t.mock.method(owner, "copyHistory", async () => ({ ok: false, copied: 0, code: "io" }));
    const restoring = restoreMergeSnapshot(earlier.id, { local: true });
    await arrived.promise;
    await meanwhile();
    if (kept) replaceNarration("Typed meanwhile.", 1);
    const saved = { docId: currentDocument().docId, home: currentHome().handle };
    gate.resolve();
    assert.equal(await restoring, kept ? "restored" : "changed", told());
    assert.equal(currentDocument().title, kept ? "Earlier" : "Another");
    assert.deepEqual({ docId: currentDocument().docId, home: currentHome().handle }, saved, "the script keeps the id and the file it has now");
    if (!kept) return;
    assert.equal(currentDocument().rows[0].audioText, "One.");
    assert.equal(unsavedChanges(), true, "the restored version is not in the file yet");
    assert.equal((await backupsOf(saved.docId)).at(0), "Newer.");
    const { entries } = await owner.listDocHistory(saved.docId);
    const latest = await owner.getHistorySnapshot({ docId: saved.docId, id: entries.find((entry) => entry.label === BACKUP).id });
    assert.equal(JSON.parse(latest.stateJson).rows[1].audioText, "Typed meanwhile.");
    if (docId !== saved.docId) assert.equal(JSON.parse(latest.stateJson).docId, saved.docId);
  });
}

testOnBothEditors("a restore whose backup went under the id before a Save As stores it under the new one too", async (t) => {
  openSoloDocument(migrateRows(fixture()));
  const before = currentDocument().docId;
  const earlier = keepSnapshot("Earlier", { ...structuredClone(currentDocument()), title: "Earlier" });
  await earlier.done;
  replaceNarration("Newer.");
  const land = await holdSaveToNewFile(t, "saveAs");
  const owner = historyOwner();
  const { captureSnapshot } = owner;
  t.mock.method(owner, "copyHistory", async () => ({ ok: false, copied: 0, code: "io" }));
  let landed = false;
  t.mock.method(owner, "captureSnapshot", (...args) => {
    const ticket = captureSnapshot(...args);
    if (args[0] !== BACKUP || landed) return ticket;
    landed = true;
    return { ...ticket, done: ticket.done.then(async (result) => { await land(); return result; }) };
  });
  assert.equal(await restoreMergeSnapshot(earlier.id, { local: true }), "restored");
  assert.notEqual(currentDocument().docId, before, "setup: Save As gave the script a new id");
  assert.equal(currentDocument().title, "Earlier");
  assert.deepEqual(await backupsOf(currentDocument().docId), ["Newer."]);
});

// why: the conflict window is for an imported file, so a save has to be on its way already when the window opens
for (const [meanwhile, what] of [["save", "a Save As lands"], ["another", "another script is opened"]]) {
  testOnBothEditors("a separate copy of an import when " + what + " while it is built", async (t) => {
    openSoloDocument(migrateRows(fixture()));
    const source = createHeldFileHandle({ name: "draft.md", text: "# Draft" });
    setHome("import", { handle: source.handle, name: "draft.md", format: "md", inPlace: true });
    const target = createHeldFileHandle({ name: "Pilot.splitpage" });
    target.holdOp("close");
    window.showSaveFilePicker = async () => target.handle;
    t.after(() => { target.gates.releaseAll("file.close"); delete window.showSaveFilePicker; });
    const save = meanwhile === "save" ? requestSave({ kind: "saveAs" }) : null;
    if (save) await target.arrivedAt("close");
    const controls = localFileMenuControls();
    const build = controls.buildFileData;
    const built = Promise.withResolvers();
    t.mock.method(controls, "buildFileData", async (...args) => { const data = await build(...args); await built.promise; return data; });
    fileConflicts().show({ kind: "import", fileName: "draft.md", current: null });
    let delivered = 0;
    find("#file-conflict-copy").click();
    if (save) {
      target.gates.releaseAll("file.close");
      assert.equal((await save).kind, "saved");
      assert.equal(currentHome().handle, target.handle);
    } else openAnother();
    window.showSaveFilePicker = async () => { delivered++; return createHeldFileHandle({ name: "draft (copy).md" }).handle; };
    t.mock.method(window.HTMLAnchorElement.prototype, "click", function () { if (this.download) delivered++; });
    built.resolve();
    await settle();
    assert.equal(delivered, save ? 1 : 0);
  });
}
