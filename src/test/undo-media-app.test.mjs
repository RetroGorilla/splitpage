import "./_legacy-solo.mjs";
import { soloFormat4Enabled, setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { typeAt } from "./_solo-format4.mjs";
import { rowSlots } from "../core/document/gallery.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { soloUndo } from "./_solo-undo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const history = () => projectedSession() ? soloUndo : undoOwner();
const undo = () => history().undo();
const redo = () => history().redo();
const undoSizes = () => history().sizes();
const flushEdits = soloUndo.flush;
const { applyStepsLive } = await import("../application/editing/undo/history.ts");
const { cellRuns } = await import("./_cell-runs.mjs");
const { invertSteps } = await import("../core/text/steps.ts");
const { setCellSelection, rememberCellSelection, placeEditorSelection, cellSelection } = await import("../features/common/cell-selection.ts");
const { editorSelection } = await import("../bootstrap/wiring/editor-owners.ts");
const { liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const { sanitizeHtml } = await import("../bootstrap/richtext.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");

after(closeApp);

const realNow = Date.now;
let clock = 9_000_000;
Date.now = () => clock;
after(() => { Date.now = realNow; });

const SHA = "cd".repeat(32);
const PICTURE = '<img class="comment-img" data-blob="' + SHA + '">';
const CARD = sanitizeHtml('<a class="video-embed-card" href="https://youtu.be/abc" contenteditable="false">Watch</a>');

let opened = 0;
async function open(audio) {
  const doc = { schema: 2, title: "Undo media", rows: [{ id: "r1", visualText: "", audioText: audio, status: "todo" }], comments: [] };
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], "undo-media-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  flushEdits();
  assert.equal(projectedSession(), soloFormat4Enabled());
}

// why: file migration strips inline media. Seed the stored cell directly to exercise undo beside an existing atom.
function openInline(audio) {
  const doc = migrateRows({ title: "Undo media", rows: [{ id: "r1", visualText: "", audioText: "" }] });
  doc.rows[0].audioText = audio;
  openSoloDocument(doc);
  assert.equal(cell(), audio);
}

const cell = () => currentDocument().rows[0].audioText;
const cellEl = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');

function store(html) {
  const el = cellEl();
  el.focus();
  el.innerHTML = html;
  el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "" }));
  flushEdits();
  assert.equal(cell(), html);
  clock += 10_000;
}

beforeEach(() => { clock += 10_000; });

for (const [name, media] of [["picture", PICTURE], ["video card", CARD]]) {
  test("adding a " + name + " is an undo step of its own: undo takes it away, redo puts it back", async () => {
    await open("Hello");
    store("Hello world");
    const before = undoSizes().undo;
    store("Hello world" + media);
    assert.equal(cell(), "Hello world" + media);
    assert.equal(undoSizes().undo, before + 1, "a media-only change is content, not cosmetic");
    const generation = liveSession().generation();
    undo();
    assert.equal(cell(), "Hello world");
    assert.equal(liveSession().generation(), generation + 1, "one generation advance per undo");
    redo();
    assert.equal(cell(), "Hello world" + media);
    undo();
    undo();
    assert.equal(cell(), "Hello");
    redo();
    redo();
    assert.equal(cell(), "Hello world" + media);
  });

  test("Format 4 adds a " + name + " to the gallery in one undo step", async t => {
    const previous = soloFormat4Enabled();
    setSoloFormat4Enabled(true);
    t.after(() => setSoloFormat4Enabled(previous));
    t.mock.method(pictures, "persist", async () => []);
    t.mock.method(pictures, "isDurable", () => true);
    await open("Hello");
    typeAt(cellEl(), 5, " world");
    flushEdits();
    assert.equal(cell(), "Hello world");
    const before = undoSizes().undo;
    const target = cellEl();
    target.focus();
    setCellSelection(target, 11, 11);
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const html = media === PICTURE ? '<img src="' + png + '">' : '<a class="video-embed-card" href="https://vimeo.com/76979871">Watch</a>';
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files: [], types: ["text/html"], getData: type => type === "text/html" ? html : ""
    } });
    assert.equal(target.dispatchEvent(event), false);
    const slots = () => rowSlots(currentDocument().rows[0]);
    for (let i = 0; i < 40 && !slots().length; i++) await new Promise(resolve => setImmediate(resolve));
    const added = structuredClone(slots());
    assert.equal(added.length, 1);
    if (media === PICTURE) assert.equal(added[0].ref.mime, "image/png");
    else assert.equal(added[0].links[0].href, "https://vimeo.com/76979871");
    assert.equal(cell(), "Hello world");
    assert.equal(undoSizes().undo, before + 1);
    const generation = liveSession().generation();
    undo();
    assert.equal(cell(), "Hello world");
    assert.equal(liveSession().generation(), generation + 1);
    assert.deepEqual(slots(), []);
    redo();
    assert.deepEqual(slots(), added);
    undo();
    undo();
    assert.equal(cell(), "Hello");
    assert.deepEqual(slots(), []);
    redo();
    redo();
    assert.equal(cell(), "Hello world");
    assert.deepEqual(slots(), added);
  });

  testOnBothEditors("undoing a text edit keeps a " + name + " that sits beside it", async () => {
    if (soloFormat4Enabled()) {
      openInline("Hello " + media);
      typeAt(cellEl(), 5, " world");
      flushEdits();
      assert.equal(cell(), "Hello world " + media);
    } else {
      await open("Hello");
      store("Hello " + media);
      store("Hello world " + media);
    }
    undo();
    assert.equal(cell(), "Hello " + media);
    redo();
    assert.equal(cell(), "Hello world " + media);
  });

  test("a three-way undo over a cell that gained a " + name + " since keeps it", () => {
    const step = { op: "rowField", rowId: "r1", key: "audioText", before: "alpha bravo charlie", after: "alpha BRAVO charlie" };
    const live = { title: "T", rows: [{ id: "r1", visualText: "", audioText: "alpha BRAVO charlie " + media, status: "todo" }], comments: [], productionTags: [], people: [], brollShots: [] };
    assert.deepEqual(applyStepsLive(cellRuns, live, invertSteps([step])), { ok: true });
    assert.equal(live.rows[0].audioText, "alpha bravo charlie " + media);
    assert.deepEqual(applyStepsLive(cellRuns, live, [step]), { ok: true });
    assert.equal(live.rows[0].audioText, "alpha BRAVO charlie " + media);
  });

  test("a three-way undo over a " + name + " the step itself added keeps text typed since", () => {
    const step = { op: "rowField", rowId: "r1", key: "audioText", before: "alpha bravo", after: "alpha " + media + " bravo" };
    const live = { title: "T", rows: [{ id: "r1", visualText: "", audioText: "alpha " + media + " bravo charlie", status: "todo" }], comments: [], productionTags: [], people: [], brollShots: [] };
    assert.deepEqual(applyStepsLive(cellRuns, live, invertSteps([step])), { ok: true });
    assert.equal(live.rows[0].audioText, "alpha bravo charlie");
  });
}

testOnBothEditors("a remembered caret after a picture comes back at the same place", async () => {
  if (soloFormat4Enabled()) openInline("ab " + PICTURE + " cd");
  else {
    await open("ab");
    store("ab " + PICTURE + " cd");
  }
  const el = cellEl();
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const at = cellSelection(el);
  assert.equal(at.from, 7, "three letters, the picture and three letters");
  const taken = rememberCellSelection(editorSelection(), el);
  assert.equal(taken.head, 7);
  sel.removeAllRanges();
  assert.equal(placeEditorSelection(editorSelection(), document.querySelector("#rows")), el);
  assert.deepEqual(cellSelection(el), { from: 7, to: 7 });
});
