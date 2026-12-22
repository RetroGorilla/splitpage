import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
window.__splitpageNoRemote = true;
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { BEATS_MIME } = await import("../features/clipboard/beat-clip.ts");
const { pasteBeatsAt } = await import("../features/clipboard/beat-select.ts");
import { soloUndo } from "./_solo-undo.mjs";
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { writerControls } = await import("../bootstrap/wiring/writer.ts");
const undo = () => soloUndo.undo();
const redo = () => soloUndo.redo();
const undoSizes = () => soloUndo.sizes();
const flushEdits = () => soloUndo.flush();

after(closeApp);

const realNow = Date.now;
let clock = 7_000_000;
Date.now = () => clock;
after(() => { Date.now = realNow; });
beforeEach(() => { clock += 10_000; });

const TAG = (cat, name, words) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${words ?? name}</span>`;
const cmt = (id, inner) => `<span class="cmt-anchor" data-cmt="${id}">${inner}</span>`;
const MUG = { id: "t_bluemug", cat: "prop", name: "blue mug", owner: "", notes: "", status: "needed" };

function fixture(tags) {
  return {
    schema: 2,
    title: "Tag paste",
    rows: [
      { id: "r1", visualText: "Wide", audioText: "Hello there", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Alpha " + cmt("c1", TAG("prop", "blue mug", "cup")) + " delta", status: "todo" },
      { id: "r3", visualText: "", audioText: "Three.", status: "todo" }
    ],
    comments: [{ id: "c1", rowId: "r2", field: "audioText", anchorId: "c1", quotedText: "cup", kind: "anchor", text: "note", replies: [] }],
    productionTags: tags
  };
}

let opened = 0;
async function open(tags) {
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(fixture(tags))))], "tag-paste-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  flushEdits();
}

const row = (id) => currentDocument().rows.find((r) => r.id === id);
const cellOf = (id, field) => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]');
const items = () => JSON.stringify(currentDocument().productionTags);

function clip(type, el, data) {
  const store = Object.assign({}, data || {});
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", {
    value: { getData: (t) => store[t] || "", setData: (t, v) => { store[t] = v; }, files: [], types: Object.keys(store) }
  });
  el.dispatchEvent(ev);
  return { store };
}

function selectText(el, from, to) {
  const walker = document.createTreeWalker(el, 4);
  let at = 0, start = null, end = null;
  while (walker.nextNode()) {
    const n = walker.currentNode, len = n.data.length;
    if (!start && from <= at + len) start = [n, from - at];
    if (!end && to <= at + len) { end = [n, to - at]; break; }
    at += len;
  }
  const r = document.createRange();
  r.setStart(start[0], start[1]);
  r.setEnd(end[0], end[1]);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(r);
}

function pasteAtEnd(id, html, plain) {
  const el = cellOf(id, "audioText");
  el.focus();
  const at = el.textContent.split(String.fromCharCode(0x200b)).join("").length;
  selectText(el, at, at);
  flushEdits();
  const before = undoSizes().undo;
  clip("paste", el, { "text/html": html, "text/plain": plain });
  flushEdits();
  return undoSizes().undo - before;
}

test("a mention copied from another script, where cup was tagged blue mug, pastes reading blue mug, and one undo takes it all back", { timeout: 20000 }, async () => {
  await open([MUG]);
  const registry = items();
  const entries = pasteAtEnd("r1", " Pick up the " + TAG("prop", "blue mug", "cup") + ".", " Pick up the cup.");
  assert.equal(entries, 1);
  assert.equal(row("r1").audioText, "Hello there Pick up the " + TAG("prop", "blue mug") + ".");
  assert.equal(items(), registry);
  assert.equal(undo().ok, true);
  assert.equal(row("r1").audioText, "Hello there");
  assert.equal(items(), registry);
  assert.equal(redo().ok, true);
  assert.equal(row("r1").audioText, "Hello there Pick up the " + TAG("prop", "blue mug") + ".");
});

test("a pasted mention whose item this script lacks creates the item under that name and still reads as its name", { timeout: 20000 }, async () => {
  await open([]);
  const registry = items();
  const entries = pasteAtEnd("r1", " " + TAG("prop", "blue mug", "cup"), " cup");
  assert.equal(entries, 1);
  assert.equal(row("r1").audioText, "Hello there " + TAG("prop", "blue mug"));
  assert.deepEqual(currentDocument().productionTags.map((t) => [t.cat, t.name]), [["prop", "blue mug"]]);
  assert.equal(undo().ok, true);
  assert.equal(row("r1").audioText, "Hello there");
  assert.equal(items(), registry);
});

test("a pasted Location holding a Cast tag, both reading differently, pastes with both items' names", { timeout: 20000 }, async () => {
  for (const known of [true, false]) {
    await open(known ? [MUG, { ...MUG, id: "t_k", cat: "location", name: "Maya's kitchen" }, { ...MUG, id: "t_m", cat: "cast", name: "Maya" }] : [MUG]);
    const registry = items();
    const html = " at " + TAG("location", "Maya's kitchen", TAG("cast", "Maya", "she") + "'s place");
    assert.equal(pasteAtEnd("r1", html, " at she's place"), 1);
    assert.equal(row("r1").audioText, "Hello there at " + TAG("location", "Maya's kitchen", TAG("cast", "Maya") + "'s kitchen"));
    assert.deepEqual(currentDocument().productionTags.map((item) => item.name).sort(), ["Maya", "Maya's kitchen", "blue mug"]);
    assert.equal(undo().ok, true);
    assert.equal(row("r1").audioText, "Hello there");
    assert.equal(items(), registry);
  }
});

test("a case-only difference and Music/SFX and VFX mentions paste exactly as they came", { timeout: 20000 }, async () => {
  await open([MUG]);
  const html = " " + TAG("prop", "blue mug", "Blue Mug") + " " + TAG("sound", "rain", "drizzle") + " " + TAG("vfx", "lens flare", "a glow");
  pasteAtEnd("r1", html, " Blue Mug drizzle a glow");
  assert.equal(row("r1").audioText, "Hello there" + html);
});

test("a pasted mention over 80 characters keeps its words as plain text, and the rest of the paste is still named", { timeout: 20000 }, async () => {
  await open([MUG]);
  const long = "the battered old enamel mug that sat on the windowsill of the kitchen every winter";
  pasteAtEnd("r1", " " + TAG("prop", "blue mug", long) + " and " + TAG("prop", "blue mug", "cup"), " " + long + " and cup");
  assert.equal(row("r1").audioText, "Hello there " + long + " and " + TAG("prop", "blue mug"));
});

test("a cut mention with a comment pastes reading its item's name and the comment covers the new words", { timeout: 20000 }, async () => {
  await open([MUG]);
  const from = cellOf("r2", "audioText");
  from.focus();
  selectText(from, 6, 9);
  const cut = clip("cut", from);
  const entries = pasteAtEnd("r3", cut.store["text/html"], cut.store["text/plain"]);
  assert.equal(entries, 1);
  assert.equal(row("r3").audioText, "Three." + cmt("c1", TAG("prop", "blue mug")));
  assert.deepEqual(currentDocument().comments.map((c) => [c.id, c.rowId]), [["c1", "r3"]]);
  assert.equal(undo().ok, true);
  assert.equal(row("r3").audioText, "Three.");
});

test("pasted beats from another script read their items' names, and one undo removes the beats and the new item", { timeout: 20000 }, async () => {
  await open([]);
  const registry = items();
  const payload = {
    format: "splitpage-scenes", version: 1,
    rows: [{ id: "x1", visualText: "On the " + TAG("prop", "blue mug", "cup"), audioText: TAG("sound", "rain", "drizzle"), status: "todo" }],
    productionTags: [MUG, { id: "t_rain", cat: "sound", name: "rain", owner: "", notes: "", status: "needed" }]
  };
  const before = undoSizes().undo;
  const data = { [BEATS_MIME]: JSON.stringify(payload), "text/plain": "On the cup" };
  assert.equal(pasteBeatsAt({ getData: (t) => data[t] || "" }, cellOf("r3", "audioText")), true);
  flushEdits();
  assert.equal(undoSizes().undo - before, 1);
  const added = currentDocument().rows.at(-1);
  assert.equal(added.visualText, "On the " + TAG("prop", "blue mug"));
  assert.equal(added.audioText, TAG("sound", "rain", "drizzle"));
  assert.deepEqual(currentDocument().productionTags.map((t) => t.name).sort(), ["blue mug", "rain"]);
  assert.equal(undo().ok, true);
  assert.deepEqual(currentDocument().rows.map((r) => r.id), ["r1", "r2", "r3"]);
  assert.equal(items(), registry);
});

test("pasted beats arrive when one cell holds 130,000 characters", { timeout: 20000 }, async () => {
  await open([MUG]);
  const words = "word ".repeat(26000) + "end";
  const beat = (id, audioText) => ({ id, visualText: "", audioText, status: "todo" });
  assert.equal(pasteBeats("split", [beat("x1", words), beat("x2", "Grab the " + TAG("prop", "mug", "cup"))]), 1);
  assert.deepEqual(currentDocument().rows.slice(3).map((r) => r.audioText), [words, "Grab the " + TAG("prop", "mug")]);
});

const LONG = "the battered old enamel mug that sat on the windowsill of the farmhouse kitchen all winter";
const MUG_ITEM = { id: "t_mug", cat: "prop", name: "mug", owner: "", notes: "", status: "needed" };
const LAMP_ITEM = { id: "t_lamp", cat: "prop", name: "lamp", owner: "", notes: "", status: "needed" };

function pasteBeats(where, rows) {
  const payload = { format: "splitpage-scenes", version: 1, rows: rows, productionTags: [MUG_ITEM, LAMP_ITEM] };
  const text = rows.map((r) => r.audioText).join("\n");
  const before = undoSizes().undo;
  if (where === "split") {
    const data = { [BEATS_MIME]: JSON.stringify(payload), "text/plain": text };
    assert.equal(pasteBeatsAt({ getData: (t) => data[t] || "" }, cellOf("r3", "audioText")), true);
  } else {
    const flow = writerControls().writerFlowControl();
    document.getElementById("writer-doc").focus();
    flow.place({ anchor: { kind: "beat", rowId: "r3", offset: 0 }, head: { kind: "beat", rowId: "r3", offset: 0 } });
    document.dispatchEvent(new window.Event("selectionchange"));
    const wire = { format: "splitpage-flow", version: 1, text: text, beats: payload, wholeIds: rows.map((r) => r.id), headers: [] };
    const values = { "application/x-splitpage-flow": JSON.stringify(wire), "text/plain": text };
    const ev = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { types: Object.keys(values), getData: (t) => values[t] || "" } });
    document.getElementById("writer-doc").dispatchEvent(ev);
  }
  flushEdits();
  return undoSizes().undo - before;
}

for (const where of ["split", "writer"]) {
  test(`in the ${where} view, a whole pasted beat whose only mention of an item lost its tag does not bring that item in`, { timeout: 20000 }, async (t) => {
    t.after(() => { if (writerControls().writerFlowControl()) writerControls().closeWriter(); });
    assert.equal(Array.from(LONG).length, 90);
    await open([MUG]);
    if (where === "writer") writerControls().openWriter();
    flushEdits();
    const before = JSON.stringify(currentDocument());
    const entries = pasteBeats(where, [{ id: "x1", visualText: "", audioText: "Grab " + TAG("prop", "mug", LONG) + ".", status: "todo" }]);
    assert.equal(entries, 1);
    const pasted = currentDocument().rows.find((r) => !["r1", "r2", "r3"].includes(r.id));
    assert.equal(pasted.audioText, "Grab " + LONG + ".");
    assert.deepEqual(currentDocument().productionTags.map((i) => i.name), ["blue mug", "lamp"]);
    const after = JSON.stringify(currentDocument());
    assert.equal(undo().ok, true);
    assert.equal(JSON.stringify(currentDocument()), before);
    assert.equal(redo().ok, true);
    assert.equal(JSON.stringify(currentDocument()), after);
  });

  test(`in the ${where} view, an item that another pasted beat still mentions comes in as before`, { timeout: 20000 }, async (t) => {
    t.after(() => { if (writerControls().writerFlowControl()) writerControls().closeWriter(); });
    await open([MUG]);
    if (where === "writer") writerControls().openWriter();
    pasteBeats(where, [
      { id: "x1", visualText: "", audioText: "Grab " + TAG("prop", "mug", LONG) + ".", status: "todo" },
      { id: "x2", visualText: "", audioText: "Fill the " + TAG("prop", "mug", "cup") + ".", status: "todo" }
    ]);
    const added = currentDocument().rows.filter((r) => !["r1", "r2", "r3"].includes(r.id));
    assert.deepEqual(added.map((r) => r.audioText), ["Grab " + LONG + ".", "Fill the " + TAG("prop", "mug") + "."]);
    assert.deepEqual(currentDocument().productionTags.map((i) => i.name).sort(), ["blue mug", "lamp", "mug"]);
  });
}
