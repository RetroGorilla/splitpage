import "./_legacy-solo.mjs";
import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { encodeSnapshotV2, snapshot } from "yjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { adoptReplacement, currentDocument, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { getEditorName } from "../bootstrap/wiring/preferences-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { leaveRunningSharedSession, nativeEditorRecords, nativePresenceCarets } from "../bootstrap/wiring/shared-session.ts";
import { enterNativeShared, nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";
import { nativeGalleryOf } from "../adapters/collab/native/values.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { prepareNativeHistoryRestore } from "../adapters/collab/native/restore.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { cellEditing } from "../bootstrap/wiring/editor-owners.ts";
import { setBeatLength } from "../features/rows/read-time.ts";
import { setBeatFilmed } from "../bootstrap/wiring/beat-status.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { openCommentsPanel, restoreConflictValue } from "../features/comments/comments.ts";
import { blobStore, createMemoryBackend, setBackend } from "../adapters/storage/02c-blobs.ts";
import { createHeldFetch, createHeldImageDecode } from "./_m4-matrix.mjs";
import { fakeImageDecoder } from "./_fake-image.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { galleryFullText, MAX_MORE, moveGallerySlot, rowSlots } from "../core/document/gallery.ts";
import { closeAnnotator, openAnnotator } from "../features/gallery/annotate.ts";
import { closeGalleryOverlay, openGalleryOverlay } from "../features/gallery/overlay.ts";
import { collaborationState } from "../bootstrap/wiring/collaboration-owner.ts";
import { documentReader } from "../bootstrap/wiring/ports/document.ts";
import { sharedPresence } from "../bootstrap/wiring/ports/presence.ts";
import { mountPresenceView } from "../features/collaboration/presence.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;
const find = selector => document.querySelector(selector);
const visual = () => find("#rows .visual-cell");
const cell = (field, id = "r1") => find(`#rows .cell-editable[data-field="${field}"][data-id="${id}"]`);
const file = () => new window.File(["sample"], "picture.png", { type: "image/png" });
const ref = char => ({ sha256: char.repeat(64), width: 1, height: 1, mime: "image/png" });
const unsupported = "This is not available in a shared session yet.";
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const pngBytes = new Uint8Array(Buffer.from(png.split(",")[1], "base64"));
const originalPicture = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const settle = () => new Promise(resolve => setImmediate(resolve));

async function until(predicate) {
  for (let tick = 0; tick < 40 && !predicate(); tick++) await settle();
  assert.ok(predicate(), "the expected editor update occurred");
}

async function enter(t, comments = [], rows = [
  { id: "r1", status: "todo", audioText: "Hello", visualText: "Look" },
  { id: "r2", status: "shot", lengthSeconds: 42, audioText: "Second", imageRef: ref("a") }
], legacy = false) {
  adoptReplacement(migrateRows({ title: "Native records", rows, comments }));
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await (legacy ? hook.enterFrom(legacyNativeState()) : hook.enter()), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
  return show;
}

test("a held native gallery removal keeps the selected picture", async t => {
  const show = await enter(t, [], [{ id: "r1", audioText: "Hello", imageRef: ref("a"), moreImages: [{ imageRef: ref("b") }] }]);
  t.after(closeGalleryOverlay);
  openGalleryOverlay("r1", 1);
  const remove = find(".scene-gallery-remove");
  assert.ok(remove);
  remove.focus();
  const selected = () => find(".scene-gallery-grid-tile.is-selected")?.getAttribute("data-slot");
  assert.equal(selected(), "1");
  const before = hook.read();
  const release = sharedRecoverySession().hold("record-edit-held");
  try { remove.click(); } finally { release(); }
  assert.equal(selected(), "1");
  assert.equal(document.activeElement, remove);
  assert.equal(remove.closest("[hidden]"), null);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(show.mock.calls.map(call => call.arguments[1]), ["warn"]);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("a native gallery no-op writes nothing and makes no notice", async t => {
  const show = await enter(t, [], [{ id: "r1", audioText: "Hello", imageRef: ref("a") }]);
  const before = hook.read();
  assert.deepEqual(cellEditing().editGallery("r1", "Made the cover", row => moveGallerySlot(row, 0, 0)), { changed: false, held: false });
  assert.deepEqual(hook.read(), before);
  assert.equal(show.mock.callCount(), 0);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("native gallery removal keeps peer text and offers Undo for the removed picture", async t => {
  const show = await enter(t, [], [
    { id: "r1", audioText: "Hello", imageRef: ref("a"), moreImages: [{ imageRef: ref("b") }, { imageRef: ref("c") }] },
    { id: "r2", audioText: "Second" }
  ]);
  t.after(closeGalleryOverlay);
  const action = t.mock.method(notices, "showAction", () => {});
  assert.equal(hook.nativePeer.type("r2", 0, "Z").kind, "written");
  await until(() => hook.read().app.rows[1].audioText === "ZSecond");
  openGalleryOverlay("r1", 1);
  const remove = find(".scene-gallery-remove");
  assert.ok(remove);
  const gallery = doc => rowSlots(doc.rows[0]).map(slot => slot.ref.sha256[0]);
  remove.click();
  await until(() => gallery(hook.read().peer).length === 2);
  assert.equal(show.mock.callCount(), 0);
  assert.deepEqual(action.mock.calls.map(call => call.arguments.slice(0, 3)), [["Picture removed", "ok", "Undo"]]);
  for (const copy of Object.values(hook.read())) {
    assert.deepEqual(gallery(copy), ["a", "c"]);
    assert.equal(copy.rows[1].audioText, "ZSecond");
  }
  action.mock.calls[0].arguments[3]();
  await until(() => gallery(hook.read().app).length === 3);
  for (const copy of Object.values(hook.read())) {
    assert.deepEqual(gallery(copy), ["a", "b", "c"]);
    assert.equal(copy.rows[1].audioText, "ZSecond");
  }
});

function commentToolbar(from = 0, to = 5, target = cell("audioText")) {
  target.focus();
  setCellSelection(target, from, to);
  target.closest(".field-wrap").querySelector('[data-cmd="comment"]').click();
}

function bufferNarration(text) {
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 2);
  assert.equal(target.dispatchEvent(new window.InputEvent("beforeinput", {
    bubbles: true, cancelable: true, inputType: "insertText", data: text
  })), false);
  assert.equal(target.textContent, "He" + text + "llo");
  assert.equal(hook.read().app.rows[0].audioText, "Hello");
  assert.equal(hook.read().peer.rows[0].audioText, "Hello");
}

for (const action of ["duration change", "comment post"]) test(`a ${action} lands while narration is buffered`, async t => {
  const show = await enter(t);
  if (action === "comment post") {
    openPanel();
    commentToolbar(0, 4, cell("visualText"));
    find("#comment-body-editable").textContent = "Check the shot";
  }
  t.mock.timers.enable({ apis: ["setTimeout"] });
  bufferNarration("x");
  if (action === "duration change") assert.equal(setBeatLength("r1", 83), true);
  else find("#comment-post").click();

  const record = action === "duration change"
    ? copy => copy.rows[0].lengthSeconds
    : copy => copy.comments.map(({ body }) => body);
  const expected = action === "duration change" ? 83 : ["Check the shot"];
  await Promise.resolve();
  const pending = hook.read();
  assert.deepEqual(record(pending.peer), expected);
  assert.equal(pending.peer.rows[0].audioText, "Hello");
  assert.equal(pending.app.rows[0].audioText, "Hello");

  t.mock.timers.tick(32);
  await Promise.resolve();
  for (const copy of [hook.read().app, hook.read().peer]) {
    assert.equal(copy.rows[0].audioText, "Hexllo");
    assert.deepEqual(record(copy), expected);
  }
  assert.equal(cell("audioText").textContent, "Hexllo");
  if (action === "duration change") assert.equal(find('.row-read[data-id="r1"]').textContent, "1:23");
  else assert.equal(find(".comment-body").textContent, "Check the shot");
  assert.equal(show.mock.callCount(), 0);
});

test("leaving with buffered narration and a pending picture store keeps the narration only", async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  const waiting = Promise.withResolvers(), stored = Promise.withResolvers();
  t.after(() => stored.resolve([]));
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", () => { waiting.resolve(); return stored.promise; });
  const adding = nativeEditorRecords().addPictures("r1", [file()]);
  await waiting.promise;
  bufferNarration("z");
  assert.deepEqual(hook.leave(), { ok: true });
  assert.equal(hook.read().app.rows[0].audioText, "Hezllo");
  assert.equal(cell("audioText").textContent, "Hezllo");
  assert.deepEqual(rowSlots(hook.read().app.rows[0]), []);

  assert.deepEqual(await hook.enter(), { ok: true });
  stored.resolve([]);
  await adding;
  for (const copy of [hook.read().app, hook.read().peer]) {
    assert.equal(copy.rows[0].audioText, "Hezllo");
    assert.deepEqual(rowSlots(copy.rows[0]), []);
  }
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [
    ["The picture finished loading after the script changed, so it was not added.", "warn"]
  ]);
});

function openPanel() {
  openCommentsPanel();
  find('#comments-filter-seg [data-filter="all"]').click();
}

function transfer(type, target, files, html = "") {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, type === "paste" ? "clipboardData" : "dataTransfer", {
    value: { files, getData: kind => kind === "text/html" ? html : "", types: ["Files"] }
  });
  target.dispatchEvent(event);
  return event;
}

function trackPresence(t) {
  const collaboration = collaborationState();
  const published = [];
  const dispose = mountPresenceView({
    collaboration, document: documentReader, presence: sharedPresence(),
    identity: () => ({ name: "Guest", color: "#EF958E" }),
    onIdentityChange: () => () => {},
    setLocal: profile => published.push(profile),
    caret: (...args) => nativePresenceCarets()?.caret(...args) ?? null
  });
  t.after(dispose);
  return {
    connect: connected => collaboration.setRelay({ connected, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false }),
    last: () => published.at(-1)
  };
}

test("a gallery paste that finishes after a peer deletion keeps the recovered caret hidden", async t => {
  await enter(t);
  fakeImageDecoder(t);
  const persistStarted = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve([]));
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", () => { persistStarted.resolve(); return release.promise; });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const presence = trackPresence(t);
  presence.connect(true);
  const selected = cell("audioText", "r2");
  selected.focus();
  setCellSelection(selected, 2);
  t.mock.timers.tick(100);
  assert.equal(presence.last()?.beat, "r2");
  assert.ok(presence.last()?.caret);

  assert.equal(transfer("paste", cell("visualText"), [file()]).defaultPrevented, true);
  await persistStarted.promise;
  assert.equal(hook.nativePeer.removeBeat("r2").kind, "written");
  await until(() => !cell("audioText", "r2"));
  t.mock.timers.tick(100);
  const recovered = cell("audioText");
  assert.equal(document.activeElement, recovered);
  const selection = cellSelection(recovered);
  assert.ok(selection);
  assert.equal(presence.last()?.caret, null);

  release.resolve([]);
  await until(() => hook.read().peer.rows[0].imageRef && currentDocument().rows[0].imageRef);
  t.mock.timers.tick(100);
  assert.deepEqual(cellSelection(cell("audioText")), selection);
  assert.equal(presence.last()?.caret, null);
});

async function enterWithNative(t, rows) {
  const fixture = entrySwitchFixture();
  if (rows) adoptReplacement(migrateRows({ title: "Gallery", rows }));
  const native = await enterNativeShared(fixture.ports);
  t.after(() => { if (sharedSession()) leaveRunningSharedSession(); });
  return { fixture, native };
}

async function assertRecoveredPicture(fixture, failure) {
  assert.equal(sharedSession(), false);
  assert.deepEqual(fixture.errors, [failure]);
  const recovered = JSON.stringify(currentDocument());
  const sha = JSON.parse(recovered).rows[0].imageRef.sha256;
  assert.equal(pictures.isDurable(sha), true);
  blobStore.forgetMemory();
  assert.equal(pictures.has(sha), false);
  adoptReplacement(migrateRows(JSON.parse(recovered)));
  assert.equal(currentDocument().rows[0].imageRef.sha256, sha);
  assert.deepEqual(await pictures.ensureBytes([sha], { strict: true }), []);
  assert.deepEqual(pictures.bytesFor(sha), pngBytes);
}

test("a picture reference recovered from a failed close reloads its bytes from storage", async t => {
  const { fixture, native } = await enterWithNative(t);
  fakeImageDecoder(t);
  setBackend({ ...createMemoryBackend(), persistent: true });
  t.after(() => setBackend(null));
  const failure = new Error("Interrupted gallery cleanup");
  native.ydoc.once("afterTransactionCleanup", () => { throw failure; });
  await nativeEditorRecords().addPictures("R1", [file()]);
  await assertRecoveredPicture(fixture, failure);
});

function galleryAction(t, route) {
  const decoder = createHeldImageDecode({ dataUrl: png });
  t.after(decoder.install());
  const row = { id: "r1", audioText: "Hello", visualText: "Look" };
  if (route === "annotation") {
    row.imageRef = pictures.internDataUrl(originalPicture);
    assert.ok(row.imageRef);
    t.mock.method(URL, "createObjectURL", () => "blob:gallery-annotation");
    t.after(closeAnnotator);
    return { row, act: async () => {
      assert.equal(openAnnotator("r1", 0), true);
      const img = find("#annotate-img");
      await until(() => typeof img.onload === "function");
      img.onload();
      assert.equal(window.__annotateTest.state().ready, true);
      const frame = find("#annotate-frame");
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new window.MouseEvent(type, { bubbles: true, button: 0 });
        Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "pen" } });
        frame.dispatchEvent(event);
      }
      assert.equal(window.__annotateTest.state().marks.length, 1);
      find("#annotate-done").click();
    } };
  }
  row.imageLinks = [{ href: "https://youtu.be/dQw4w9WgXcQ", poster: true }];
  const held = createHeldFetch({ answer: () => ({ bytes: pngBytes, headers: { "content-type": "image/png" } }) });
  window.__videoTest.setFetch(held.fetch);
  t.after(() => { window.__videoTest.setFetch(null); closeGalleryOverlay(); });
  return { row, act: () => {
    openGalleryOverlay("r1", 0);
    find('[data-gact="retry-thumb"]').click();
  } };
}

for (const banner of ["dismissed", "visible"]) {
  test(`a shared restore cancels the pending annotation with the banner ${banner} and permits a fresh one`, async t => {
    const { row, act } = galleryAction(t, "annotation");
    const { native, fixture } = await enterWithNative(t, [{ ...row, status: "todo" }]);
    const collaboration = collaborationState();
    collaboration.enter();
    t.after(() => collaboration.leave());
    const marker = encodeSnapshotV2(snapshot(native.ydoc));
    const status = { kind: "beat", id: row.id, field: "status" };
    assert.equal(native.commands.setField(status, "shot").kind, "written");
    const beat = () => currentDocument().rows[0];
    await until(() => beat().status === "shot");
    const messages = [];
    for (const method of ["show", "showAction"]) t.mock.method(notices, method, message => messages.push(message));
    t.mock.method(pictures, "isDurable", () => true);
    const pending = Promise.withResolvers(), fresh = Promise.withResolvers();
    const persist = t.mock.method(pictures, "persist", () => pending.promise);
    await act();
    await until(() => persist.mock.callCount() === 1);
    const { update } = prepareNativeHistoryRestore(native.encodeState(), marker);
    assert.ok(update);
    assert.equal(applyNativePeerUpdate(native, update), true);
    native.clearUndoAfterRestore(() => collaboration.noteRestore(9));
    await until(() => beat().status === "todo" && collaboration.snapshot().restoredSequence === 9);
    if (banner === "dismissed") collaboration.dismissRestore();
    pending.resolve([]);
    await settle();
    assert.equal(beat().imageAnnotation, undefined);
    assert.equal(beat().imageRef.sha256, row.imageRef.sha256);
    assert.equal(find("#annotate-modal").hidden, true);
    assert.deepEqual(messages, ["The annotations were not saved because the script changed."]);
    const peer = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
    t.after(peer.close);
    assert.equal(peer.document().rows[0].imageAnnotation, undefined);
    persist.mock.mockImplementation(() => fresh.promise);
    await act();
    await until(() => persist.mock.callCount() === 2);
    assert.equal(peer.commands.setField(status, "shot").kind, "written");
    assert.equal(applyNativePeerUpdate(native, peer.encodeState()), true);
    await until(() => beat().status === "shot");
    collaboration.setLocalPending(true);
    fresh.resolve([]);
    await until(() => beat().imageAnnotation?.marks.length === 1);
    assert.equal(beat().status, "shot");
    assert.equal(messages.at(-1), "Picture annotated");
    assert.deepEqual(fixture.errors, []);
  });
}

for (const route of ["annotation", "thumbnail"]) {
  for (const backend of ["failed", "memory-only"]) test(`native ${route} leaves no reference with a ${backend} store`, async t => {
    const { row, act } = galleryAction(t, route);
    const show = await enter(t, [], [row]);
    setBackend(createMemoryBackend());
    t.after(() => setBackend(null));
    const persist = backend === "failed" ? t.mock.method(pictures, "persist", async shas => shas) : t.mock.method(pictures, "persist");
    const before = hook.read();
    await act();
    await until(() => show.mock.calls.some(call => /Could not (save the annotated picture|get this video)/.test(call.arguments[0])));
    assert.equal(persist.mock.callCount(), 1);
    assert.deepEqual(hook.read(), before);
    assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
  });

  test(`native ${route} recovered after failed cleanup reloads from durable storage`, async t => {
    const { row, act } = galleryAction(t, route);
    const { fixture, native } = await enterWithNative(t, [row]);
    const backend = createMemoryBackend();
    const pending = Promise.withResolvers(), release = Promise.withResolvers();
    setBackend({ ...backend, persistent: true, put: async (...args) => {
      pending.resolve();
      await release.promise;
      return backend.put(...args);
    } });
    t.after(() => { release.resolve(); setBackend(null); });
    await act();
    await pending.promise;
    await settle();
    const slot = rowSlots(currentDocument().rows[0])[0];
    assert.equal(slot.ref?.sha256, row.imageRef?.sha256);
    assert.equal(slot.annotation, null);
    const failure = new Error("Interrupted gallery cleanup");
    native.ydoc.once("afterTransactionCleanup", () => { throw failure; });
    release.resolve();
    await until(() => !sharedSession());
    await assertRecoveredPicture(fixture, failure);
  });
}

for (const backend of ["failed", "memory-only"]) test(`a ${backend} picture store leaves no reference`, async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  const persist = t.mock.method(pictures, "persist", async shas => backend === "failed" ? shas : []);
  t.mock.method(pictures, "isDurable", () => backend === "failed");
  const before = hook.read();
  await nativeEditorRecords().addPictures("r1", [file()]);
  assert.equal(persist.mock.callCount(), 1);
  assert.match(show.mock.calls.at(-1).arguments[0], /Could not store the picture/);
  assert.deepEqual(hook.read(), before);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("a new picture for a full shared beat is refused on both copies with the beat-full warning", async t => {
  const many = i => ({ sha256: (i + 1).toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
  const show = await enter(t, [], [{ id: "r1", visualText: "Look", imageRef: many(0),
    moreImages: Array.from({ length: 60 }, (_, i) => ({ imageRef: many(i + 1) })) }]);
  fakeImageDecoder(t);
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async () => []);
  await nativeEditorRecords().addPictures("r1", [file()]);
  for (const copy of Object.values(hook.read())) assert.equal(rowSlots(copy.rows[0]).length, 61);
  assert.deepEqual(show.mock.calls.map(call => call.arguments),
    [["Beat A.1 is full. A beat can hold 61 pictures and videos.", "warn"]]);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

async function startReplacement(t) {
  const show = await enter(t, [], [{ id: "r1", visualText: "Look", imageRef: ref("a"), imageName: "red.png" }]);
  const action = t.mock.method(notices, "showAction", () => {});
  fakeImageDecoder(t);
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async () => []);
  const input = find("#file-input");
  const choose = t.mock.method(input, "click", () => {});
  find('#rows [data-action="image-replace"]').click();
  assert.equal(choose.mock.callCount(), 1);
  return async () => {
    Object.defineProperty(input, "files", { value: [file()], configurable: true });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await until(() => messages(show, action).length > 0);
    return messages(show, action);
  };
}

test("Replace leaves both pictures intact when a peer moves the cover while the chooser is open", async t => {
  const pick = await startReplacement(t);
  const moved = { imageRef: ref("b"), imageName: "green.png", moreImages: [{ imageRef: ref("a"), name: "red.png" }] };
  assert.equal(hook.nativePeer.field({ kind: "gallery", id: "r1" }, moved).kind, "written");
  await until(() => Object.values(hook.read()).every(copy => copy.rows[0].imageName === "green.png"));
  const before = hook.read();
  const result = await pick();
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(result, ["The gallery changed while you were choosing a picture. Nothing was replaced."]);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("Replace updates the selected picture on both copies when the cover is unchanged", async t => {
  const pick = await startReplacement(t);
  assert.deepEqual(await pick(), ["Picture replaced in beat A.1"]);
  for (const copy of Object.values(hook.read())) {
    assert.deepEqual(rowSlots(copy.rows[0]).map(slot => slot.name), ["picture.png"]);
    assert.notEqual(copy.rows[0].imageRef.sha256, ref("a").sha256);
  }
});

test("an asynchronous picture replacement refuses a slot changed by a peer while storing bytes", async t => {
  const show = await enter(t, [], [{ id: "r1", visualText: "Look", imageRef: ref("a") }]);
  fakeImageDecoder(t);
  const waiting = Promise.withResolvers(), stored = Promise.withResolvers();
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", () => { waiting.resolve(); return stored.promise; });
  const write = nativeEditorRecords().addPictures("r1", [file()], 0);
  await waiting.promise;
  assert.equal(hook.nativePeer.field({ kind: "gallery", id: "r1" }, { imageRef: ref("b") }).kind, "written");
  stored.resolve([]);
  await write;
  assert.match(show.mock.calls.at(-1).arguments[0], /finished loading after the script changed/);
  assert.equal(hook.read().app.rows[0].imageRef.sha256, ref("b").sha256);
  assert.equal(hook.read().peer.rows[0].imageRef.sha256, ref("b").sha256);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

async function holdBeatPicture(t) {
  const show = await enter(t);
  fakeImageDecoder(t);
  const stored = Promise.withResolvers();
  t.after(() => stored.resolve([]));
  t.mock.method(pictures, "isDurable", () => true);
  const persist = t.mock.method(pictures, "persist", () => stored.promise);
  return { show, stored, persist };
}

for (const gesture of ["paste", "drop", "replace"]) {
  test(`a shared restore stops a pending beat picture ${gesture} even after dismissal`, async t => {
    const { show, stored, persist } = await holdBeatPicture(t);
    const before = hook.read();
    if (gesture === "replace") void nativeEditorRecords().addPictures("r2", [file()], 0);
    else assert.equal(transfer(gesture, gesture === "paste" ? cell("audioText") : visual(), [file()]).defaultPrevented, true);
    await until(() => persist.mock.callCount() === 1);
    collaborationState().noteRestore(7);
    collaborationState().dismissRestore();
    stored.resolve([]);
    await settle();
    assert.deepEqual(hook.read(), before);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [
      ["The picture finished loading after the script changed, so it was not added.", "warn"]
    ]);
    assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
  });
}

test("a fresh beat picture paste after restore survives dismissal and peer typing", async t => {
  const { show, stored, persist } = await holdBeatPicture(t);
  collaborationState().noteRestore(7);
  assert.equal(transfer("paste", cell("audioText"), [file()]).defaultPrevented, true);
  await until(() => persist.mock.callCount() === 1);
  collaborationState().dismissRestore();
  assert.equal(hook.nativePeer.type("r1", 0, "Peer ").kind, "written");
  await until(() => hook.read().app.rows[0].audioText === "Peer Hello");
  stored.resolve([]);
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 1);
  for (const copy of Object.values(hook.read())) {
    assert.equal(copy.rows[0].audioText, "Peer Hello");
    assert.deepEqual(rowSlots(copy.rows[0]).map(slot => slot.name), ["picture.png"]);
  }
  assert.equal(show.mock.callCount(), 0);
});

test("two pastes of the same picture before publication add it once without a refusal notice", async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  const stored = Promise.withResolvers();
  t.mock.method(pictures, "isDurable", () => true);
  const persist = t.mock.method(pictures, "persist", () => stored.promise);
  const target = cell("visualText"), picture = file();
  const action = t.mock.method(notices, "showAction", () => {});
  for (let repeat = 0; repeat < 2; repeat++) assert.equal(transfer("paste", target, [picture]).defaultPrevented, true);
  await until(() => persist.mock.callCount() === 2);
  stored.resolve([]);
  await settle();
  for (const copy of Object.values(hook.read())) {
    assert.deepEqual(rowSlots(copy.rows[0]).map(slot => slot.name), ["picture.png"]);
  }
  assert.equal(show.mock.callCount(), 0);
  assert.deepEqual(action.mock.calls.map(call => call.arguments.slice(0, 3)), [["Picture added to beat A.1", "ok", "Undo"]]);
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("posting after peer beat removal keeps the comment draft available to copy", async t => {
  const show = await enter(t);
  const cancel = t.mock.method(nativeEditorRecords().comments, "cancel");
  openPanel();
  commentToolbar();
  assert.equal(find("#comment-modal").hidden, false);
  const body = find("#comment-body-editable");
  assert.equal(hook.nativePeer.removeBeat("r1").kind, "written");
  await Promise.resolve();
  body.textContent = "Unposted comment";
  find("#comment-post").click();
  assert.equal(find(".typed-unsaved-text")?.value, "Unposted comment");
  assert.equal(hook.read().app.comments.length, 0);
  assert.equal(cancel.mock.callCount(), 1);
  assert.match(show.mock.calls.at(-1).arguments[0], /your comment was not saved/);
});

test("peer thread removal produces no draft or notice for an untouched body editor", async t => {
  const show = await enter(t, [{ id: "thread", rowId: "r1", field: "audioText", author: getEditorName(), body: "Original" }]);
  openPanel();
  find('[data-action="edit-comment-body"]').click();
  assert.equal(find(".comment-body-editor").textContent, "Original");
  assert.equal(hook.nativePeer.removeComment("thread").kind, "written");
  await Promise.resolve();
  assert.equal(find(".comment-body-editor"), null);
  assert.equal(find(".typed-unsaved-text"), null);
  assert.equal(show.mock.callCount(), 0);
});

test("saving an unchanged comment body adds no update or notice", async t => {
  const show = await enter(t, [{ id: "thread", rowId: "r1", field: "audioText", author: getEditorName(), body: "Original" }]);
  openPanel();
  const before = hook.read();
  find('[data-action="edit-comment-body"]').click();
  find('[data-action="save-comment-body"]').click();
  await Promise.resolve();
  assert.deepEqual(hook.read(), before);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
  assert.equal(show.mock.callCount(), 0);
});

test("shared redraws keep a body edit and only Save submits it", async t => {
  const thread = (id, body) => ({ id, rowId: "r1", field: "audioText", author: getEditorName(), body });
  await enter(t, [thread("thread", "Original"), thread("first", "First"), thread("second", "Second")]);
  openPanel();
  const writes = nativeEditorRecords().comments, save = writes.body;
  let holding = true;
  const write = t.mock.method(writes, "body", (...args) => holding ? { changed: false, held: true } : save(...args));
  const body = () => find('[data-id="thread"] .comment-body-editor');
  const button = action => find('[data-id="thread"] [data-action="' + action + '"]');
  button("edit-comment-body").click();
  const typed = body();
  typed.textContent = "Keep my edit";
  typed.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(typed.hasAttribute("data-unsaved"), true);

  const redraw = async id => {
    const before = find('[data-id="thread"]');
    assert.equal(hook.nativePeer.removeComment(id).kind, "written");
    await Promise.resolve();
    assert.notEqual(find('[data-id="thread"]'), before);
    assert.equal(body().textContent, "Keep my edit");
    assert.equal(body().hasAttribute("data-unsaved"), true);
    for (const copy of [hook.read().app, hook.read().peer]) {
      assert.equal(copy.comments.find(comment => comment.id === "thread").body, "Original");
    }
  };
  await redraw("first");
  assert.equal(write.mock.callCount(), 0);
  button("save-comment-body").click();
  assert.deepEqual(write.mock.calls.map(call => call.arguments), [["thread", undefined, "Keep my edit"]]);
  holding = false;
  await redraw("second");
  assert.equal(write.mock.callCount(), 1);

  button("save-comment-body").click();
  await Promise.resolve();
  assert.deepEqual(write.mock.calls.map(call => call.arguments), [
    ["thread", undefined, "Keep my edit"], ["thread", undefined, "Keep my edit"]
  ]);
  assert.equal(body(), null);
  assert.equal(find('[data-id="thread"] .comment-body').textContent, "Keep my edit");
  for (const copy of [hook.read().app, hook.read().peer]) {
    assert.equal(copy.comments.find(comment => comment.id === "thread").body, "Keep my edit");
  }
});

for (const reply of [false, true]) test(`peer thread removal keeps an unsaved ${reply ? "reply" : "comment"} body edit`, async t => {
  const show = await enter(t, [{ id: "thread", rowId: "r1", field: "audioText", author: getEditorName(), body: "Original",
    replies: [{ id: "reply", author: getEditorName(), body: "Original reply" }] }]);
  openPanel();
  find('[data-action="edit-comment-body"]' + (reply ? "[data-reply]" : ":not([data-reply])")).click();
  const editor = find(".comment-body-editor");
  editor.textContent = "Unposted body edit";
  editor.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(hook.nativePeer.removeComment("thread").kind, "written");
  await Promise.resolve();
  assert.equal(find(".comment-body-editor"), null);
  assert.equal(find(".typed-unsaved-text")?.value, "Unposted body edit");
  assert.match(show.mock.calls.at(-1).arguments[0], /your edit was not saved/);
});

for (const removal of ["join", "removeBeat"]) test(`stale controls refuse a beat lost to peer ${removal}`, async t => {
  const show = await enter(t);
  const cycle = find('#rows [data-action="cycle-status"][data-id="r2"]');
  const gallery = nativeEditorRecords().gallery;
  const lost = removal === "join" ? hook.nativePeer.join("r2", "r1") : hook.nativePeer.removeBeat("r2");
  assert.equal(lost.kind, "written");
  const expected = hook.read().peer.rows;
  assert.ok(cycle.isConnected);
  assert.equal(setBeatLength("r2", 19), false);
  assert.equal(setBeatLength("r2", null), false);
  cycle.click();
  setBeatFilmed("r2", false);
  const edit = t.mock.fn(() => true);
  assert.deepEqual(gallery("r2", "Gallery edited", edit), { changed: false, held: true });
  assert.equal(edit.mock.callCount(), 0);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), Array.from({ length: 5 }, () => ["That beat no longer exists.", "warn"]));
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
  await Promise.resolve();
  assert.deepEqual(hook.read().app.rows.map(nativeGalleryOf), expected.map(nativeGalleryOf));
  assert.deepEqual(hook.read().app.rows.map(row => [row.id, row.status, row.lengthSeconds]),
    expected.map(row => [row.id, row.status, row.lengthSeconds]));
});

for (const field of ["audioText", "visualText"]) for (const html of ["", "<img src='cid:picture'>"]) {
  test("pasting just a picture into Split " + field + " leaves selected words alone, HTML " + !!html, async t => {
    const show = await enter(t);
    fakeImageDecoder(t);
    const persist = t.mock.method(pictures, "persist", async () => []);
    t.mock.method(pictures, "isDurable", () => true);
    const target = cell(field);
    target.focus();
    setCellSelection(target, 1, 3);
    const before = hook.read().app.rows[0];
    assert.equal(transfer("paste", target, [file()], html).defaultPrevented, true);
    await until(() => hook.read().peer.rows[0].imageRef);
    assert.equal(persist.mock.callCount(), 1);
    const pasted = hook.read().app;
    assert.deepEqual(hook.read().peer, pasted);
    assert.equal(pasted.rows[0].imageName, "picture.png");
    assert.equal(pasted.rows[0].audioText, before.audioText);
    assert.equal(pasted.rows[0].visualText, before.visualText);
    assert.equal(document.activeElement, cell(field));
    assert.deepEqual(cellSelection(cell(field)), { from: 1, to: 3 });
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(() => !hook.read().peer.rows[0].imageRef);
    assert.equal(hook.read().app.rows[0][field], before[field]);
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.equal(hook.nativePeer.step("redo").kind, "written");
    await until(() => hook.read().peer.rows[0].imageRef);
    assert.deepEqual(hook.read().peer, pasted);
    assert.deepEqual(hook.read().app, pasted);
    assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] !== "ok"), []);
  });
}

for (const field of ["audioText", "visualText"]) test("picture-only paste appends after both joined albums in " + field, async t => {
  const show = await enter(t, [], [
    { id: "r1", audioText: "Hello", visualText: "Look", imageRef: ref("a") },
    { id: "r2", audioText: "there", visualText: "here", imageRef: ref("b") }
  ]);
  assert.equal(hook.nativePeer.join("r2", "r1", " ").kind, "written");
  await until(() => hook.read().app.rows.length === 1);
  fakeImageDecoder(t);
  t.mock.method(pictures, "persist", async () => []);
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell(field);
  target.focus();
  setCellSelection(target, 2, 7);
  const before = hook.read().app.rows[0];
  assert.equal(transfer("paste", target, [file()]).defaultPrevented, true);
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 3);
  const pasted = hook.read().app;
  assert.deepEqual(hook.read().peer, pasted);
  assert.deepEqual(rowSlots(pasted.rows[0]).slice(0, 2), rowSlots(before));
  assert.equal(rowSlots(pasted.rows[0])[2].name, "picture.png");
  assert.equal(pasted.rows[0].audioText, before.audioText);
  assert.equal(pasted.rows[0].visualText, before.visualText);
  assert.equal(document.activeElement, cell(field));
  assert.deepEqual(cellSelection(cell(field)), { from: 2, to: 7 });
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 2);
  assert.deepEqual(rowSlots(hook.read().app.rows[0]), rowSlots(before));
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(hook.nativePeer.step("redo").kind, "written");
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 3);
  assert.deepEqual(hook.read().peer, pasted);
  assert.deepEqual(hook.read().app, pasted);
  assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] !== "ok"), []);
});

for (const field of ["audioText", "visualText"]) for (const image of ["", "<img src='cid:desk'>"]) {
  test("captioned picture paste replaces the " + field + " selection in one Undo, HTML image " + !!image, async t => {
    const show = await enter(t);
    fakeImageDecoder(t);
    const persist = t.mock.method(pictures, "persist", async () => []);
    t.mock.method(pictures, "isDurable", () => true);
    const target = cell(field);
    target.focus();
    setCellSelection(target, 1, 3);
    const before = hook.read().app.rows[0][field];
    assert.equal(transfer("paste", target, [file()], image + "<strong>Desk</strong>").defaultPrevented, true);
    await until(() => hook.read().peer.rows[0].imageRef);
    assert.equal(persist.mock.callCount(), 1);
    const pasted = hook.read().app;
    assert.deepEqual(hook.read().peer, pasted);
    assert.equal(rowSlots(pasted.rows[0]).length, 1);
    assert.equal(pasted.rows[0].imageName, "picture.png");
    assert.equal(pasted.rows[0][field], before.slice(0, 1) + "<strong>Desk</strong>" + before.slice(3));
    assert.deepEqual(cellSelection(cell(field)), { from: 5, to: 5 });
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(() => !hook.read().app.rows[0].imageRef);
    assert.equal(hook.read().app.rows[0][field], before);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(hook.nativePeer.step("redo").kind, "written");
    await until(() => hook.read().app.rows[0].imageRef);
    assert.deepEqual(hook.read().app, pasted);
    assert.deepEqual(hook.read().peer, pasted);
    assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] !== "ok"), []);
  });
}

for (const change of ["peer", "caret", "direction", "focus", "storage", "held"]) test("captioned picture paste refuses both parts after " + change, async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  const stored = Promise.withResolvers();
  t.after(() => stored.resolve([]));
  const persist = t.mock.method(pictures, "persist", () => stored.promise);
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 1, 3);
  transfer("paste", target, [file()], "<strong>Desk</strong>");
  await until(() => persist.mock.callCount() === 1);
  if (change === "peer") {
    assert.equal(hook.nativePeer.type("r1", 0, "Z").kind, "written");
    await until(() => hook.read().app.rows[0].audioText === "ZHello");
  }
  if (change === "caret") setCellSelection(target, 4);
  if (change === "direction") window.getSelection().setBaseAndExtent(target.firstChild, 3, target.firstChild, 1);
  if (change === "focus") cell("visualText").focus();
  const release = change === "held" ? sharedRecoverySession().hold("record-edit-held") : null;
  const before = hook.read();
  stored.resolve(change === "storage" ? persist.mock.calls[0].arguments[0] : []);
  try { await until(() => show.mock.calls.some(call => call.arguments[1] === "warn")); }
  finally { release?.(); }
  assert.deepEqual(hook.read(), before);
  if (change === "caret") assert.deepEqual(cellSelection(target), { from: 4, to: 4 });
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

for (const field of ["audioText", "visualText"]) for (const across of [true, false]) {
  test("captioned picture paste on joined " + field + ", crossing the join " + across, async t => {
    const show = await enter(t, [], [
      { id: "r1", audioText: "One", visualText: "One", imageRef: ref("a") },
      { id: "r2", audioText: "Two", visualText: "Two", imageRef: ref("b") },
      { id: "r3", audioText: "Next" }
    ]);
    assert.equal(hook.nativePeer.join("r2", "r1", " ").kind, "written");
    await until(() => hook.read().app.rows.length === 2);
    fakeImageDecoder(t);
    t.mock.method(pictures, "persist", async () => []);
    t.mock.method(pictures, "isDurable", () => true);
    const old = hook.read().app.rows[0];
    const target = cell(field), from = across ? 2 : 5;
    target.focus();
    setCellSelection(target, from, 6);
    transfer("paste", target, [file()], "<strong>Desk</strong>");
    await until(() => rowSlots(hook.read().peer.rows[0]).length === 3);
    const pasted = hook.read().app;
    assert.deepEqual(hook.read().peer, pasted);
    assert.equal(pasted.rows[0][field], (across ? "On" : field === "audioText" ? "One T" : "One<br>T") + "<strong>Desk</strong>o");
    assert.deepEqual(rowSlots(pasted.rows[0]).slice(0, 2), rowSlots(old));
    assert.equal(rowSlots(pasted.rows[0])[2].name, "picture.png");
    assert.deepEqual(cellSelection(cell(field)), { from: from + 4, to: from + 4 });
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(() => rowSlots(hook.read().app.rows[0]).length === 2);
    assert.equal(hook.read().app.rows[0][field], old[field]);
    assert.deepEqual(rowSlots(hook.read().app.rows[0]), rowSlots(old));
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(hook.nativePeer.step("redo").kind, "written");
    await until(() => rowSlots(hook.read().app.rows[0]).length === 3);
    assert.deepEqual(hook.read().app, pasted);
    assert.deepEqual(hook.read().peer, pasted);
    assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] !== "ok"), []);
  });
}

test("captioned picture paste accepts the original selection after returning to an unchanged beat", async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  const stored = Promise.withResolvers();
  t.after(() => stored.resolve([]));
  const persist = t.mock.method(pictures, "persist", () => stored.promise);
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 1, 3);
  transfer("paste", target, [file()], "<strong>Desk</strong>");
  await until(() => persist.mock.callCount() === 1);
  setCellSelection(target, 4);
  cell("visualText").focus();
  const release = sharedRecoverySession().hold("record-edit-held");
  try {
    target.focus();
    setCellSelection(target, 1, 3);
  } finally { release(); }
  stored.resolve([]);
  await until(() => hook.read().peer.rows[0].imageRef);
  assert.equal(hook.read().app.rows[0].audioText, "H<strong>Desk</strong>lo");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] !== "ok"), []);
});

test("captioned picture paste into a full beat explains the gallery limit without changing text", async t => {
  const moreImages = Array.from({ length: MAX_MORE }, (_, i) => ({
    imageRef: { ...ref("b"), sha256: i.toString(16).padStart(64, "0") }
  }));
  const show = await enter(t, [], [{ id: "r1", audioText: "Hello", imageRef: ref("a"), moreImages }]);
  fakeImageDecoder(t);
  t.mock.method(pictures, "persist", async () => []);
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 1, 3);
  const before = hook.read();
  transfer("paste", target, [file()], "<strong>Desk</strong>");
  await until(() => show.mock.callCount());
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [[galleryFullText("A.1", before.app.rows[0]), "warn"]]);
  assert.deepEqual(hook.read(), before);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

for (const caption of [false, true]) test("picture paste with a PDF from a joined beat, caption " + caption, async t => {
  const links = [{ name: "notes.pdf", size: 1 }];
  const show = await enter(t, [], [
    { id: "r1", audioText: "Hello", imageRef: ref("b") },
    { id: "r2", audioText: "there", imageRef: ref("a"), imageLinks: links }
  ], true);
  assert.equal(hook.nativePeer.join("r2", "r1", " ").kind, "written");
  await until(() => hook.read().app.rows.length === 1);
  fakeImageDecoder(t);
  t.mock.method(pictures, "persist", async () => []);
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 1, 3);
  const before = hook.read().app.rows[0];
  assert.deepEqual(before.imageLinks, links);
  transfer("paste", target, [file()], caption ? "<strong>Desk</strong>" : "");
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 3);
  const pasted = hook.read().app;
  assert.deepEqual(hook.read().peer, pasted);
  const slots = rowSlots(pasted.rows[0]);
  assert.deepEqual(slots.slice(0, 2), rowSlots(before));
  assert.equal(slots[2].name, "picture.png");
  assert.equal(pasted.rows[0].audioText, caption ? "H<strong>Desk</strong>lo there" : "Hello there");
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 2);
  assert.deepEqual(rowSlots(hook.read().app.rows[0]), rowSlots(before));
  assert.equal(hook.read().app.rows[0].audioText, "Hello there");
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(hook.nativePeer.step("redo").kind, "written");
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 3);
  assert.deepEqual(hook.read().peer, pasted);
  assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
  await until(() => hook.read().app.rows.length === 2);
  const [top, lower] = hook.read().app.rows;
  assert.deepEqual(top.imageRef, ref("b"));
  assert.equal(top.imageLinks, undefined);
  assert.deepEqual(lower.imageLinks, links);
  assert.deepEqual(lower.imageRef, ref("a"));
  assert.deepEqual(rowSlots(lower)[1], slots[2]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] !== "ok"), []);
});

for (const caption of ["", "<strong>Desk</strong>"]) test("missing clipboard image keeps the selection or inserts its caption: " + caption, async t => {
  const show = await enter(t);
  t.mock.method(pictures, "ensureBytes", async () => {});
  const target = cell("visualText");
  target.focus();
  setCellSelection(target, 1, 3);
  const html = caption + '<img class="comment-img" data-blob="' + "e".repeat(64) + '">';
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], types: ["text/html"], getData: type => type === "text/html" ? html : ""
  } });
  assert.equal(target.dispatchEvent(event), false);
  await until(() => show.mock.callCount());
  assert.match(show.mock.calls[0].arguments[0], /^A picture couldn't be added/);
  await until(() => hook.read().peer.rows[0].visualText === (caption ? "L" + caption + "k" : "Look"));
  for (const copy of Object.values(hook.read())) assert.equal(rowSlots(copy.rows[0]).length, 0);
});

for (const [field, start] of [["audioText", "Hello"], ["visualText", "Look"]]) {
  const richPaste = (target, html, plain) => {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files: [], types: ["text/html", "text/plain"], getData: type => type === "text/html" ? html : type === "text/plain" ? plain : ""
    } });
    return target.dispatchEvent(event);
  };
  const atEnd = () => { const target = cell(field); target.focus(); setCellSelection(target, start.length, start.length); return target; };
  const linkOnly = calls => calls.filter(call => /^A picture couldn't be added because only a link was copied/.test(call.arguments[0]));

  test("a linked web image in rich " + field + " paste is left out while its words reach both copies", async t => {
    const show = await enter(t);
    assert.equal(richPaste(atEnd(), '<p>Hello <img src="https://example.com/a.png"> world</p>', "Hello  world"), false);
    await until(() => hook.read().peer.rows[0][field] === start + "Hello  world");
    for (const copy of Object.values(hook.read())) {
      assert.equal(copy.rows[0][field], start + "Hello  world");
      assert.equal(rowSlots(copy.rows[0]).length, 0);
    }
    assert.deepEqual(show.mock.calls.map(call => call.arguments[1]), ["warn"]);
    assert.equal(linkOnly(show.mock.calls).length, 1);
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(() => hook.read().app.rows[0][field] === start);
  });

  test("a stored picture beside a linked web image in rich " + field + " paste keeps the picture and the words", async t => {
    const show = await enter(t);
    t.mock.method(notices, "showAction", () => {});
    t.mock.method(pictures, "persist", async () => []);
    t.mock.method(pictures, "isDurable", () => true);
    const html = '<strong>Desk</strong><img src="' + png + '"><img src="https://example.com/a.png"><img src="https://example.com/b.png">';
    assert.equal(richPaste(atEnd(), html, "Desk"), false);
    await until(() => rowSlots(hook.read().peer.rows[0]).length === 1);
    for (const copy of Object.values(hook.read())) {
      assert.equal(copy.rows[0][field], start + "<strong>Desk</strong>");
      assert.equal(rowSlots(copy.rows[0]).length, 1);
    }
    assert.equal(linkOnly(show.mock.calls).length, 1);
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(() => hook.read().peer.rows[0][field] === start);
    for (const copy of Object.values(hook.read())) assert.equal(rowSlots(copy.rows[0]).length, 0);
  });
}

test("a formatted caption, embedded image and video paste together in one shared Undo", async t => {
  await enter(t);
  const action = t.mock.method(notices, "showAction", () => {});
  t.mock.method(pictures, "persist", async () => []);
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell("visualText");
  target.focus();
  setCellSelection(target, 1, 3);
  const html = '<strong>Desk</strong><img src="' + png + '"><a class="video-embed-card" href="https://vimeo.com/76979871">Watch</a>';
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], types: ["text/html"], getData: type => type === "text/html" ? html : ""
  } });
  assert.equal(target.dispatchEvent(event), false);
  await until(() => action.mock.callCount());
  assert.deepEqual(action.mock.calls[0].arguments.slice(0, 3), ["Picture and video added to beat A.1", "ok", "Undo"]);
  for (const copy of Object.values(hook.read())) {
    assert.equal(copy.rows[0].visualText, "L<strong>Desk</strong>k");
    assert.equal(rowSlots(copy.rows[0]).length, 2);
  }
  action.mock.calls[0].arguments[3]();
  await until(() => hook.read().peer.rows[0].visualText === "Look");
  for (const copy of Object.values(hook.read())) assert.equal(rowSlots(copy.rows[0]).length, 0);
});

test("a captioned picture paste with an HTML image still refuses an unsupported video without replacing the selection", async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  t.mock.method(pictures, "persist", async () => []);
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 1, 3);
  const before = hook.read();
  const html = "<img src='cid:desk'><strong>Desk</strong><video src='https://example.test/desk.mp4'></video>";
  assert.equal(transfer("paste", target, [file()], html).defaultPrevented, true);
  await until(() => show.mock.callCount());
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [[unsupported, "warn"]]);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(cellSelection(target), { from: 1, to: 3 });
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("without a selection, HTML-only mixed paste refuses the caption and image together", async t => {
  const show = await enter(t);
  const readImage = t.mock.method(pictures, "internDataUrl", () => null);
  const before = hook.read();
  assert.equal(transfer("paste", cell("visualText"), [file()], "<p>Caption to paste</p>").defaultPrevented, true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [[unsupported, "warn"]]);
  assert.equal(readImage.mock.callCount(), 0);
  assert.deepEqual(hook.read(), before);
});

test("a consumed image drop clears the Visual highlight even if the write is refused", async t => {
  const show = await enter(t);
  fakeImageDecoder(t);
  const refused = Promise.withResolvers();
  show.mock.mockImplementation(message => { if (message === "Could not store the picture, so it was not added.") refused.resolve(); });
  t.mock.method(pictures, "persist", async shas => shas);
  const target = visual();
  const before = hook.read();
  transfer("dragover", target, [file()]);
  assert.equal(target.classList.contains("drag-over"), true);
  assert.equal(transfer("drop", target, [file()]).defaultPrevented, true);
  assert.equal(target.classList.contains("drag-over"), false);
  await refused.promise;
  assert.deepEqual(hook.read(), before);
});

const MINE = 'My <em>own</em> <span class="tag-anchor" data-tag-cat="cast" data-tag-name="Ann" contenteditable="false">Ann</span> version';
const conflictRows = [
  { id: "r1", audioText: 'He<strong>llo</strong> <span class="cmt-anchor" data-cmt="note">there</span>', visualText: "Look" },
  { id: "r2", audioText: "Second" }
];
const conflictCards = [
  { id: "note", rowId: "r1", field: "audioText", anchorId: "note", quotedText: "there", author: "Editor", body: "A note" },
  { id: "conflict", rowId: "r1", field: "audioText", kind: "conflict", conflictField: "Narration", author: "Editor", body: MINE },
  { id: "tconf", rowId: null, field: "title", kind: "conflict", conflictField: "Title", author: "Editor", body: "My title", titleValue: "My title" }
];
const useMine = id => find(`[data-action="restore-conflict"][data-id="${id}"]`);
const restored = doc => ({ title: doc.title, audio: doc.rows[0].audioText, comments: doc.comments.map(comment => comment.id) });
const conflictScript = (extra = []) => migrateRows(structuredClone({ schema: 2, title: "Native records", rows: conflictRows, comments: [...conflictCards, ...extra] }));
const agreed = () => JSON.stringify(hook.read().app) === JSON.stringify(hook.read().peer);

async function enterConflicts(t, extra = []) {
  adoptReplacement(conflictScript(extra));
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
  openPanel();
  assert.match(hook.read().app.rows[0].audioText, /data-cmt="note"/);
  return show;
}

test("Use my version in a shared script writes what standalone writes, for everyone, and Undo takes it back one card at a time", async t => {
  adoptReplacement(conflictScript());
  openPanel();
  useMine("conflict").click();
  useMine("tconf").click();
  const solo = restored(currentDocument());
  assert.deepEqual(solo, { title: "My title", audio: MINE, comments: ["note"] });

  const show = await enterConflicts(t);
  const before = restored(hook.read().app);
  assert.equal(useMine("conflict").disabled, false);
  useMine("conflict").click();
  await until(() => restored(hook.read().peer).audio === MINE);
  useMine("tconf").click();
  await until(() => restored(hook.read().peer).title === "My title");
  await until(agreed);
  assert.deepEqual(restored(hook.read().app), solo);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [
    ["Restored your version of Narration", "ok"], ["Restored your version of the title", "ok"]
  ]);
  assert.equal(find('[data-action="restore-conflict"]'), null);

  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await until(() => restored(hook.read().peer).title === before.title);
  assert.deepEqual(restored(hook.read().app), { ...solo, title: before.title, comments: ["note", "tconf"] });
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await until(() => restored(hook.read().peer).audio === before.audio);
  assert.deepEqual(restored(hook.read().app), before);
  assert.equal(hook.nativePeer.step("redo").kind, "written");
  await until(() => restored(hook.read().peer).audio === MINE);
  await until(agreed);
});

test("Use my version keeps a co-writer's letters typed in the same cell at the same moment", async t => {
  const show = await enterConflicts(t);
  hook.nativePeer.hold("updates");
  assert.equal(hook.nativePeer.type("r1", 2, "XYZ").kind, "written");
  useMine("conflict").click();
  await until(() => hook.read().app.rows[0].audioText === MINE);
  assert.doesNotMatch(hook.read().peer.rows[0].audioText, /My/);
  hook.nativePeer.release("forward");
  await until(agreed);
  const audio = hook.read().app.rows[0].audioText;
  assert.match(audio, /XYZ/);
  assert.equal(audio.replace("XYZ", ""), MINE);
  assert.deepEqual(restored(hook.read().app).comments, ["note", "tconf"]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Restored your version of Narration", "ok"]]);
});

test("Use my version refuses a cell that changed after it was shown, and a picture card stays unavailable", async t => {
  const picture = { id: "pconf", rowId: "r2", field: "visualImage", kind: "conflict", conflictField: "Visual image", author: "Editor",
    body: "", imageValue: null, emptyValue: true };
  const show = await enterConflicts(t, [picture]);
  const shown = documentReader.current();
  assert.equal(hook.nativePeer.type("r1", 0, "Q").kind, "written");
  await until(() => hook.read().app.rows[0].audioText.startsWith("Q"));
  const after = hook.read();
  t.mock.method(documentReader, "current", () => shown);
  useMine("conflict").click();
  assert.deepEqual(hook.read(), after);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This line changed. Try replacing again.", "warn"]]);
  assert.equal(useMine("pconf").disabled, true);
});

test("Use my version takes a co-writer's letters the page already shows and refuses ones it does not show yet", async t => {
  for (const shown of [false, true]) {
    const show = await enterConflicts(t);
    assert.equal(hook.nativePeer.type("r1", 1, "XYZ").kind, "written");
    if (shown) await until(() => cell("audioText").textContent.startsWith("HXYZ") && hook.read().app.rows[0].audioText.startsWith("HXYZ"));
    else assert.doesNotMatch(cell("audioText").textContent, /XYZ/);
    restoreConflictValue("conflict");
    await until(agreed);
    if (shown) {
      assert.equal(hook.read().app.rows[0].audioText, MINE);
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Restored your version of Narration", "ok"]]);
    } else {
      assert.match(hook.read().app.rows[0].audioText, /^HXYZe/);
      assert.ok(restored(hook.read().app).comments.includes("conflict"));
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This line changed. Try replacing again.", "warn"]]);
    }
    hook.leave();
  }
});

const shownRow = doc => doc.rows.map(({ id, audioText, visualText }) => ({ id, audioText, visualText }));
function production(doc) {
  const names = new Map(doc.people.map(person => [person.id, person.name]));
  return {
    tags: doc.productionTags.map(tag => ({ cat: tag.cat, name: tag.name, owner: names.get(tag.owner) ?? tag.owner, status: tag.status, notes: tag.notes }))
      .sort((a, b) => (a.cat + a.name).localeCompare(b.cat + b.name)),
    people: doc.people.map(person => person.name).sort()
  };
}
const outcome = doc => ({ rows: shownRow(doc), comments: doc.comments.map(comment => comment.id), ...production(doc) });

async function restoreAlone(doc, id) {
  adoptReplacement(structuredClone(doc));
  restoreConflictValue(id);
  await settle();
  return outcome(currentDocument());
}

test("Use my version on a joined row replaces the whole shown cell as standalone does, for rows of two and three beats and a card on any beat", async t => {
  t.after(() => { if (sharedSession()) hook.leave(); });
  for (const members of [2, 3]) for (const field of ["audioText", "visualText"]) for (const card of ["r1", "r2"]) {
    const show = t.mock.method(notices, "show", () => {});
    adoptReplacement(migrateRows(structuredClone({ schema: 2, title: "Joined", rows: [
      { id: "r1", audioText: "Upper", visualText: "UpperVisual" }, { id: "r2", audioText: "Middle", visualText: "MiddleVisual" },
      { id: "r3", audioText: "Lower", visualText: "LowerVisual" }, { id: "r4", audioText: "Next", visualText: "" }
    ], comments: [{ id: "c", rowId: card, field, kind: "conflict", conflictField: "Field", author: "Editor", body: "My <em>own</em> version" }] })));
    assert.deepEqual(await hook.enterFrom(legacyNativeState()), { ok: true });
    assert.equal(hook.nativePeer.join("r2", "r1").kind, "written");
    if (members === 3) assert.equal(hook.nativePeer.join("r3", "r2").kind, "written");
    await until(() => agreed() && hook.read().app.rows.length === 5 - members);
    const joined = structuredClone(hook.read().app);
    restoreConflictValue("c");
    await until(agreed);
    const shared = outcome(hook.read().app), notes = show.mock.calls.map(call => call.arguments);
    if (card === "r1") {
      assert.equal(hook.nativePeer.step("undo").kind, "written");
      await until(agreed);
      assert.deepEqual(outcome(hook.read().app), outcome(joined));
    }
    hook.leave();
    show.mock.restore();
    const soloShow = t.mock.method(notices, "show", () => {});
    assert.deepEqual(shared, await restoreAlone(joined, "c"), `${members} beats, ${field}, card on ${card}`);
    assert.deepEqual(notes, soloShow.mock.calls.map(call => call.arguments));
    soloShow.mock.restore();
  }
});

test("Use my version in Visual restores the text and leaves tag owners and people as they were, where standalone sets them", async t => {
  const who = name => `<span class="who-anchor" data-who="${name}" contenteditable="false">@${name}</span>`;
  const tag = name => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="${name}" contenteditable="false">${name}</span>`;
  const cases = [
    ["an existing person before a new tag", "Before", `${who("Ann")} ${tag("Mug")}`, true],
    ["a new person before a known tag", tag("Cup"), `${who("Bo")} ${tag("Cup")}`, true],
    ["a pairing taken away", `${who("Ann")} ${tag("Cup")}`, "Plain words", false],
    ["a pairing moved to another person", `${who("Ann")} ${tag("Cup")}`, `${who("Cy")} ${tag("Cup")} and ${who("Ann")}`, true]
  ];
  t.after(() => { if (sharedSession()) hook.leave(); });
  for (const [name, before, mine, soloChanges] of cases) {
    const seed = migrateRows(structuredClone({ schema: 2, title: "Owners", people: [{ name: "Ann" }],
      rows: [{ id: "r1", audioText: "Words", visualText: before }, { id: "r2", audioText: "Next", visualText: "" }],
      comments: [{ id: "c", rowId: "r1", field: "visualText", kind: "conflict", conflictField: "Visual", author: "Editor", body: mine }] }));
    const show = t.mock.method(notices, "show", () => {});
    const solo = await restoreAlone(seed, "c");
    adoptReplacement(structuredClone(seed));
    assert.deepEqual(await hook.enter(), { ok: true });
    const entered = outcome(hook.read().app);
    assert.equal(JSON.stringify({ tags: solo.tags, people: solo.people }) !== JSON.stringify({ tags: entered.tags, people: entered.people }), soloChanges, name);
    restoreConflictValue("c");
    await until(() => agreed() && !hook.read().app.comments.length);
    for (const copy of [hook.read().app, hook.read().peer]) {
      const shared = outcome(copy);
      assert.deepEqual(shared.rows, solo.rows, name);
      assert.deepEqual(shared.people, entered.people, name);
      assert.deepEqual(shared.tags.filter(tag => entered.tags.some(kept => kept.name === tag.name)), entered.tags, name);
      assert.ok(shared.tags.every(tag => entered.tags.some(kept => kept.name === tag.name) || !tag.owner), name);
    }
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(agreed);
    assert.deepEqual(outcome(hook.read().app), entered, name);
    hook.leave();
    show.mock.restore();
  }
});

test("the gallery skips a planner that declines its draft change", async t => {
  const show = await enter(t);
  const before = hook.read();
  assert.deepEqual(nativeEditorRecords().gallery("r1", "Gallery edited", row => {
    row.imageRef = ref("a");
    return false;
  }), { changed: false, held: false });
  await Promise.resolve();
  assert.deepEqual(hook.read(), before);
  assert.equal(show.mock.callCount(), 0);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

for (const guard of ["empty", "unpainted", "stale"]) test(`comment capture rejects a selection that is ${guard}`, async t => {
  const show = await enter(t);
  if (guard === "unpainted") {
    const row = cell("audioText").closest(".row");
    row.replaceWith(row.cloneNode(true));
  }
  if (guard === "stale") assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
  commentToolbar(0, guard === "empty" ? 0 : 5);
  assert.equal(find("#comment-modal").hidden, true);
  const message = { empty: "Select some text inside one cell, then add a comment.",
    unpainted: "Could not anchor a comment to that selection.", stale: unsupported }[guard];
  assert.deepEqual(show.mock.calls.map(call => call.arguments[0]), [message]);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("cancelling an anchor makes its captured selection unusable for a later post", async t => {
  await enter(t);
  const records = nativeEditorRecords();
  assert.equal(records.anchor("pending", "r1", "audioText", 0, 5, "Hello"), true);
  records.comments.cancel("pending");
  const outcome = records.comments.add({ id: "pending", rowId: "r1", field: "audioText", body: "Do not post",
    quotedText: "Hello", createdAt: new Date(0).toISOString() });
  assert.deepEqual(outcome, { changed: false, held: true });
  await Promise.resolve();
  assert.equal(hook.read().app.comments.length, 0);
  assert.equal(hook.read().peer.comments.length, 0);
});

test("saving an empty body edit keeps the editor open and leaves the saved body alone", async t => {
  const show = await enter(t, [{ id: "thread", rowId: "r1", field: "audioText", author: getEditorName(), body: "Original" }]);
  openPanel();
  find('[data-action="edit-comment-body"]').click();
  find(".comment-body-editor").textContent = " ";
  find('[data-action="save-comment-body"]').click();
  await Promise.resolve();
  assert.equal(find(".comment-body-editor").textContent, " ");
  assert.equal(hook.read().app.comments[0].body, "Original");
  assert.equal(hook.read().peer.comments[0].body, "Original");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Write a comment before posting.", "warn"]]);
});

test("registry commands wait for active composition and leave its draft in the editor", async t => {
  const show = await enter(t);
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 2);
  target.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true }));
  target.dispatchEvent(new window.CompositionEvent("compositionupdate", { bubbles: true, data: "x" }));
  const registry = nativeEditorRecords().registry;
  assert.deepEqual(registry.addPerson("Cam"), { run: { changed: false, held: true }, id: "" });
  assert.deepEqual(hook.read().app.people, []);
  assert.deepEqual(hook.read().peer.people, []);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["An edit is still in progress. Finish it before trying again.", "warn"]]);
  target.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "x" }));
  await Promise.resolve();
  assert.equal(hook.read().app.rows[0].audioText, "Hexllo");
  assert.equal(registry.addPerson("Cam").run.changed, true);
});

test("an interrupted registry write lands the committed bytes in the recovered copy", async t => {
  const { fixture, native } = await enterWithNative(t);
  const show = t.mock.method(notices, "show", () => {});
  const failure = new Error("interrupted registry cleanup");
  native.ydoc.once("afterTransactionCleanup", () => { throw failure; });
  assert.deepEqual(nativeEditorRecords().registry.addShot("Wide"), { run: { changed: false, held: true }, id: "" });
  await Promise.resolve();
  assert.equal(sharedSession(), false);
  assert.deepEqual(currentDocument().brollShots.map(shot => shot.name), ["Wide"]);
  assert.deepEqual(fixture.errors, [failure]);
  assert.match(String(show.mock.calls.at(-1)?.arguments[0]), /shared session stopped/);
});

const good = name => new window.File(["sample " + name], name, { type: "image/png" });
const damaged = name => new window.File(["damaged"], name, { type: "image/png" });

function decodeAllButDamaged(t) {
  fakeImageDecoder(t);
  const data = [png, originalPicture];
  let next = 0;
  const Working = globalThis.Image;
  globalThis.Image = class extends Working {
    set src(value) {
      if (value.endsWith(Buffer.from("damaged").toString("base64"))) queueMicrotask(() => this.onerror());
      else super.src = value;
    }
  };
  t.mock.method(window.HTMLCanvasElement.prototype, "toDataURL", () => data[next++ % data.length]);
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async () => []);
}

const messages = (show, action) => [...show.mock.calls, ...action.mock.calls].map(call => call.arguments[0]);

for (const shared of [false, true]) {
  test(`a ${shared ? "shared" : "solo"} drop warns when its stored picture is already on the beat`, async t => {
    const known = pictures.internDataUrl(png);
    const rows = [{ id: "r1", audioText: "Hello", visualText: "Look", imageRef: known }];
    const show = shared ? await enter(t, [], rows) : t.mock.method(notices, "show", () => {});
    if (!shared) openSolo(t, { title: "Solo pictures", rows }, { format4: true });
    decodeAllButDamaged(t);
    pictures.persist.mock.mockImplementation(async shas => shas.filter(sha => sha !== known.sha256));
    const action = t.mock.method(notices, "showAction", () => {});
    transfer("drop", visual(), [good("one.png"), good("two.png")]);
    await until(() => messages(show, action).length > 0);
    assert.deepEqual(messages(show, action), ["Could not store the picture, so it was not added."]);
    assert.deepEqual(rowSlots(currentDocument().rows[0]).map(slot => slot.ref.sha256), [known.sha256]);
  });

  for (const type of ["drop", "paste"]) test(`a ${shared ? "shared" : "solo"} ${type} adds the picture whose bytes fit in storage`, async t => {
    const show = shared ? await enter(t) : t.mock.method(notices, "show", () => {});
    if (!shared) openSolo(t, { title: "Solo pictures", rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }] }, { format4: true });
    decodeAllButDamaged(t);
    pictures.persist.mock.mockImplementation(async shas => shas.slice(1));
    const action = t.mock.method(notices, "showAction", () => {});
    transfer(type, visual(), [good("one.png"), good("two.png")]);
    await until(() => messages(show, action).length > 0);
    assert.deepEqual(rowSlots(currentDocument().rows[0]).map(slot => slot.name), ["one.png"]);
    if (shared) assert.deepEqual(rowSlots(hook.read().peer.rows[0]).map(slot => slot.name), ["one.png"]);
    assert.match(messages(show, action).join(" "), /Could not store the picture, so it was not added/);
  });
}

for (const type of ["drop", "paste"]) test(`a ${type} adds the pictures that can be read as one step and names the one that cannot`, async t => {
  const show = await enter(t);
  decodeAllButDamaged(t);
  const action = t.mock.method(notices, "showAction", () => {});
  transfer(type, visual(), [good("one.png"), damaged("bad.png"), good("two.png")]);
  await until(() => rowSlots(hook.read().peer.rows[0]).length === 2);
  assert.deepEqual(rowSlots(hook.read().app.rows[0]).map(slot => slot.name), ["one.png", "two.png"]);
  assert.deepEqual(messages(show, action), ["Pictures added to beat A.1. Could not use “bad.png”, so it was not added."]);
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await until(() => rowSlots(hook.read().app.rows[0]).length === 0);
});

test("a picture-only HTML paste keeps the references whose bytes can be stored", async t => {
  const show = await enter(t);
  const action = t.mock.method(notices, "showAction", () => {});
  const another = "data:image/gif;base64," + Buffer.concat([Buffer.from(originalPicture.split(",")[1], "base64"), Buffer.of(0)]).toString("base64");
  const refs = [png, originalPicture, another].map(url => pictures.internDataUrl(url));
  assert.equal(new Set(refs.map(ref => ref.sha256)).size, 3);
  t.mock.method(pictures, "persist", async shas => shas.slice(1, 2));
  t.mock.method(pictures, "isDurable", () => true);
  const target = cell("visualText");
  target.focus();
  setCellSelection(target, 4, 4);
  const html = refs.map(ref => '<img data-blob="' + ref.sha256 + '">').join("");
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], types: ["text/html"], getData: type => type === "text/html" ? html : ""
  } });
  target.dispatchEvent(event);
  await until(() => messages(show, action).length > 0);
  assert.deepEqual(messages(show, action), ["2 pictures added to beat A.1. Could not store the picture, so it was not added."]);
  assert.deepEqual(rowSlots(hook.read().peer.rows[0]).map(slot => slot.ref.sha256), [refs[0].sha256, refs[2].sha256]);
});

test("an entirely refused picture batch names unreadable and unstored files", async t => {
  const show = await enter(t);
  decodeAllButDamaged(t);
  pictures.persist.mock.mockImplementation(async shas => shas);
  transfer("drop", visual(), [good("one.png"), damaged("bad.png"), good("two.png")]);
  await until(() => show.mock.callCount() > 0);
  const message = show.mock.calls.at(-1).arguments[0];
  for (const name of ["one.png", "bad.png", "two.png"]) assert.ok(message.includes(name));
  assert.equal(rowSlots(hook.read().app.rows[0]).length, 0);
});

test("a drop with no picture that can be read names them in one error", async t => {
  const show = await enter(t);
  decodeAllButDamaged(t);
  const action = t.mock.method(notices, "showAction", () => {});
  const before = hook.read();
  await nativeEditorRecords().addPictures("r1", [damaged("bad.png"), damaged("worse.png")]);
  assert.deepEqual(messages(show, action), ["Could not use these pictures: “bad.png”, “worse.png”."]);
  assert.deepEqual(hook.read(), before);
});

test("pictures pasted with words are added when one of them cannot be read, and one notice counts the others", async t => {
  const show = await enter(t);
  decodeAllButDamaged(t);
  const action = t.mock.method(notices, "showAction", () => {});
  const target = cell("visualText");
  target.focus();
  setCellSelection(target, 4, 4);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [good("one.png"), damaged("bad.png"), damaged("worse.png")], types: ["Files", "text/plain"],
    getData: kind => kind === "text/plain" ? " again" : ""
  } });
  target.dispatchEvent(event);
  await until(() => hook.read().peer.rows[0].imageRef);
  assert.equal(rowSlots(hook.read().app.rows[0]).length, 1);
  assert.deepEqual(messages(show, action), ["Picture added to beat A.1. Could not use 2 of the images, so they were not added."]);
  assert.equal(action.mock.calls[0].arguments[2], "Undo");
});

test("a captioned paste into a full beat with an unreadable picture says both in one notice", async t => {
  const moreImages = Array.from({ length: MAX_MORE }, (_, i) => ({
    imageRef: { ...ref("b"), sha256: i.toString(16).padStart(64, "0") }
  }));
  const show = await enter(t, [], [{ id: "r1", audioText: "Hello", imageRef: ref("a"), moreImages }]);
  decodeAllButDamaged(t);
  const action = t.mock.method(notices, "showAction", () => {});
  const target = cell("audioText");
  target.focus();
  setCellSelection(target, 1, 3);
  const before = hook.read();
  transfer("paste", target, [good("one.png"), damaged("bad.png")], "<strong>Desk</strong>");
  await until(() => show.mock.callCount());
  assert.deepEqual(messages(show, action), [galleryFullText("A.1", before.app.rows[0]) + " Could not use “bad.png”, so it was not added."]);
  assert.deepEqual(hook.read(), before);
});
