import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const find = selector => document.querySelector(selector);
const script = title => migrateRows({ title, rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }] });
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const picture = () => new window.File(["x"], "Harbour.png", { type: "image/png" });

async function until(predicate, message) {
  for (let turn = 0; turn < 200 && !predicate(); turn++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), message);
}

function drag(type, target, files, types = ["Files"]) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = { types, files, items: [], dropEffect: "copy", getData: () => "" };
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  target.dispatchEvent(event);
  return { prevented: event.defaultPrevented, effect: dataTransfer.dropEffect };
}

function fakeImages(t) {
  const ImageBefore = globalThis.Image;
  globalThis.Image = class {
    width = 1;
    height = 1;
    set src(value) { if (value) queueMicrotask(() => this.onload()); }
  };
  t.after(() => { globalThis.Image = ImageBefore; });
  t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({ drawImage() {}, clearRect() {} }));
  t.mock.method(window.HTMLCanvasElement.prototype, "toDataURL", () => png);
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async () => []);
}

test("a file dropped where nothing takes it is refused, and nothing else about dragging changes", async t => {
  openSoloDocument(script("Stray"));
  showFlowStep("packaging");
  t.after(() => showFlowStep("split"));
  await until(() => find("#workspace .pk-rail"), "Packaging is drawn");
  const video = new window.File(["x"], "clip.mov", { type: "video/quicktime" });

  for (const selector of ["#workspace .pk-rail", "#workspace .pk-card-frame", "header", "#rundown", ".sheet", "#rows .audio-cell"]) {
    const target = find(selector);
    assert.ok(target, selector);
    assert.deepEqual(drag("dragover", target, [video]), { prevented: true, effect: "none" }, selector);
    assert.equal(drag("drop", target, [video]).prevented, true, selector);
  }
  assert.deepEqual(drag("dragover", find("header"), [], ["text/plain"]), { prevented: false, effect: "copy" }, "dragged text");
  assert.equal(drag("drop", find("header"), [], ["text/plain"]).prevented, false, "dropped text");
  const input = document.body.appendChild(Object.assign(document.createElement("input"), { type: "file" }));
  t.after(() => input.remove());
  assert.equal(drag("drop", input, [video]).prevented, false, "a file control keeps its own drop");
});

test("pictures still drop onto a beat and onto Packaging", async t => {
  openSoloDocument(script("Pictures"));
  fakeImages(t);
  t.mock.method(notices, "show", () => {});
  t.mock.method(notices, "showAction", () => {});

  const cell = find("#rows .visual-cell");
  assert.deepEqual(drag("dragover", cell, [picture()]), { prevented: true, effect: "copy" });
  drag("drop", cell, [picture()]);
  await until(() => currentDocument().rows[0].imageRef, "the beat takes the picture");

  showFlowStep("packaging");
  t.after(() => showFlowStep("split"));
  await until(() => find("#workspace .pk-board"), "Packaging is drawn");
  const board = find("#workspace .pk-board");
  assert.deepEqual(drag("dragover", board, [picture()]), { prevented: true, effect: "copy" });
  drag("drop", board, [picture()]);
  await until(() => currentDocument().packaging?.thumbnails.length === 1, "Packaging takes the picture");
});

test("a script file dropped on the new-tab page still opens", async () => {
  openSoloDocument(script("Before"));
  const file = new window.File([buildSplitpageFile(exportDocumentOf(script("Dropped script")))], "dropped.splitpage");
  const page = find("#newtab-page");
  assert.deepEqual(drag("dragover", page, [file]), { prevented: true, effect: "copy" });
  drag("drop", page, [file]);
  await until(() => currentDocument().title === "Dropped script", "the dropped script opens");
});
