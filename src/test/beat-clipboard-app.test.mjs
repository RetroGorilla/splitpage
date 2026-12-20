import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { saveChanges } from "../bootstrap/wiring/save-owners.ts";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { BEATS_MIME, buildBeatPayload } = await import("../features/clipboard/beat-clip.ts");
const { deleteSelectedBeats, newScriptFromSelection, pasteBeatsAt } = await import("../features/clipboard/beat-select.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const undo = () => undoOwner().undo();
const undoSizes = () => undoOwner().sizes();
const flushEdits = () => undoOwner().flush();
const { currentDocument, liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const writer = await import("../features/writer/writer.ts");
const { viewFlags } = await import("../bootstrap/wiring/preferences-owner.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { rowSlots } = await import("../core/document/gallery.ts");
const { zipWrite } = await import("../adapters/formats/zip.ts");
const { strBytes } = await import("../adapters/formats/bytes.ts");
const { setHome } = await import("../bootstrap/wiring/location-owner.ts");
const { localFilesOwner } = await import("../bootstrap/wiring/local-files.ts");
const { applyTakenDraft } = await import("../bootstrap/wiring/drafts.ts");
const { restoreDesktop, useDesktopForTest } = await import("../adapters/desktop/desktop-port.ts");

after(closeApp);

const realNow = Date.now;
let clock = 9_000_000;
Date.now = () => clock;
after(() => { Date.now = realNow; });

const cmt = (id, inner) => `<span class="cmt-anchor" data-cmt="${id}">${inner}</span>`;

function fixture(blankLast) {
  return {
    schema: 2,
    title: "Scene clipboard",
    rows: [
      { id: "r1", visualText: "Wide", audioText: "Every " + cmt("c1", "morning") + ".", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Mara mends nets.", status: "ready" },
      blankLast ? { id: "r3", visualText: "", audioText: "", status: "todo" } : { id: "r3", visualText: "End", audioText: "Bye.", status: "todo" }
    ],
    comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", quotedText: "morning", author: "Ann", body: "Warmer?" }]
  };
}

let opened = 0;
async function open(blankLast) {
  if (viewFlags().writerOpen()) writer.closeWriter();
  window.__sceneSelectTest.clear();
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(fixture(blankLast))))], "scene-clip-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  flushEdits();
}

const settle = () => new Promise((r) => setImmediate(r));
const ids = () => currentDocument().rows.map((r) => r.id);
const cellOf = (id, field) => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]');

function clipboardWith(data) {
  const store = Object.assign({}, data);
  return {
    getData: (t) => store[t] || "",
    setData: (t, v) => { store[t] = v; },
    store: store
  };
}

function copiedBeats(rowIds) {
  const out = buildBeatPayload(currentDocument(), rowIds);
  return clipboardWith({ [BEATS_MIME]: out.json, "text/html": out.html, "text/plain": out.text });
}

function watch() {
  const seen = [];
  const stop = liveSession().subscribe((c) => seen.push(c));
  return { seen, stop };
}

function counters() {
  return { generation: liveSession().generation(), seq: saveChanges(), sizes: undoSizes() };
}

function cutEvent(clipboardData) {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const e = new window.Event("cut", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: clipboardData });
  document.body.dispatchEvent(e);
  return e;
}

beforeEach(() => { clock += 10_000; });

const videos = (length) => Array.from({ length }, (_, i) => ({ href: "https://example.com/video/" + i, poster: true }));
const beatWithGallery = (id, length) => {
  const [cover, ...more] = videos(length);
  return { id, visualText: "Wide", audioText: "A beat with videos.", imageLinks: [cover], moreImages: more.map(link => ({ links: [link] })) };
};
const malformedGallery = (id, length) => {
  const beat = beatWithGallery(id, length);
  beat.moreImages.push(null);
  return beat;
};
const galleryLinks = (row) => rowSlots(row).map(slot => slot.links[0].href);
const overflowToasts = () => Array.from(document.querySelectorAll("#toast-host .toast:not(.is-leaving)"), el => el.firstChild.textContent)
  .filter(text => text.includes("gallery items"));

test("pasting a whole beat warns once about gallery overflow and names the inserted beat", async () => {
  await open();
  const payload = { format: "splitpage-scenes", version: 1, rows: [malformedGallery("large", 613)] };
  const cd = clipboardWith({ [BEATS_MIME]: JSON.stringify(payload) });

  assert.equal(pasteBeatsAt(cd, cellOf("r3", "audioText")), true);
  assert.deepEqual(galleryLinks(currentDocument().rows.at(-1)), videos(610).map(link => link.href));
  assert.deepEqual(overflowToasts(), [
    "Beat A.4 kept 610 of 613 gallery items."
  ]);
});

test("opening a project warns once with the counts for every overflowing beat", async () => {
  document.querySelectorAll("#toast-host .toast").forEach(el => el.remove());
  const raw = { schema: 5, title: "Overflow", rows: [malformedGallery("r1", 613), beatWithGallery("r2", 64), malformedGallery("r3", 611)] };
  const cover = raw.rows[1].imageLinks;
  cover.push(...Array.from({ length: 200 }, (_, i) => ({ href: "https://example.test/extra/" + i })), null);
  const file = new File([JSON.stringify(raw)], "overflow.splitpage", { lastModified: ++opened });

  await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
  assert.deepEqual(currentDocument().rows.map(galleryLinks), [610, 64, 610].map(count => videos(count).map(link => link.href)));
  assert.deepEqual(currentDocument().rows[1].imageLinks, cover.slice(0, 200));
  assert.deepEqual(overflowToasts(), [
    "Beat A.1 kept 610 of 613 gallery items. Beat A.2 kept 200 of 201 links on a gallery item. Beat A.3 kept 610 of 611 gallery items."
  ]);
});

function galleryDocx(links) {
  const para = text => "<w:p><w:r><w:t>" + text + "</w:t></w:r></w:p>";
  const gallery = links.map(({ href }, i) => '<w:p><w:r><w:t xml:space="preserve">▶ </w:t></w:r>' +
    '<w:hyperlink r:id="rId' + i + '"><w:r><w:t>' + href + "</w:t></w:r></w:hyperlink></w:p>").join("");
  const documentXml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:tbl>' +
    "<w:tr><w:tc>" + para("Visual") + "</w:tc><w:tc>" + para("Audio") + "</w:tc></w:tr>" +
    "<w:tr><w:tc>" + para("Wide") + gallery + "</w:tc><w:tc>" + para("Hello.") + "</w:tc></w:tr>" +
    "</w:tbl></w:body></w:document>";
  const relationships = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + links.map(({ href }, i) =>
    '<Relationship Id="rId' + i + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" ' +
    'Target="' + href + '" TargetMode="External"/>').join("") + "</Relationships>";
  return new File([zipWrite([
    { name: "word/document.xml", data: strBytes(documentXml) },
    { name: "word/_rels/document.xml.rels", data: strBytes(relationships) }
  ])], "overflow.docx");
}

test("opening a Word table keeps its 613 valid gallery items without a ceiling notice", async () => {
  document.querySelectorAll("#toast-host .toast").forEach(el => el.remove());
  const links = videos(613);

  await openDocument({ kind: "file", file: galleryDocx(links), handle: null });
  assert.deepEqual(galleryLinks(currentDocument().rows[0]), links.map(link => link.href));
  assert.deepEqual(overflowToasts(), []);
});

test("reloading an imported Word table still keeps its 613 valid gallery items", async () => {
  const links = videos(613);
  const file = galleryDocx(links);
  const handle = { kind: "file", name: file.name, getFile: async () => file };
  await openDocument({ kind: "file", file, handle, options: { skipSnapshot: true } });
  setHome("import", { name: file.name, handle, format: "docx", dirty: false, lastModified: 1 });
  document.querySelectorAll("#toast-host .toast").forEach(el => el.remove());

  await localFilesOwner().reloadFileFromDisk();
  assert.deepEqual(galleryLinks(currentDocument().rows[0]), links.map(link => link.href));
  assert.deepEqual(overflowToasts(), []);
});

test("restoring a draft onto its project file warns about the gallery items the file lost", async () => {
  const raw = { schema: 5, title: "Overflow draft", docId: "d" + "4".repeat(32), rows: [malformedGallery("r1", 613)] };
  const mine = migrateRows(structuredClone(raw), undefined, () => {});
  useDesktopForTest({
    readFile: async () => ({ name: "overflow-draft.splitpage", bytes: strBytes(JSON.stringify(raw)), lastModified: 2 }),
    setDocumentState: () => {},
    draftRestoreDone: () => {}
  });
  document.querySelectorAll("#toast-host .toast").forEach(el => el.remove());
  try {
    await applyTakenDraft({
      header: { origin: { kind: "file", fileName: "overflow-draft.splitpage" }, docIdWrittenOut: true },
      file: { id: "f1", name: "overflow-draft.splitpage" },
      stateJson: JSON.stringify(mine),
      baseJson: JSON.stringify(mine)
    });
  } finally {
    restoreDesktop();
  }
  assert.equal(currentDocument().title, "Overflow draft");
  assert.deepEqual(galleryLinks(currentDocument().rows[0]), videos(610).map(link => link.href));
  assert.deepEqual(overflowToasts(), [
    "Beat A.1 kept 610 of 613 gallery items."
  ]);
});

test("pasting copied scenes is one paste-scenes transaction: one generation, one edit, one undo entry, and the scenes and their comments in its change set", async () => {
  await open();
  const cd = copiedBeats(["r1"]);
  const was = counters();
  const w = watch();
  try {
    assert.equal(pasteBeatsAt(cd, cellOf("r3", "audioText")), true);
  } finally {
    w.stop();
  }
  await settle();
  assert.equal(currentDocument().rows.length, 4);
  const pasted = ids()[3];
  assert.notEqual(pasted, "r1");
  assert.equal(currentDocument().comments.length, 2, "the comment came with its scene");
  assert.equal(liveSession().generation(), was.generation + 1);
  assert.equal(saveChanges(), was.seq + 1);
  assert.deepEqual(undoSizes(), { undo: was.sizes.undo + 1, redo: 0 });
  assert.equal(w.seen.length, 1);
  const change = w.seen[0];
  assert.equal(change.kind, "edit");
  assert.equal(change.changes.whole, false);
  assert.deepEqual(change.changes.rowsInserted, [pasted]);
  assert.deepEqual(change.changes.rowsRemoved, []);
  assert.deepEqual(change.changes.docFields.slice(0, 4), ["comments", "people", "productionTags", "brollShots"]);
  assert.equal(change.changes.saveNow, true);
  undo();
  assert.deepEqual(ids(), ["r1", "r2", "r3"]);
  assert.equal(currentDocument().comments.length, 1);
});

test("pasting onto a blank scene replaces it inside the same transaction", async () => {
  await open(true);
  const cd = copiedBeats(["r2"]);
  const w = watch();
  try {
    pasteBeatsAt(cd, cellOf("r3", "audioText"));
  } finally {
    w.stop();
  }
  assert.equal(currentDocument().rows.length, 3);
  assert.equal(ids().indexOf("r3"), -1);
  assert.equal(w.seen.length, 1);
  assert.deepEqual(w.seen[0].changes.rowsRemoved, ["r3"]);
  assert.deepEqual(w.seen[0].changes.rowsInserted, [ids()[2]]);
});

test("cutting selected scenes is one remove-scenes transaction with one undo entry, and the paste afterwards is the move", async () => {
  await open();
  window.__sceneSelectTest.select("r2", "r3");
  const cd = clipboardWith({});
  const was = counters();
  const w = watch();
  try {
    assert.equal(cutEvent(cd).defaultPrevented, true);
  } finally {
    w.stop();
  }
  assert.deepEqual(ids(), ["r1"]);
  assert.equal(w.seen.length, 1);
  assert.equal(w.seen[0].kind, "edit");
  assert.equal(w.seen[0].changes.whole, false);
  assert.deepEqual(w.seen[0].changes.rowsRemoved, ["r2", "r3"]);
  assert.equal(w.seen[0].changes.saveNow, true);
  assert.equal(liveSession().generation(), was.generation + 1);
  assert.deepEqual(undoSizes(), { undo: was.sizes.undo + 1, redo: 0 });
  assert.ok(cd.store[BEATS_MIME], "the scenes are on the clipboard");

  pasteBeatsAt(cd, cellOf("r1", "audioText"));
  assert.deepEqual(ids(), ["r1", "r2", "r3"], "a cut then its paste keeps the scene ids");
  undo();
  assert.deepEqual(ids(), ["r1"]);
  undo();
  assert.deepEqual(ids(), ["r1", "r2", "r3"]);
});

test("a cut whose clipboard write fails keeps the selected scenes and their selection", async () => {
  await open();
  window.__sceneSelectTest.select("r2", "r3");
  const cd = clipboardWith({});
  cd.setData = (type, value) => {
    if (type === "text/html") throw new Error("clipboard write failed");
    cd.store[type] = value;
  };
  const was = counters();
  const errors = [];
  const observe = (event) => { errors.push(event.error && event.error.message); event.preventDefault(); };
  window.addEventListener("error", observe);
  try {
    cutEvent(cd);
  } finally {
    window.removeEventListener("error", observe);
  }
  assert.deepEqual(errors, ["clipboard write failed"]);
  assert.deepEqual(ids(), ["r1", "r2", "r3"]);
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r2", "r3"]);
  assert.equal(liveSession().generation(), was.generation);
  assert.deepEqual(undoSizes(), was.sizes);
});

test("deleting selected scenes is one transaction, and its undo brings the scenes and the comment's place back", async () => {
  await open();
  window.__sceneSelectTest.select("r1", "r2");
  const w = watch();
  try {
    deleteSelectedBeats();
  } finally {
    w.stop();
  }
  assert.deepEqual(ids(), ["r3"]);
  assert.equal(w.seen.length, 1);
  assert.deepEqual(w.seen[0].changes.rowsRemoved, ["r1", "r2"]);
  undo();
  assert.deepEqual(ids(), ["r1", "r2", "r3"]);
  assert.equal(currentDocument().comments[0].rowId, "r1");
});

test("a new script from selected scenes takes its title in the same transaction as the scenes", async () => {
  await open();
  window.__sceneSelectTest.select("r2", "r2");
  newScriptFromSelection();
  await settle();
  assert.equal(currentDocument().rows.length, 1);
  assert.equal(currentDocument().rows[0].audioText, "Mara mends nets.");
  assert.equal(currentDocument().title, "Scene clipboard — 1 beat");
  assert.deepEqual(undoSizes(), { undo: 1, redo: 0 }, "the scenes and the title are one step");
  undo();
  assert.equal(currentDocument().title, "Untitled Script", "undo takes the title back with the scenes");
  assert.equal(currentDocument().rows.length, 1);
  assert.equal(currentDocument().rows[0].audioText, "");
});

function ctrlClickBeat(id) {
  cellOf(id, "audioText").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
}

test("copying beats with a gap puts only those beats on the clipboard, in script order, with their comment", async () => {
  await open();
  ctrlClickBeat("r3");
  ctrlClickBeat("r1");
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r1", "r3"]);
  const cd = clipboardWith({});
  const event = new window.Event("copy", { bubbles: true, cancelable: true });
  event.clipboardData = cd;
  document.dispatchEvent(event);
  const payload = JSON.parse(cd.store[BEATS_MIME]);
  assert.deepEqual(payload.rows.map((r) => r.id), ["r1", "r3"]);
  assert.deepEqual(payload.comments.map((c) => c.id), ["c1"]);
  assert.deepEqual(ids(), ["r1", "r2", "r3"], "a copy changes nothing");
});

test("cutting beats with a gap is one undo entry that leaves the beat between, and its paste lands them together", async () => {
  await open();
  ctrlClickBeat("r1");
  ctrlClickBeat("r3");
  const cd = clipboardWith({});
  const was = counters();
  const w = watch();
  try {
    assert.equal(cutEvent(cd).defaultPrevented, true);
  } finally {
    w.stop();
  }
  assert.deepEqual(ids(), ["r2"]);
  assert.equal(w.seen.length, 1);
  assert.deepEqual(w.seen[0].changes.rowsRemoved, ["r1", "r3"]);
  assert.deepEqual(undoSizes(), { undo: was.sizes.undo + 1, redo: 0 });

  pasteBeatsAt(cd, cellOf("r2", "audioText"));
  assert.deepEqual(ids(), ["r2", "r1", "r3"], "the paste keeps the cut beats' ids, gathered after the caret's beat");
  undo();
  assert.deepEqual(ids(), ["r2"]);
  undo();
  assert.deepEqual(ids(), ["r1", "r2", "r3"], "the undo puts each beat back in its own place");
});

test("deleting beats with a gap is one transaction, and its undo puts each back in its own place", async () => {
  await open();
  ctrlClickBeat("r1");
  ctrlClickBeat("r3");
  const w = watch();
  try {
    deleteSelectedBeats();
  } finally {
    w.stop();
  }
  assert.deepEqual(ids(), ["r2"]);
  assert.equal(w.seen.length, 1);
  assert.deepEqual(w.seen[0].changes.rowsRemoved, ["r1", "r3"]);
  undo();
  assert.deepEqual(ids(), ["r1", "r2", "r3"]);
  assert.equal(currentDocument().comments[0].rowId, "r1");
});

test("a new script from beats with a gap holds only those beats, in script order", async () => {
  await open();
  ctrlClickBeat("r3");
  ctrlClickBeat("r1");
  newScriptFromSelection();
  await settle();
  assert.deepEqual(currentDocument().rows.map((r) => r.visualText), ["Wide", "End"]);
  assert.equal(currentDocument().title, "Scene clipboard — 2 beats");
});

test("selecting beats changes neither the saved document nor undo", async () => {
  await open();
  const before = JSON.stringify(currentDocument());
  const was = counters();
  ctrlClickBeat("r1");
  ctrlClickBeat("r3");
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  document.body.focus();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r1", "r2", "r3"]);
  assert.equal(JSON.stringify(currentDocument()), before);
  assert.equal(liveSession().generation(), was.generation);
  assert.deepEqual(undoSizes(), was.sizes);
});

test("a scene paste that fails part way is thrown and leaves the document, the edit count and undo as they were", async () => {
  await open();
  const cd = copiedBeats(["r1", "r2"]);
  await settle();
  const before = JSON.stringify(currentDocument());
  const was = counters();
  const w = watch();
  const real = Date.prototype.toISOString;
  Date.prototype.toISOString = function () { throw new Error("no clock"); };
  try {
    assert.throws(() => pasteBeatsAt(cd, cellOf("r3", "audioText")), /no clock/);
  } finally {
    Date.prototype.toISOString = real;
    w.stop();
  }
  assert.equal(JSON.stringify(currentDocument()), before);
  assert.equal(liveSession().generation(), was.generation);
  assert.equal(saveChanges(), was.seq);
  assert.deepEqual(undoSizes(), was.sizes);
  assert.deepEqual(w.seen, []);
});

test("Writer headers paste through focused and selected Split routes as one undoable edit", async () => {
  for (const selected of [false, true]) {
    await open(true);
    const beats = buildBeatPayload(currentDocument(), ["r1", "r2"]).payload;
    const wire = { format: "splitpage-flow", version: 1, text: "Every morning.\nScene\nMara mends nets.", beats,
      wholeIds: ["r1", "r2"], headers: [{ index: 1, scene: { id: "source", name: "Scene", firstSceneId: "r2" } }] };
    const cd = clipboardWith({ "application/x-splitpage-flow": JSON.stringify(wire) });
    const before = JSON.stringify(currentDocument());
    const w = watch();
    if (selected) {
      document.activeElement?.blur();
      window.__sceneSelectTest.select("r3", "r3");
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      event.clipboardData = cd;
      document.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    } else assert.equal(pasteBeatsAt(cd, cellOf("r3", "audioText")), true);
    w.stop();
    assert.equal(w.seen.length, 1);
    assert.ok(w.seen[0].changes.docFields.includes("sections"));
    assert.deepEqual(w.seen[0].changes.rowsRemoved, ["r3"]);
    const pasted = currentDocument();
    assert.equal(pasted.rows.length, 4);
    assert.equal(pasted.sections[0].name, "Scene");
    assert.equal(pasted.sections[0].firstSceneId, pasted.rows[3].id);
    const after = JSON.stringify(pasted);
    undo();
    assert.equal(JSON.stringify(currentDocument()), before);
    undoOwner().redo();
    assert.equal(JSON.stringify(currentDocument()), after);
  }
});

test("selected beats move with Alt+Up/Down and drag-and-drop for contiguous and non-contiguous selections", async () => {
  await open();
  ctrlClickBeat("r1");
  ctrlClickBeat("r3");
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r1", "r3"]);
  const before = JSON.stringify(currentDocument());

  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(currentDocument().rows.map(r => r.id), ["r2", "r1", "r3"]);
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r1", "r3"]);

  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(currentDocument().rows.map(r => r.id), ["r1", "r3", "r2"]);
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r1", "r3"]);

  undo();
  assert.deepEqual(currentDocument().rows.map(r => r.id), ["r2", "r1", "r3"]);
  undo();
  assert.equal(JSON.stringify(currentDocument()), before);

  const grip = document.querySelector('#rows .row[data-id="r1"] [data-action="drag-grip"]');
  grip.dispatchEvent(new window.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r1", "r3"]);
  const row1 = document.querySelector('#rows .row[data-id="r1"]');
  const row2 = document.querySelector('#rows .row[data-id="r2"]');
  const dragStart = new window.Event("dragstart", { bubbles: true, cancelable: true });
  row1.dispatchEvent(dragStart);
  assert.equal(document.querySelector('#rows .row[data-id="r3"]').classList.contains("is-dragging"), true);
  row2.classList.add("drop-after");
  row2.dispatchEvent(new window.Event("drop", { bubbles: true, cancelable: true }));
  assert.deepEqual(currentDocument().rows.map(r => r.id), ["r2", "r1", "r3"]);
  assert.deepEqual(window.__sceneSelectTest.ids(), ["r1", "r3"]);
  undo();
  assert.equal(JSON.stringify(currentDocument()), before);
});
