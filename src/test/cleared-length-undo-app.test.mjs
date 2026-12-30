import { bootApp, closeApp } from "./_app-boot.mjs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { archiveBeat } from "../bootstrap/wiring/rows.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setBeatLength } from "../features/rows/read-time.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const lengthOfA = () => currentDocument().rows.find(row => row.id === "A").lengthSeconds;

async function undo() {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  await settled();
}

for (const shared of [false, true]) test(`Undo brings back a cleared beat length after another length and one more edit, ${shared ? "shared" : "solo"}`, async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Lengths", rows: [{ id: "A", audioText: "alpha", lengthSeconds: 10 }, { id: "B", audioText: "beta" }] }));
  if (shared) {
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  }
  const shown = t.mock.method(notices, "show");
  assert.equal(setBeatLength("A", null), true);
  await settled();
  assert.ok(!Object.hasOwn(JSON.parse(buildSplitpageFile(exportDocumentOf(currentDocument()))).rows[0], "lengthSeconds"));
  assert.equal(setBeatLength("A", 5), true);
  await settled();
  await undo();
  assert.equal(lengthOfA(), undefined);
  archiveBeat("B");
  await settled();
  await undo();
  assert.deepEqual([currentDocument().rows.length, lengthOfA()], [2, undefined]);
  await undo();
  assert.equal(lengthOfA(), 10);
  assert.ok(!shown.mock.calls.some(call => String(call.arguments[0]).startsWith("That step")));
});
