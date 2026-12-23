import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { compose, openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { importControls } from "../bootstrap/wiring/imports.ts";
import { restoreConflictValue } from "../features/comments/comments.ts";
import { buildDocx } from "../adapters/formats/docx.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { importRowsCommand } from "../application/commands/import-rows.ts";
import { currentDocument, liveSession, noteAbsorbedDirty, noteDiskUpdate, noteRecovery, noteReload,
  noteSessionEdit, onSessionChange, projectedSession, runCommand, saveDocumentLifetime, sessionStamps } from "../bootstrap/wiring/session-owner.ts";
import { sessionMergePorts, restoreMergeSnapshot } from "../bootstrap/wiring/session-merge.ts";
import { applyMerge } from "../bootstrap/wiring/document-merge.ts";
import { preferences } from "../bootstrap/wiring/preferences-owner.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { saveChanges, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { captureExportDocument, exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { standaloneHtmlFor } from "../adapters/page/standalone-html.ts";
import { applyTakenDraft } from "../bootstrap/wiring/drafts.ts";
import { keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const source = () => ({ title: "Solo", rows: [{ id: "r1", audioText: "Hello", visualText: "Wide" }] });

test("solo merge captures buffered input, keeps the live projection isolated and exports the merge", t => {
  openSolo(t, source());
  const base = sessionMergePorts().current();
  typeAt(splitCell(), 5, " world");
  const mine = sessionMergePorts().current(), theirs = structuredClone(base);
  assert.equal(mine.rows[0].audioText, "Hello world");
  mine.title = "Local";
  assert.equal(currentDocument().title, "Solo");
  theirs.rows[0].visualText = "Close";
  const lifetime = saveDocumentLifetime(), epoch = liveSession().epoch();
  const outcome = applyMerge({ mine, base, theirs, newBase: theirs, noAutoSave: true });
  assert.ok(outcome.result);
  assert.equal(projectedSession(), true);
  assert.equal(saveDocumentLifetime(), lifetime);
  assert.equal(liveSession().epoch(), epoch);
  assert.equal(currentDocument().rows[0].visualText, "Close");
  const captured = captureExportDocument();
  assert.equal(captured.title, "Local");
  assert.match(standaloneHtmlFor(captured, { title: captured.title }), /Hello world/);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
});

test("disk, reload and recovery emit one whole change each, attribution is silent and edits advance generation", t => {
  openSolo(t, source());
  const heard = [], epoch = liveSession().epoch(), generation = liveSession().generation(), lifetime = saveDocumentLifetime();
  t.after(liveSession().subscribe(change => heard.push([change.kind, change.changes.whole])));
  noteDiskUpdate({ ...source(), title: "Disk" });
  assert.equal(currentDocument().title, "Disk");
  noteReload({ title: "Reload", rows: [{ id: "new", audioText: "New" }] });
  assert.equal(currentDocument().rows[0].audioText, "New");
  assert.equal(saveDocumentLifetime(), lifetime);
  assert.equal(liveSession().epoch(), epoch);
  noteRecovery(source());
  assert.equal(liveSession().epoch(), epoch + 1);
  preferences().setCommentAuthor("Ada");
  preferences().setMyColor("#80BDFB");
  t.after(() => { preferences().setCommentAuthor(""); preferences().setMyColor(null); });
  const before = saveChanges();
  noteAbsorbedDirty("recovery");
  assert.equal(currentDocument().personColors.Ada, "#80BDFB");
  assert.equal(saveChanges(), before + 1);
  assert.equal(liveSession().generation(), generation);
  noteSessionEdit();
  assert.equal(liveSession().generation(), generation + 1);
  assert.equal(saveChanges(), before + 2);
  assert.deepEqual(heard, ["disk", "reload", "recovery", "edit"].map(kind => [kind, true]));
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
});

for (const replace of [true, false]) test("solo import " + (replace ? "replaces" : "appends") + " in one Undo", t => {
  openSolo(t, { ...source(), sections: [{ id: "s1", name: "Start", firstSceneId: "r1" }] });
  const imported = importRowsCommand({ replace, rows: [{ id: "a", audioText: "First" }, { id: "b", audioText: "Second" }],
    scan: (doc, rows) => { assert.equal(doc.rows.at(-1), rows[1]); rows[0].visualText = "Scanned"; return "Found"; }
  }, sessionStamps);
  assert.equal(runCommand(imported.command).kind, "applied");
  assert.deepEqual(imported.report(), { count: 2, found: "Found" });
  assert.deepEqual(currentDocument().rows.map(row => row.id), replace ? ["a", "b"] : ["r1", "a", "b"]);
  assert.equal(currentDocument().rows.at(-2).visualText, "Scanned");
  assert.ok(currentDocument().rows.at(-1).updatedAt);
  assert.equal(currentDocument().sections?.length ?? 0, replace ? 0 : 1);
  assert.equal(unsavedChanges(), true);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.deepEqual(currentDocument().rows.map(row => row.id), ["r1"]);
  assert.equal(currentDocument().sections[0].name, "Start");
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
  assert.equal(sharedUndoRoute().actions.redo().ok, true);
  assert.equal(currentDocument().rows.at(-1).audioText, "Second");
});

test("solo history and crash drafts restore unsaved documents", async t => {
  openSolo(t, source());
  const point = sessionMergePorts().current();
  point.title = "Earlier";
  const ticket = keepSnapshot("Earlier", point);
  await ticket.done;
  assert.equal(await restoreMergeSnapshot(ticket.id, { local: true }), "restored");
  assert.equal(currentDocument().title, "Earlier");
  for (const kind of ["untitled", "file"]) {
    point.title = "Draft " + kind;
    const result = await applyTakenDraft({ header: { origin: { kind, fileName: "gone.splitpage" }, docIdWrittenOut: kind === "file" },
      stateJson: JSON.stringify(point) });
    assert.equal(result, kind === "file" ? "untitled-copy" : "applied");
    assert.equal(currentDocument().title, point.title);
    assert.equal(projectedSession(), true);
    assert.equal(unsavedChanges(), true);
  }
});

for (const format of ["txt", "md", "csv", "docx"]) test("solo " + format + " opens and reloads in place", async t => {
  openSolo(t, source());
  const data = text => {
    if (format === "csv") return "Visual,Audio\nWide," + text;
    if (format !== "docx") return text;
    const doc = sessionMergePorts().current();
    doc.rows[0].audioText = text;
    return buildDocx(exportDocumentOf(doc));
  };
  const { handle } = createHeldFileHandle({ name: "draft." + format, text: data("First") });
  await openDocument({ kind: "file", file: await handle.getFile(), handle });
  assert.equal(currentDocument().rows[0].audioText, "First");
  const lifetime = saveDocumentLifetime();
  setHome("import", { handle, name: handle.name, format, inPlace: true });
  handle.getFile = async () => new File([data("Second")], handle.name);
  await localFilesOwner().reloadFileFromDisk();
  assert.equal(currentDocument().rows[0].audioText, "Second");
  assert.equal(projectedSession(), true);
  assert.equal(saveDocumentLifetime(), lifetime);
});

test("solo image conflict restoration and card removal undo together", t => {
  const ref = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" };
  openSolo(t, { ...source(), comments: [{ id: "c1", kind: "conflict", field: "visualImage", rowId: "r1",
    author: "Ada", body: "", createdAt: "2026-01-01T00:00:00Z", imageValue: ref }] });
  const comments = nativeEditorRecords().comments;
  assert.equal(comments.restoresImages, true);
  restoreConflictValue("c1");
  assert.equal(currentDocument().rows[0].imageRef?.sha256, ref.sha256);
  assert.equal(currentDocument().comments.length, 0);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(currentDocument().comments[0].id, "c1");
});

for (const changed of [false, true]) test("solo file draft restores with " + (changed ? "changed" : "unchanged") + " disk", async t => {
  openSolo(t, source());
  const base = sessionMergePorts().current(), mine = structuredClone(base), disk = structuredClone(base);
  mine.rows[0].audioText = "Recovered";
  if (changed) disk.rows[0].visualText = "New visual";
  const fake = window.__desktopTest.makeFakeBackend();
  window.__desktopTest.setBackend(fake);
  t.after(() => window.__desktopTest.restoreBackend());
  const picked = await fake.saveFileDialog({ suggestedName: "disk.splitpage" });
  await fake.writeFile(picked.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(disk))));
  const outcome = await applyTakenDraft({
    header: { origin: { kind: "file", fileName: picked.name }, docIdWrittenOut: true },
    file: { id: picked.id, name: picked.name }, stateJson: JSON.stringify(mine), baseJson: JSON.stringify(base)
  });
  assert.equal(outcome, changed ? "merged" : "applied");
  assert.equal(currentDocument().rows[0].audioText, "Recovered");
  assert.equal(currentDocument().rows[0].visualText, disk.rows[0].visualText);
  assert.equal(projectedSession(), true);
  assert.equal(unsavedChanges(), true);
});

const namePic = n => ({ sha256: String(n).repeat(64), width: 640, height: 360, mime: "image/png" });
const pictureNames = row => [row.imageName || "", ...(row.moreImages || []).map(item => item.name || "")];

for (const format4 of [true, false]) for (const [change, before, after] of [["renamed", "old.png", "New name"], ["added", "", "New name"], ["removed", "old.png", ""]]) {
  for (const at of [0, 1]) for (const side of ["draft", "file"]) {
    test((format4 ? "Format 4" : "legacy") + " draft restore keeps a name " + change + " only in the " + side + " on picture " + (at + 1), async t => {
      const row = names => ({ id: "r1", audioText: "Hello", visualText: "Wide", imageRef: namePic(1), ...(names[0] ? { imageName: names[0] } : {}),
        moreImages: [{ imageRef: namePic(2), ...(names[1] ? { name: names[1] } : {}) }] });
      const setAt = name => at ? ["first.png", name] : [name, "second.png"];
      openSolo(t, { title: "Solo", rows: [row(setAt(before))] }, { format4 });
      const base = sessionMergePorts().current(), mine = structuredClone(base), disk = structuredClone(base);
      assert.deepEqual(pictureNames(base.rows[0]), setAt(before));
      const changed = side === "draft" ? mine : disk, other = side === "draft" ? disk : mine;
      changed.rows[0] = { ...migrateRows({ rows: [row(setAt(after))] }).rows[0] };
      other.rows[0].audioText = "Changed";
      const fake = window.__desktopTest.makeFakeBackend();
      window.__desktopTest.setBackend(fake);
      t.after(() => window.__desktopTest.restoreBackend());
      const picked = await fake.saveFileDialog({ suggestedName: "names.splitpage" });
      await fake.writeFile(picked.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(disk))));
      const outcome = await applyTakenDraft({
        header: { origin: { kind: "file", fileName: picked.name }, docIdWrittenOut: true },
        file: { id: picked.id, name: picked.name }, stateJson: JSON.stringify(mine), baseJson: JSON.stringify(base)
      });
      assert.equal(outcome, "merged");
      assert.equal(projectedSession(), format4);
      assert.deepEqual(pictureNames(currentDocument().rows[0]), setAt(after));
      assert.equal(currentDocument().rows[0].audioText, "Changed");
      assert.equal(currentDocument().comments.length, 0);
    });
  }
}

test("a failed solo conversion falls back without turning a disk update into a new document", t => {
  openSolo(t, source());
  const epoch = liveSession().epoch(), lifetime = saveDocumentLifetime(), heard = [];
  t.after(onSessionChange(change => heard.push(change.kind)));
  t.mock.method(console, "error", () => {});
  t.mock.method(crypto, "randomUUID", () => { throw new Error("conversion unavailable"); });
  noteDiskUpdate({ ...sessionMergePorts().current(), title: "Fallback" });
  t.mock.restoreAll();
  assert.equal(projectedSession(), false);
  assert.equal(currentDocument().title, "Fallback");
  assert.equal(liveSession().epoch(), epoch);
  assert.equal(saveDocumentLifetime(), lifetime);
  assert.deepEqual(heard, ["disk"]);
  assert.equal(sharedUndoRoute(), null);
});

test("the solo import dialog scans B-roll and restores replaced rows on Undo", t => {
  openSolo(t, source());
  const dialog = importControls();
  dialog.openImportModal();
  document.querySelector('input[name="import-split"][value="twocolumn"]').checked = true;
  document.getElementById("import-textarea").value = "Visual\tAudio\nB-roll: Track me\tA new line";
  document.getElementById("import-replace").checked = true;
  document.querySelector('[data-import-scan="broll"]').checked = true;
  dialog.confirmImport();
  assert.equal(currentDocument().rows.length, 1);
  assert.equal(currentDocument().rows[0].audioText, "A new line");
  assert.match(currentDocument().rows[0].visualText, /data-broll/);
  assert.equal(currentDocument().brollShots.length, 1);
  assert.equal(currentDocument().brollShots[0].name, "Track me");
  assert.equal(currentDocument().brollShots[0].status, "unshot");
  assert.equal(currentDocument().brollShots[0].origin, "script");
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(currentDocument().rows[0].audioText, "Hello");
  assert.equal(currentDocument().brollShots.length, 0);
});

for (const field of ["title", "audioText"]) test("solo restores the " + field + " conflict", async t => {
  openSolo(t, { ...source(), comments: [{ id: "c1", kind: "conflict", field, rowId: "r1",
    author: "Ada", body: "Mine", titleValue: "Mine", createdAt: "2026-01-01T00:00:00Z" }] });
  restoreConflictValue("c1");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(currentDocument().comments.length, 0);
  assert.equal(field === "title" ? currentDocument().title : currentDocument().rows[0].audioText, "Mine");
});

test("new-tab paste adopts a solo script and notes one unsaved edit", t => {
  openSolo(t, source());
  document.querySelector('[data-newtab-action="paste"]').click();
  document.querySelector('input[name="import-split"][value="paragraph"]').checked = true;
  document.getElementById("import-textarea").value = "Pasted script";
  const generation = liveSession().generation();
  importControls().confirmImport();
  assert.equal(currentDocument().title, "Untitled Script");
  assert.equal(currentDocument().rows[0].audioText, "Pasted script");
  assert.equal(projectedSession(), true);
  assert.equal(liveSession().generation(), generation + 1);
  assert.equal(unsavedChanges(), true);
});

test("solo reload forwards gallery overflow while migrating incoming rows", t => {
  openSolo(t, source());
  const overflow = [], links = Array.from({ length: 220 }, (_, i) => ({ href: "https://example.test/" + i }));
  noteReload({ title: "Reloaded", rows: [{ id: "r1", imageLinks: [...links, null] }] }, notice => overflow.push(notice));
  assert.equal(projectedSession(), true);
  assert.equal(currentDocument().rows[0].imageLinks.length, 200);
  assert.deepEqual(overflow[0].links, [{ kept: 200, dropped: 20 }]);
});

test("solo merge read and disk absorb stay quiet during an active IME composition", t => {
  openSolo(t, source());
  compose(splitCell(), "!");
  assert.equal(splitCell().textContent, "Hello!");
  const current = sessionMergePorts().current();
  assert.equal(current.rows[0].audioText, "Hello");
  noteDiskUpdate(migrateRows({ ...source(), title: "Disk" }));
  assert.equal(projectedSession(), true);
  assert.equal(currentDocument().title, "Disk");
  assert.equal(textOf(), "Hello");
  assert.equal(splitCell().textContent, "Hello");
});
