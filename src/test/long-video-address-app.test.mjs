import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, textOf } from "./_solo-format4.mjs";
import { openSoloDocument } from "./_m4-solo.mjs";
import { setSoloFormat4Enabled, soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const LONG = "https://example.com/clip.mp4?signature=" + "a".repeat(2100);
const tick = () => new Promise(resolve => setImmediate(resolve));
const source = () => ({ schema: 5, title: "Long", paragraphsDecided: true,
  rows: [{ id: "r1", audioText: "See", visualText: "Wide", paragraphStart: true }] });

async function settled() {
  for (let round = 0; round < 3; round++) {
    if (projectedSession()) settleBeforeCapture();
    else undoOwner().flush();
    await tick();
  }
}

const modes = {
  "legacy": async (t, doc) => {
    const previous = soloFormat4Enabled();
    setSoloFormat4Enabled(false);
    t.after(() => setSoloFormat4Enabled(previous));
    openSoloDocument(migrateRows(doc));
  },
  "solo Format 4": async (t, doc) => { openSolo(t, doc); },
  "shared": async (t, doc) => {
    adoptReplacement(migrateRows(doc));
    assert.deepEqual(await shared.enter(), { ok: true });
    t.after(() => { writerControls().closeWriter(); assert.deepEqual(shared.leave(), { ok: true }); });
  }
};

function paste(target, data) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], types: Object.keys(data), getData: type => data[type] ?? "" } });
  target.dispatchEvent(event);
  return event;
}

const pastes = {
  "plain text": { "text/plain": ` before ${LONG} after` },
  "a link": { "text/plain": " before clip after", "text/html": ` before <a href="${LONG}">clip</a> after` },
  "a video card": { "text/plain": " before clip after", "text/html": ` before <a class="video-embed-card" href="${LONG}">clip</a> after` },
  "a video element": { "text/plain": " before  after", "text/html": ` before <video src="${LONG}"></video> after` }
};

for (const [mode, open] of Object.entries(modes)) for (const [kind, data] of Object.entries(pastes)) {
  for (const field of ["audioText", "visualText", "Writer"]) if (field !== "Writer" || kind === "plain text") {
    test(`${mode}: a video address over the limit in ${kind} stays as a link among its words in ${field}`, async t => {
      const said = [];
      t.mock.method(notices, "show", message => said.push(message));
      t.mock.method(notices, "showAction", message => said.push(message));
      await open(t, source());
      const stored = field === "Writer" ? "audioText" : field;
      const start = stored === "audioText" ? "See" : "Wide";
      if (field === "Writer") {
        const controls = writerControls();
        controls.openWriter();
        t.after(() => controls.closeWriter());
        controls.writerFlowControl().caret("r1", start.length);
        paste(document.querySelector('#writer-doc .wr-beat[data-id="r1"]'), data);
      } else {
        const cell = splitCell("r1", field);
        cell.focus();
        setCellSelection(cell, start.length);
        paste(cell, data);
      }
      await settled();
      const row = currentDocument().rows[0];
      const text = mode === "shared" ? shared.read().peer.rows[0][stored] : textOf("r1", stored);
      assert.ok(text.startsWith(start + " before "), JSON.stringify(text.replaceAll("a".repeat(2100), "A")));
      assert.ok(text.endsWith(" after"), text.slice(-80));
      assert.ok(text.includes(`href="${LONG}"`), "the address is a link");
      assert.deepEqual(row.imageLinks ?? [], []);
      assert.doesNotMatch(said.join("\n"), /full/);
    });
  }
}
