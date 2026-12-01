import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { handleImageFile } = await import("../bootstrap/wiring/rows.ts");
const { notices } = await import("../bootstrap/wiring/ports/effects.ts");
const { intern } = await import("../adapters/storage/02c-blobs.ts");
const { rowSlots } = await import("../core/document/gallery.ts");
const { loadTestDocument } = await import("./_document.mjs");

const jpegBytes = (salt) => new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 20, 0, 20, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, salt, 0xFF, 0xD9]);
const dataUrl = (salt) => "data:image/jpeg;base64," + Buffer.from(jpegBytes(salt)).toString("base64");
const settle = () => new Promise((resolve) => setImmediate(resolve));

function pickWith(t, url) {
  const ImageBefore = globalThis.Image;
  globalThis.Image = class {
    width = 20;
    height = 20;
    set src(value) { if (value) queueMicrotask(() => this.onload()); }
  };
  t.after(() => { globalThis.Image = ImageBefore; });
  t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({ drawImage() {} }));
  t.mock.method(window.HTMLCanvasElement.prototype, "toDataURL", () => url);
}

function openFull(t) {
  const refs = Array.from({ length: 61 }, (_, i) => intern(jpegBytes(i + 1)));
  loadTestDocument(migrateRows({ schema: 5, title: "Full", rows: [{
    id: "r1", visualText: "Wide", audioText: "One.", status: "todo", imageRef: refs[0],
    moreImages: refs.slice(1).map((imageRef) => ({ imageRef }))
  }] }));
  assert.equal(rowSlots(currentDocument().rows[0]).length, 61, "setup: the beat is full");
  return t.mock.method(notices, "show", () => {});
}

async function pick(file) {
  handleImageFile("r1", file);
  for (let i = 0; i < 20; i++) await settle();
}

const picked = (name) => new window.File(["picked"], name, { type: "image/jpeg" });

test("picking a picture already in a full beat's gallery changes nothing and warns about nothing", async (t) => {
  const show = openFull(t);
  pickWith(t, dataUrl(6));
  const before = rowSlots(currentDocument().rows[0]).map((s) => s.ref.sha256);
  await pick(picked("again.jpg"));
  assert.deepEqual(rowSlots(currentDocument().rows[0]).map((s) => s.ref.sha256), before);
  assert.deepEqual(show.mock.calls.map((call) => call.arguments), []);
});

test("picking a new picture for a full beat is refused with the beat-full warning", async (t) => {
  const show = openFull(t);
  pickWith(t, dataUrl(99));
  await pick(picked("extra.jpg"));
  assert.equal(rowSlots(currentDocument().rows[0]).length, 61);
  assert.deepEqual(show.mock.calls.map((call) => call.arguments), [["Beat A.1 is full. A beat can hold 61 pictures and videos.", "warn"]]);
});
