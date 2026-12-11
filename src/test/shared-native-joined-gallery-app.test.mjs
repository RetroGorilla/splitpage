import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { notifiedUndo } from "../bootstrap/wiring/ports/editing.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { createMemoryBackend, setBackend } from "../adapters/storage/02c-blobs.ts";
import { rowSlots } from "../core/document/gallery.ts";
import { closeGalleryOverlay, openGalleryOverlay } from "../features/gallery/overlay.ts";
import { JOINED_GALLERY_ORDER_NOTICE } from "../bootstrap/wiring/ports/shared-command-notices.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const find = selector => document.querySelector(selector);
const ref = char => ({ sha256: char.repeat(64), width: 1, height: 1, mime: "image/png" });
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const file = () => new window.File(["sample"], "picture.png", { type: "image/png" });
const settle = () => new Promise(resolve => setImmediate(resolve));
const gallery = copy => rowSlots(copy.rows[0]).map(slot => slot.ref?.sha256.slice(0, 1) ?? "video");

async function until(predicate) {
  for (let tick = 0; tick < 40 && !predicate(); tick++) await settle();
  assert.ok(predicate(), "the expected editor update occurred");
}

function fakeImageDecoder(t) {
  const ImageBefore = globalThis.Image;
  globalThis.Image = class {
    width = 1;
    height = 1;
    set src(value) { if (value) queueMicrotask(() => this.onload()); }
  };
  t.after(() => { globalThis.Image = ImageBefore; });
  t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({ drawImage() {} }));
  t.mock.method(window.HTMLCanvasElement.prototype, "toDataURL", () => png);
}

function copiesAgree() {
  const { app, peer } = hook.read();
  for (const copy of [peer, hook.nativePeer.freshSnapshot("app"), hook.nativePeer.freshSnapshot("peer")]) {
    assert.deepEqual(copy.rows.map(row => [row.id, rowSlots(row)]), app.rows.map(row => [row.id, rowSlots(row)]));
  }
}

async function enterJoined(t) {
  adoptReplacement(migrateRows({ title: "Joined pictures", rows: [
    { id: "r1", audioText: "One", imageRef: ref("a") },
    { id: "r2", audioText: "Two", imageRef: ref("b"), moreImages: [{ imageRef: ref("c") }] }
  ] }));
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { closeGalleryOverlay(); if (sharedSession()) hook.leave(); });
  assert.equal(hook.nativePeer.join("r2", "r1").kind, "written");
  await until(() => hook.read().app.rows.length === 1);
  assert.deepEqual(gallery(hook.read().app), ["a", "b", "c"]);
  return show;
}

async function undoRedo(before, after) {
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await until(() => gallery(hook.read().peer).join() === before.join());
  for (const copy of Object.values(hook.read())) assert.deepEqual(gallery(copy), before);
  assert.equal(hook.nativePeer.step("redo").kind, "written");
  await until(() => gallery(hook.read().peer).join() === after.join());
  for (const copy of Object.values(hook.read())) assert.deepEqual(gallery(copy), after);
}

test("Remove on a joined member's picture in the gallery writes on both copies and undoes as one step", async t => {
  const show = await enterJoined(t);
  openGalleryOverlay("r1", 2);
  find('[data-gact="remove"]').click();
  await until(() => gallery(hook.read().peer).join() === "a,b");
  for (const copy of Object.values(hook.read())) {
    assert.deepEqual(gallery(copy), ["a", "b"]);
    assert.equal(copy.rows.length, 1);
  }
  copiesAgree();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Picture removed", "ok"]]);
  await undoRedo(["a", "b", "c"], ["a", "b"]);
  copiesAgree();
});

test("Make cover on a lower joined member's picture is refused with a notice that says why", async t => {
  const show = await enterJoined(t);
  const before = hook.nativePeer.freshSnapshot("app");
  openGalleryOverlay("r1", 1);
  find('[data-gact="cover"]').click();
  await settle();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [[JOINED_GALLERY_ORDER_NOTICE, "warn"]]);
  assert.deepEqual(hook.nativePeer.freshSnapshot("app"), before);
  for (const copy of Object.values(hook.read())) assert.deepEqual(gallery(copy), ["a", "b", "c"]);
});

test("adding a picture to a joined row writes on both copies and undoes as one step", async t => {
  const show = await enterJoined(t);
  fakeImageDecoder(t);
  setBackend({ ...createMemoryBackend(), persistent: true });
  t.after(() => setBackend(null));
  await nativeEditorRecords().addPictures("r1", [file()]);
  const added = hook.read().app.rows[0].moreImages?.at(-1)?.imageRef?.sha256;
  assert.ok(added);
  const expected = ["a", "b", "c", added.slice(0, 1)];
  await until(() => gallery(hook.read().peer).length === 4);
  for (const copy of Object.values(hook.read())) assert.deepEqual(gallery(copy), expected);
  assert.deepEqual(show.mock.calls.map(call => call.arguments[1]), ["ok"]);
  await undoRedo(["a", "b", "c"], expected);
});

for (const { name, peerGallery, peerShows, outcomes } of [
  { name: "different joined members' pictures at once keep both edits", peerGallery: { imageRef: ref("b"), moreImages: [{ imageRef: ref("c") }] }, peerShows: ["b", "c"], outcomes: [["b", "c", "+"]] },
  { name: "the same joined member's pictures at once end with one whole member gallery and keep the lost picture in storage", peerGallery: { imageRef: ref("a"), moreImages: [{ imageRef: ref("b") }] }, peerShows: ["a", "b"], outcomes: [["a", "b", "c", "+"], ["a", "b"]] }
]) test("two people editing " + name, async t => {
  await enterJoined(t);
  fakeImageDecoder(t);
  setBackend({ ...createMemoryBackend(), persistent: true });
  t.after(() => setBackend(null));
  hook.nativePeer.hold("updates");
  await nativeEditorRecords().addPictures("r1", [file()]);
  const added = hook.read().app.rows[0].moreImages?.at(-1)?.imageRef?.sha256;
  assert.ok(added);
  assert.deepEqual(gallery(hook.read().app), ["a", "b", "c", added.slice(0, 1)]);
  assert.equal(hook.nativePeer.field({ kind: "gallery", id: "r1" }, peerGallery).kind, "written");
  assert.deepEqual(gallery(hook.read().peer), peerShows);
  hook.nativePeer.release("forward");
  await settle();
  copiesAgree();
  const shown = rowSlots(hook.read().app.rows[0]).map(slot => slot.ref?.sha256 === added ? "+" : slot.ref?.sha256.slice(0, 1));
  assert.ok(outcomes.some(outcome => outcome.join() === shown.join()), "the joined row shows " + shown.join());
  assert.equal(pictures.isDurable(added), true);
});

test("Undo of a joined gallery edit a co-writer has since rewritten keeps their pictures and says the step was skipped", async t => {
  const show = await enterJoined(t);
  fakeImageDecoder(t);
  setBackend({ ...createMemoryBackend(), persistent: true });
  t.after(() => setBackend(null));
  await nativeEditorRecords().addPictures("r1", [file()]);
  const added = hook.read().app.rows[0].moreImages?.at(-1)?.imageRef?.sha256;
  assert.ok(added);
  await until(() => gallery(hook.read().peer).length === 4);
  const { imageRef, imageName, imageLinks, imageAnnotation, moreImages } = structuredClone(hook.read().peer.rows[0]);
  const rewritten = Object.fromEntries(Object.entries({ imageRef, imageName, imageLinks, imageAnnotation, moreImages: [...moreImages, { imageRef: ref("e") }] })
    .filter(([, value]) => value !== undefined));
  assert.equal(hook.nativePeer.field({ kind: "gallery", id: "r1" }, rewritten).kind, "written");
  await until(() => gallery(hook.read().app).length === 5);
  const before = gallery(hook.read().app);
  show.mock.resetCalls();
  notifiedUndo.undo();
  await settle();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["That step could not be undone because someone else changed it.", "warn"]]);
  for (const copy of Object.values(hook.read())) assert.deepEqual(gallery(copy), before);
  copiesAgree();
});
