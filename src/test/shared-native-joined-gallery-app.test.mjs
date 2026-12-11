import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { createMemoryBackend, setBackend } from "../adapters/storage/02c-blobs.ts";
import { rowSlots } from "../core/document/gallery.ts";
import { closeGalleryOverlay, openGalleryOverlay } from "../features/gallery/overlay.ts";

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

for (const { name, slot, gesture, notice, expected } of [
  { name: "Make cover", slot: 1, gesture: "cover", notice: "Made the cover", expected: ["b", "a", "c"] },
  { name: "Remove", slot: 2, gesture: "remove", notice: "Picture removed", expected: ["a", "b"] }
]) test(`${name} on a joined member's picture in the gallery writes on both copies and undoes as one step`, async t => {
  const show = await enterJoined(t);
  openGalleryOverlay("r1", slot);
  find(`[data-gact="${gesture}"]`).click();
  await until(() => gallery(hook.read().peer).join() === expected.join());
  for (const copy of Object.values(hook.read())) {
    assert.deepEqual(gallery(copy), expected);
    assert.equal(copy.rows.length, 1);
  }
  copiesAgree();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [[notice, "ok"]]);
  await undoRedo(["a", "b", "c"], expected);
  copiesAgree();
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

test("two people editing one joined gallery at once end with one whole gallery and keep the lost picture in storage", async t => {
  await enterJoined(t);
  fakeImageDecoder(t);
  setBackend({ ...createMemoryBackend(), persistent: true });
  t.after(() => setBackend(null));
  hook.nativePeer.hold("updates");
  await nativeEditorRecords().addPictures("r1", [file()]);
  const added = hook.read().app.rows[0].moreImages?.at(-1)?.imageRef?.sha256;
  assert.ok(added);
  const mine = gallery(hook.read().app);
  assert.equal(hook.nativePeer.field({ kind: "gallery", id: "r1" }, { imageRef: ref("b") }).kind, "written");
  assert.deepEqual(gallery(hook.read().peer), ["b"]);
  hook.nativePeer.release("forward");
  await settle();
  copiesAgree();
  const shown = gallery(hook.read().app);
  assert.ok([mine.join(), "b"].includes(shown.join()), "one writer's whole gallery is shown: " + shown.join());
  assert.equal(pictures.isDurable(added), true);
});
