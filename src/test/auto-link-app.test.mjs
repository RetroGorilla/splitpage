import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, textOf } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { breakUndoGroup, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const URL_TEXT = "https://example.com/a";
const link = (text = URL_TEXT, href = text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const tick = () => new Promise(resolve => setImmediate(resolve));
const source = (audioText = "See", visualText = "Wide") => ({
  schema: 5, title: "Links", paragraphsDecided: true,
  rows: [{ id: "r1", audioText, visualText, paragraphStart: true }, { id: "r2", audioText: "Next", visualText: "", paragraphStart: true }]
});

async function settled() {
  for (let round = 0; round < 3; round++) {
    if (projectedSession()) settleBeforeCapture();
    else undoOwner().flush();
    await tick();
  }
}

const modes = {
  "solo Format 4": { open: async (t, doc) => { openSolo(t, doc); }, synced: () => {} },
  "shared": {
    open: async (t, doc) => {
      adoptReplacement(migrateRows(doc));
      assert.deepEqual(await shared.enter(), { ok: true });
      t.after(() => { writerControls().closeWriter(); assert.deepEqual(shared.leave(), { ok: true }); });
    },
    read: field => shared.read().app.rows[0][field],
    synced: () => { assert.deepEqual(shared.read().peer, shared.read().app); }
  }
};

function typeKeys(target, text) {
  for (const data of text) {
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    target().dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, "key " + JSON.stringify(data));
  }
}

function history(target, redo = false) {
  target().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "z", ctrlKey: true, shiftKey: redo }));
}

function paste(target, plain, html = "") {
  const data = { "text/plain": plain, ...(html ? { "text/html": html } : {}) };
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], types: Object.keys(data), getData: type => data[type] ?? "" } });
  target().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

for (const [name, mode] of Object.entries(modes)) {
  const read = field => mode.read ? mode.read(field) : textOf("r1", field);

  for (const field of ["audioText", "visualText"]) {
    const start = field === "audioText" ? "See" : "Wide";
    const cell = () => splitCell("r1", field);

    test(`${name}: a typed address in Split ${field} links on the space, and the first Undo leaves its words`, async t => {
      await mode.open(t, source());
      cell().focus();
      setCellSelection(cell(), start.length);
      typeKeys(cell, ` ${URL_TEXT}.`);
      await settled();
      assert.equal(read(field), `${start} ${URL_TEXT}.`);
      typeKeys(cell, " ");
      await settled();
      const linked = `${start} ${link()}. `;
      assert.equal(read(field), linked);
      mode.synced();
      const end = start.length + URL_TEXT.length + 3;
      assert.deepEqual(cellSelection(cell()), { from: end, to: end });
      history(cell);
      await settled();
      assert.equal(read(field), `${start} ${URL_TEXT}. `);
      mode.synced();
      history(cell, true);
      await settled();
      assert.equal(read(field), linked);
      history(cell);
      await settled();
      typeKeys(cell, " ok");
      await settled();
      assert.equal(read(field), `${start} ${URL_TEXT}.  ok`);
      mode.synced();
    });

    test(`${name}: words typed after an automatic link in ${field} stay outside it`, async t => {
      await mode.open(t, source());
      cell().focus();
      setCellSelection(cell(), start.length);
      typeKeys(cell, " www.example.com now ");
      await settled();
      assert.equal(read(field), `${start} ${link("www.example.com", "https://www.example.com")} now `);
      mode.synced();
    });

    test(`${name}: a plain address pasted into Split ${field} is linked in one step with a clean target`, async t => {
      await mode.open(t, source());
      cell().focus();
      setCellSelection(cell(), start.length);
      breakUndoGroup();
      paste(cell, " see www.example.com/a?utm_source=x javascript:alert(1)");
      await settled();
      assert.equal(read(field), `${start} see ${link("www.example.com/a?utm_source=x", "https://www.example.com/a")} javascript:alert(1)`);
      mode.synced();
      history(cell);
      await settled();
      assert.equal(read(field), start);
      mode.synced();
    });
  }

  test(`${name}: an address split by bold is linked whole and keeps its bold`, async t => {
    await mode.open(t, source("<strong>https://exam</strong>ple.com"));
    const cell = () => splitCell("r1");
    cell().focus();
    setCellSelection(cell(), 19);
    typeKeys(cell, " ");
    await settled();
    const open = '<a href="https://example.com" target="_blank" rel="noopener">';
    assert.equal(read("audioText"), `${open}<strong>https://exam</strong>ple.com</a> `);
    mode.synced();
  });

  test(`${name}: Writer links a typed address, undoes it separately and leaves a pending header alone`, async t => {
    await mode.open(t, source(""));
    const controls = writerControls();
    controls.openWriter();
    const beat = () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
    controls.writerFlowControl().caret("r1", 0);
    typeKeys(beat, `${URL_TEXT} `);
    await settled();
    assert.equal(read("audioText"), `${link()} `);
    history(beat);
    await settled();
    assert.equal(read("audioText"), `${URL_TEXT} `);
    history(beat);
    await settled();
    assert.equal(read("audioText"), "");
    controls.writerFlowControl().caret("r1", 0);
    typeKeys(beat, `# ${URL_TEXT} `);
    await settled();
    assert.equal(read("audioText"), `# ${URL_TEXT} `);
    mode.synced();
  });

  test(`${name}: plain paragraphs pasted into Writer are linked in one step`, async t => {
    await mode.open(t, source());
    const controls = writerControls();
    controls.openWriter();
    const beat = () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
    controls.writerFlowControl().caret("r1", 3);
    paste(beat, ` ${URL_TEXT}\nand www.example.com`);
    await settled();
    const rows = () => (mode.read ? shared.read().app.rows : ["r1"].map(id => ({ audioText: textOf(id) })));
    assert.equal(rows()[0].audioText, `See ${link()}`);
    mode.synced();
    history(beat);
    await settled();
    assert.equal(read("audioText"), "See");
    mode.synced();
  });
}
