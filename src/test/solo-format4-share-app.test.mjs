import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format4ToDocument } from "../adapters/collab/format4/convert.ts";
import { createFormat4Session } from "../adapters/collab/format4/session.ts";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";

globalThis.SPLITPAGE_COLLAB_UI = true;
window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(() => { delete globalThis.SPLITPAGE_COLLAB_UI; closeApp(); });

async function until(check) {
  for (let round = 0; round < 400; round++) {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail("Timed out waiting for " + check);
}

async function share(t, typeWords, options = {}) {
  const { source = { title: "Solo", rows: [
    { id: "r1", audioText: "Hello", visualText: "Look" }, { id: "r2", audioText: "There", visualText: "" }
  ] }, format4 = true } = options;
  openSolo(t, source, { format4 });
  const uploads = [];
  useDesktopForTest({
    ...makeFakeDesktopBackend(), isDesktop: true,
    relayOwner: { status: async () => ({ address: "https://relay.example" }) },
    shareScript: {
      create: async (id, hash, bytes, address) => { uploads.push({ bytes, address }); return { kind: "unreachable" }; },
      abandon: async () => true, complete: async () => true
    }
  });
  t.after(restoreDesktop);
  typeWords();

  assert.equal(appActions.invoke("share-script", "menu").kind, "ran");
  const dialog = document.getElementById("share-script-modal");
  t.after(() => dialog.querySelector("[data-share=close]").click());
  const start = dialog.querySelector("[data-share=start]");
  await until(() => !start.hidden);
  const before = JSON.stringify(currentDocument());
  start.click();
  await until(() => !start.hidden);

  assert.equal(dialog.querySelector("[role=status]").textContent, "Could not reach the relay. Try again when it’s available.");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].address, "https://relay.example");
  return { before, sent: format4ToDocument(createFormat4Session(uploads[0].bytes)) };
}

test("sharing uploads the words still in an open box", async t => {
  const { sent } = await share(t, () => {
    openBrollPanel();
    const box = document.getElementById("broll-add-input");
    box.value = "City at night";
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
  });
  assert.deepEqual(sent.brollShots.map(shot => shot.name), ["City at night"]);
});

test("sharing a solo Format 4 script uploads its latest text and leaves the open script alone", async t => {
  const { before, sent } = await share(t, () => { typeAt(splitCell("r1"), 5, " again"); });
  assert.deepEqual(sent.rows.map(row => [row.audioText, row.visualText]), [["Hello again", "Look"], ["There", ""]]);
  assert.equal(JSON.stringify(currentDocument()), before);
});

testOnBothEditors("Sharing a saved unmarked B-roll line uploads the existing words and shot", async t => {
  const visualText = "B-roll: drone";
  const source = { title: "Solo", rows: [{ id: "r1", audioText: "Hello", visualText }],
    brollShots: [{ id: "bs1", name: "drone", origin: "script", notes: "Dawn", status: "shot" }] };
  const { before, sent } = await share(t, () => assert.equal(unsavedChanges(), false), { source, format4: soloFormat4Enabled() });
  assert.equal(sent.rows[0].visualText, visualText);
  assert.deepEqual(sent.brollShots.map(({ id, notes, status }) => [id, notes, status]), [["bs1", "Dawn", "shot"]]);
  assert.equal(JSON.stringify(currentDocument()), before);
  assert.equal(unsavedChanges(), false);
});
