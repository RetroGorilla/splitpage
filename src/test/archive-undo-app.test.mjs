import { bootApp, closeApp, need } from "./_app-boot.mjs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { buildMarkdownProject, buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { archiveBeat, showArchive } from "../bootstrap/wiring/rows.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { archivedBeats } from "../core/document/archive.ts";

window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
window.HTMLDialogElement.prototype.close ??= function () { this.open = false; };
await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const row = (id, extra) => ({ id, audioText: "words " + id, visualText: "", ...extra });
const shown = () => [currentDocument().rows.map(r => r.id).join(), archivedBeats(currentDocument()).map(r => r.id).join()];
const onPage = () => [...document.querySelectorAll("#rows .row[data-id]")].map(r => r.dataset.id).join();

async function open(t, shared, archived) {
  writerControls().closeWriter();
  adoptReplacement(migrateRows({ schema: 2, title: "Archive", paragraphsDecided: true,
    rows: [...(archived ? [] : [row("A")]), row("B"), row("C")],
    ...(archived && { archivedBeats: [row("A", { archivePosition: { before: "B" } })] }) }));
  if (!shared) return;
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
}

async function archive(id) {
  archiveBeat(id);
  await settled();
}

async function restore() {
  showArchive();
  need(".beat-archive .btn-outline").click();
  await settled();
}

async function undo() {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  await settled();
}

for (const shared of [false, true]) {
  const where = shared ? "shared" : "solo";
  test(`every Undo press takes back one archive or restore, ${where}`, async t => {
    await open(t, shared, false);
    await archive("A");
    await restore();
    await archive("A");
    await undo();
    await archive("B");
    for (const expected of [["A,B,C", ""], ["B,C", "A"], ["A,B,C", ""]]) {
      await undo();
      assert.deepEqual(shown(), expected);
      assert.equal(onPage(), expected[0]);
    }
  });

  test(`Undo returns a beat to the archive it started in, ${where}`, async t => {
    await open(t, shared, true);
    await restore();
    await archive("A");
    await undo();
    await archive("B");
    for (const expected of [["B,C,A", ""], ["B,C", "A"]]) {
      await undo();
      assert.deepEqual(shown(), expected);
      assert.equal(onPage(), expected[0]);
    }
  });

  test(`a restored beat saves and exports as one that was never archived, ${where}`, async t => {
    await open(t, shared, false);
    const files = () => {
      const captured = exportDocumentOf(currentDocument());
      return [buildSplitpageFile(captured), buildMarkdownProject(captured)].map(text => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "time"));
    };
    const before = files();
    assert.ok(before.every(text => text.includes("words A")));
    await archive("A");
    assert.notDeepEqual(files(), before);
    await restore();
    assert.deepEqual(files(), before);
  });
}
