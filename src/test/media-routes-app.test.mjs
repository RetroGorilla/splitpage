import "./_legacy-solo.mjs";
import { bootApp, closeApp, until } from "./_app-boot.mjs";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { createHeldImageDecode, pngDataUrl } from "./_m4-matrix.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { holdSaveToNewFile, SAVES } from "./_save-lands.mjs";
import { saveChanges } from "../bootstrap/wiring/save-owners.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { watch } from "./_cell-dom.mjs";

await bootApp(undefined, { onboarded: true });

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const undo = () => undoOwner().undo();
const undoSizes = () => undoOwner().sizes();
const flushEdits = () => undoOwner().flush();
const { liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const { rowSlots } = await import("../core/document/gallery.ts");
const { openGalleryOverlay, closeGalleryOverlay } = await import("../features/gallery/overlay.ts");
const { documentTransitions, openDocument } = await import("../bootstrap/wiring/transition-owners.ts");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const decode = createHeldImageDecode({ dataUrl: pngDataUrl(229, 56, 59) });
const uninstallDecode = decode.install();

after(() => {
  uninstallDecode();
  closeApp();
});

const realNow = Date.now;
let clock = 9_000_000;
Date.now = () => clock;
after(() => { Date.now = realNow; });

const VIDEO = "https://youtu.be/abc";

function fixture() {
  return {
    schema: 2,
    title: "Media routes",
    rows: [
      { id: "r1", visualText: "Wide", audioText: "One.", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Two.", status: "todo", visualImage: PNG },
      { id: "r3", visualText: "Drone", audioText: "Three.", status: "todo", imageLinks: [{ href: VIDEO }] }
    ],
    comments: []
  };
}

let opened = 0;
async function open() {
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(fixture())))], "media-routes-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  flushEdits();
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const row = (id) => currentDocument().rows.find((r) => r.id === id);
const button = (rowId, action) => document.querySelector('#rows [data-action="' + action + '"][data-id="' + rowId + '"]');
const GALLERY = ["imageAnnotation", "imageLinks", "imageName", "imageRef", "moreImages", "visualImage"];

function click(el) {
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

function pick(file) {
  const input = document.getElementById("file-input");
  Object.defineProperty(input, "files", { value: file ? [file] : [], configurable: true });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function fieldsOf(change) {
  return change.changes.cells.map((c) => c.rowId + "." + c.field);
}

function assertGalleryEdit(seen, rowId) {
  assert.equal(seen.length, 1, "one publication");
  const change = seen[0];
  assert.equal(change.kind, "edit");
  assert.equal(change.changes.whole, false, "the change names the scene's gallery fields, not the whole document");
  const fields = fieldsOf(change);
  assert.ok(fields.includes(rowId + ".updatedAt") && fields.includes(rowId + ".updatedBy"), "stamped inside the transaction");
  assert.ok(fields.every((f) => f.startsWith(rowId + ".") && (GALLERY.includes(f.slice(rowId.length + 1)) || /updated(At|By)$/.test(f))), fields.join(", "));
}

beforeEach(() => { clock += 10_000; });

test("a picture added through the picker is one gallery command: one declared edit, one undo entry, and undo takes it off", async () => {
  await open();
  const seq = saveChanges(), generation = liveSession().generation(), undos = undoSizes().undo;
  const w = watch();
  try {
    click(button("r1", "image-add"));
    pick(new window.File(["picture"], "shot.png", { type: "image/png" }));
    await settle();
  } finally {
    w.stop();
  }
  assertGalleryEdit(w.seen, "r1");
  assert.equal(rowSlots(row("r1")).length, 1);
  assert.equal(row("r1").imageName, "shot.png");
  assert.equal(saveChanges(), seq + 1);
  assert.equal(liveSession().generation(), generation + 1);
  assert.equal(undoSizes().undo, undos + 1);
  undo();
  assert.equal(rowSlots(row("r1")).length, 0);
});

test("the picker's pending scene and slot are used once: a second change with no click adds nothing", async () => {
  await open();
  click(button("r1", "image-add"));
  pick(new window.File(["picture"], "shot.png", { type: "image/png" }));
  await settle();
  const seq = saveChanges();
  pick(new window.File(["again"], "again.png", { type: "image/png" }));
  await settle();
  assert.equal(saveChanges(), seq);
  assert.equal(document.getElementById("file-input").value, "");
});

test("the gallery's Add opens the chooser for its scene, and the picked picture joins that scene once", async () => {
  await open();
  const input = document.getElementById("file-input");
  let chosen = 0;
  input.addEventListener("click", () => { chosen++; });
  openGalleryOverlay("r2", 0);
  try {
    click(document.querySelector('[data-gact="add"]'));
  } finally {
    closeGalleryOverlay();
  }
  assert.equal(chosen, 1, "the file chooser opened");
  const w = watch();
  try {
    pick(new window.File(["more"], "more.png", { type: "image/png" }));
    await settle();
  } finally {
    w.stop();
  }
  assertGalleryEdit(w.seen, "r2");
  assert.equal(rowSlots(row("r2")).length, 2, "added beside the scene's picture, not over it");
  const generation = liveSession().generation();
  pick(new window.File(["again"], "again.png", { type: "image/png" }));
  await settle();
  assert.equal(liveSession().generation(), generation, "a second change with no Add adds nothing");
});

test("Replace puts the picked picture in the slot it was clicked on", async () => {
  await open();
  const before = rowSlots(row("r2"))[0].ref.sha256;
  const w = watch();
  try {
    click(button("r2", "image-replace"));
    pick(new window.File(["other"], "other.png", { type: "image/png" }));
    await settle();
  } finally {
    w.stop();
  }
  assertGalleryEdit(w.seen, "r2");
  assert.equal(rowSlots(row("r2")).length, 1);
  assert.equal(row("r2").imageName, "other.png");
  assert.notEqual(rowSlots(row("r2"))[0].ref.sha256, before, "the slot holds the picked picture");
});

test("Replace cannot follow an identical picture and beat ID into another script", async () => {
  await open();
  click(button("r2", "image-replace"));
  await open();
  const before = rowSlots(row("r2"));
  const generation = liveSession().generation();
  pick(new window.File(["other"], "other.png", { type: "image/png" }));
  await settle();
  assert.deepEqual(rowSlots(row("r2")), before);
  assert.equal(liveSession().generation(), generation);
});

function replacePictureNotices(t) {
  const said = [];
  t.mock.method(notices, "show", (message) => { said.push(message); });
  t.mock.method(notices, "showAction", (message) => { said.push(message); });
  return said;
}

for (const [kind, what] of SAVES) testOnBothEditors("Replace puts in the picked picture when " + what + " lands while the chooser is open", async (t) => {
  const said = replacePictureNotices(t);
  openSoloDocument(migrateRows(fixture()));
  const before = rowSlots(row("r2"))[0].ref.sha256;
  const land = await holdSaveToNewFile(t, kind);
  click(button("r2", "image-replace"));
  await land();
  pick(new window.File(["other"], "other.png", { type: "image/png" }));
  await until(() => row("r2").imageName === "other.png", "the picture was replaced; told: " + said.join(" | "));
  assert.notEqual(rowSlots(row("r2"))[0].ref.sha256, before);
});

const same = () => ({ from: { raw: fixture() }, reason: "replace-ownership" });
const enterShared = async () => { assert.deepEqual(await window.__sharedTest.enter(), { ok: true }); };
const LEAVINGS = [
  ["another script is opened", async () => { documentTransitions().open(same()); }],
  ["New starts a script", async () => { documentTransitions().startNew(same()); }],
  ["a version is restored", async () => { documentTransitions().restore(same()); }],
  ["a shared script is entered", enterShared],
  ["a shared script is left", async () => { window.__sharedTest.leave(); }, enterShared]
];

for (const [what, happen, before] of LEAVINGS) testOnBothEditors("Replace is refused when " + what + " while the chooser is open", async (t) => {
  const said = replacePictureNotices(t);
  openSoloDocument(migrateRows(fixture()));
  t.after(() => { if (sharedSession()) window.__sharedTest.leave(); });
  if (before) await before();
  click(button("r2", "image-replace"));
  await happen();
  const held = JSON.stringify(rowSlots(row("r2")));
  said.length = 0;
  pick(new window.File(["other"], "other.png", { type: "image/png" }));
  await settle();
  assert.deepEqual(said, ["The script changed while you were choosing a picture. Nothing was replaced."]);
  assert.equal(JSON.stringify(rowSlots(row("r2"))), held);
  if (sharedSession()) window.__sharedTest.leave();
});

test("Remove on a scene's picture is one gallery command, and undo puts the picture back", async () => {
  await open();
  const ref = JSON.stringify(row("r2").imageRef);
  const w = watch();
  try {
    click(button("r2", "image-remove"));
  } finally {
    w.stop();
  }
  assertGalleryEdit(w.seen, "r2");
  assert.equal(row("r2").imageRef, null);
  undo();
  assert.equal(JSON.stringify(row("r2").imageRef), ref);
});

test("taking a video link off is one gallery command, and undo puts it back", async () => {
  await open();
  const w = watch();
  try {
    click(button("r3", "gallery-link-remove"));
  } finally {
    w.stop();
  }
  assertGalleryEdit(w.seen, "r3");
  assert.equal(rowSlots(row("r3")).length, 0);
  undo();
  assert.deepEqual(rowSlots(row("r3"))[0].links.map((l) => l.href), [VIDEO]);
});

test("a click on a video link opens it and edits nothing", async () => {
  await open();
  const opens = [];
  const realOpen = window.open;
  window.open = (href) => { opens.push(href); return {}; };
  const seq = saveChanges();
  try {
    const link = document.querySelector('#rows [data-action="gallery-link"][data-id="r3"]');
    const ev = new window.MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true);
  } finally {
    window.open = realOpen;
  }
  assert.deepEqual(opens, [VIDEO]);
  assert.equal(saveChanges(), seq);
});

test("Replace cannot overwrite a picture promoted while the picked image decodes", async () => {
  await open();
  const { cellEditing } = await import("../bootstrap/wiring/editor-owners.ts");
  decode.holdDecode(1);
  try {
    click(button("r2", "image-replace"));
    pick(new window.File(["other"], "other.png", { type: "image/png" }));
    await decode.arrivedAtDecode();
    cellEditing().editGallery("r2", "Change cover", item => {
      item.imageRef = { ...item.imageRef, sha256: "c".repeat(64) };
      return true;
    });
  } finally { decode.releaseDecode(); }
  const generation = liveSession().generation();
  await settle();
  assert.equal(row("r2").imageRef.sha256, "c".repeat(64));
  assert.equal(liveSession().generation(), generation);
});

test("repainting gallery media keeps focus on the second tile", async () => {
  await open();
  const { cellEditing } = await import("../bootstrap/wiring/editor-owners.ts");
  cellEditing().editGallery("r2", "Add picture", item => {
    item.moreImages = [{ imageRef: { ...item.imageRef, sha256: "b".repeat(64) }, name: "second" }];
    return true;
  });
  const second = () => document.querySelector('#rows [data-id="r2"][data-action="gallery-open"][data-slot="1"]');
  const prior = second();
  prior.focus();
  assert.equal(document.activeElement, prior);
  cellEditing().editGallery("r2", "Name cover", item => { item.imageName = "Front"; return true; });
  assert.notEqual(second(), prior);
  assert.equal(document.activeElement?.getAttribute("data-slot"), "1");
  assert.equal(document.activeElement, second());
});
