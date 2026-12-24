import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, standaloneCapabilities, textOf, typeAt } from "./_solo-format4.mjs";
import { buildCsv, csvToRows } from "../adapters/formats/csv.ts";
import { buildDocx, docxToRows } from "../adapters/formats/docx.ts";
import { commentEntries } from "../adapters/formats/export-projections.ts";
import { htmlToPlainScript, toMarkdownDoc, toMarkdownTableDoc } from "../adapters/formats/export-text.ts";
import { standaloneHtmlFor } from "../adapters/page/standalone-html.ts";
import { importRowsCommand } from "../application/commands/import-rows.ts";
import { newBrollShot } from "../core/document/broll.ts";
import { rowSlots } from "../core/document/gallery.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { captureExportDocument } from "../bootstrap/wiring/export-capture.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { importControls } from "../bootstrap/wiring/imports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { saveChanges, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, liveSession, projectedSession, runCommand, sessionStamps,
  sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { armDeleteComment, openCommentsPanel, restoreConflictValue } from "../features/comments/comments.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const copy = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const ref = letter => ({ sha256: letter.repeat(64), width: 10, height: 10, mime: "image/png" });
const anchor = (id, text) => '<span class="cmt-anchor" data-cmt="' + id + '">' + text + "</span>";
const undo = () => sharedUndoRoute() ? sharedUndoRoute().actions.undo() : undoOwner().undo();
const redo = () => sharedUndoRoute() ? sharedUndoRoute().actions.redo() : undoOwner().redo();

const script = () => ({ schema: 5, title: "Imports", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "Alpha " + anchor("c1", "one"), visualText: "Wide", paragraphStart: true },
    { id: "r2", audioText: "Beta", visualText: "Close" },
    { id: "r3", audioText: "Gamma", visualText: "", paragraphStart: true, status: "ready", lengthSeconds: 7 }
  ],
  sections: [{ id: "s1", name: "Start", firstSceneId: "r1" }, { id: "s2", name: "Later", firstSceneId: "r3" }],
  comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", quotedText: "one", author: "Ann", body: "Why?",
    createdAt: "2026-01-01T00:00:00Z", resolved: false, resolvedAt: null, resolvedBy: null, replies: [] }] });

const content = () => {
  const doc = copy(currentDocument());
  return { title: doc.title, sections: doc.sections ?? [], comments: doc.comments.map(comment => comment.id),
    shots: doc.brollShots.map(({ name, status, origin }) => ({ name, status, origin })),
    rows: doc.rows.map(row => ({ ...row, imageRef: row.imageRef ?? undefined, updatedAt: undefined, updatedBy: undefined,
      visualText: row.visualText.replace(/data-broll-id="[^"]*"/g, 'data-broll-id="X"') })).map(copy) };
};

const INCOMING = [
  { id: "n1", audioText: "New one", visualText: "Plain", paragraphStart: true },
  { id: "n2", audioText: "New two", visualText: '<span class="broll-key" data-broll-id="shot-a" contenteditable="false">B-roll:</span> Harbour' },
  { id: "n3", audioText: "New <strong>three</strong>", visualText: '<span class="broll-key" data-broll-id="shot-b" contenteditable="false">B-roll:</span> Pier' }
];
const incoming = () => migrateRows({ schema: 5, rows: copy(INCOMING) }).rows.map((row, at) => ({ ...row, ...(at ? {} : { paragraphStart: true }) }));
const imports = replace => importRowsCommand({ replace, rows: incoming(), scan: () => "" }, sessionStamps);

for (const replace of [false, true]) test("a solo import that " + (replace ? "replaces" : "appends to") + " a joined, commented script with scenes matches legacy and is one Undo", async t => {
  openSolo(t, script(), { format4: false });
  assert.equal(runCommand(imports(replace).command).kind, "applied");
  const legacy = content();
  await tick();
  openSolo(t, script());
  const before = content();
  assert.equal(runCommand(imports(replace).command).kind, "applied");
  const after = content();
  assert.deepEqual(after.rows.map(row => row.id), [...replace ? [] : ["r1", "r2", "r3"], "n1", "n2", "n3"]);
  assert.deepEqual(after.sections, replace ? [] : before.sections);
  assert.deepEqual(after.shots.map(shot => shot.name), ["Harbour", "Pier"]);
  assert.deepEqual(after.rows, legacy.rows);
  assert.deepEqual(after.sections, legacy.sections);
  const added = currentDocument().rows.slice(-3);
  assert.equal("paragraphStart" in added[0], false, "the incoming join mark is dropped");
  assert.equal(new Set(added.map(row => row.updatedAt)).size, 1);
  assert.ok(added.every(row => row.updatedAt && typeof row.updatedBy === "string"));
  assert.equal(unsavedChanges(), true);
  assert.equal(undo().ok, true);
  assert.deepEqual(content(), before, "one Undo takes back the rows, their shots and the scene changes");
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
  assert.equal(redo().ok, true);
  assert.deepEqual(content(), after, "one Redo puts them all back");
  typeAt(splitCell("n1"), 0, "Z");
  settleBeforeCapture();
  assert.equal(textOf("n1"), "ZNew one");
});

test("a solo import with typing still buffered keeps the typing and undoes only the import", t => {
  openSolo(t, script());
  typeAt(splitCell("r2"), 4, " typed");
  assert.equal(runCommand(imports(false).command).kind, "applied");
  assert.equal(textOf("r2"), "Beta typed");
  assert.equal(currentDocument().rows.length, 6);
  assert.equal(undo().ok, true);
  assert.deepEqual([textOf("r2"), currentDocument().rows.length], ["Beta typed", 3]);
  assert.equal(undo().ok, true);
  assert.equal(textOf("r2"), "Beta");
});

for (const replace of [false, true]) test("an empty solo " + (replace ? "replace" : "append") + " import changes nothing", t => {
  openSolo(t, script());
  const before = copy(currentDocument()), seq = saveChanges(), generation = liveSession().generation();
  const empty = importRowsCommand({ replace, rows: [], scan: () => assert.fail("nothing to scan") }, sessionStamps);
  assert.equal(runCommand(empty.command).kind, "noop");
  assert.deepEqual(copy(currentDocument()), before);
  assert.deepEqual([saveChanges(), liveSession().generation(), unsavedChanges()], [seq, generation, false]);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
});

for (const replace of [false, true]) test("a solo " + (replace ? "replace" : "append") + " import is refused while editing is not allowed", t => {
  let editable = true;
  openSolo(t, script(), { capability: standaloneCapabilities(() => editable ? { allowed: true } : { allowed: false, reason: "paused" }) });
  t.mock.method(notices, "show", () => {});
  const before = copy(currentDocument()), seq = saveChanges();
  editable = false;
  const outcome = runCommand(imports(replace).command);
  assert.deepEqual([outcome.kind, outcome.reason], ["rejected", "paused"]);
  assert.deepEqual(copy(currentDocument()), before);
  assert.deepEqual([saveChanges(), unsavedChanges()], [seq, false]);
  editable = true;
  assert.equal(runCommand(imports(replace).command).kind, "applied", "the same import runs once editing is back");
});

test("the solo import dialog appends scanned B-roll and one Undo removes the rows with their records", t => {
  openSolo(t, script());
  const before = content(), dialog = importControls();
  dialog.openImportModal();
  document.querySelector('input[name="import-split"][value="twocolumn"]').checked = true;
  document.getElementById("import-textarea").value = "Visual\tAudio\nB-roll: Harbour\tFirst\nB-roll: Pier\tSecond";
  document.getElementById("import-replace").checked = false;
  document.querySelector('[data-import-scan="broll"]').checked = true;
  dialog.confirmImport();
  const added = content();
  assert.deepEqual(added.rows.slice(0, 3), before.rows);
  assert.deepEqual(added.rows.slice(3).map(row => row.audioText), ["First", "Second"]);
  assert.deepEqual(added.sections, before.sections);
  assert.deepEqual(added.shots, ["Harbour", "Pier"].map(name => ({ name, status: "unshot", origin: "script" })));
  assert.equal(undo().ok, true);
  assert.deepEqual(content(), before);
  assert.equal(redo().ok, true);
  assert.deepEqual(content(), added);
});

for (const name of ["A < B", "Harbour <wide>"]) {
  test("the solo import dialog accepts a B-roll line named " + name, async t => {
    const bring = async format4 => {
      openSolo(t, script(), { format4 });
      const told = [], show = t.mock.method(notices, "show", (...args) => { told.push(args.slice(0, 2)); }), dialog = importControls();
      dialog.openImportModal();
      document.querySelector('input[name="import-split"][value="twocolumn"]').checked = true;
      document.getElementById("import-textarea").value = "Visual\tAudio\nB-roll: " + name + "\tFirst";
      document.getElementById("import-replace").checked = false;
      document.querySelector('[data-import-scan="broll"]').checked = true;
      dialog.confirmImport();
      show.mock.restore();
      const { rows, shots } = content();
      await tick();
      return { rows: rows.map(row => [row.visualText, row.audioText]), shots, told: told.filter(([, kind]) => kind !== "ok") };
    };
    const legacy = await bring(false);
    assert.equal(legacy.rows.length, 4);
    assert.deepEqual(await bring(true), legacy);
  });
}
const conflict = fields => ({ schema: 5, title: "Theirs", docId: "doc-" + crypto.randomUUID(),
  rows: [{ id: "r1", audioText: "Hello", visualText: "Wide", imageRef: ref("a"), imageName: "Theirs", moreImages: [{ imageRef: ref("b"), name: "Second" }] }],
  sections: [{ id: "s1", name: "Porch", firstSceneId: "r1" }],
  brollShots: [newBrollShot("b1", { name: "City", origin: "list", notes: "Theirs" })],
  packaging: { thumbnails: [{ id: "k1", imageRef: ref("a"), name: "Hero", note: "Theirs", layers: {} }], titles: [{ id: "t1", text: "Theirs" }], pairs: [] },
  comments: [{ id: "c1", kind: "conflict", rowId: "r1", author: "Ada", body: "", createdAt: "2026-01-01T00:00:00Z", ...fields }] });
const recordCard = (list, id, field, conflictField) => ({ field: "record", rowId: null, conflictField, titleValue: "Mine", body: "Mine",
  conflictRecord: { list, id, field } });

const cover = doc => rowSlots(doc.rows[0])[0]?.ref.sha256 ?? null;
const items = doc => rowSlots(doc.rows[0]).map(slot => slot.ref.sha256[0] + slot.name).join(" ");
const CONFLICTS = {
  title: { fields: { field: "title", conflictField: "Title", titleValue: "Mine" }, label: "Before using your version of the title", read: doc => doc.title, value: "Mine", was: "Theirs" },
  text: { fields: { field: "audioText", conflictField: "Audio", body: "Mine <strong>now</strong>" }, label: "Before using your version of Audio",
    read: doc => doc.rows[0].audioText, value: "Mine <strong>now</strong>", was: "Hello" },
  "cleared text": { fields: { field: "visualText", conflictField: "Visual", emptyValue: true }, label: "Before using your version of Visual",
    read: doc => doc.rows[0].visualText, value: "", was: "Wide" },
  picture: { fields: { field: "visualImage", conflictField: "Picture", imageValue: ref("c") }, label: "Before using your version of Picture",
    read: cover, value: ref("c").sha256, was: ref("a").sha256, image: true },
  "picture that is also in the strip": { fields: { field: "visualImage", conflictField: "Picture", imageValue: ref("b") }, label: "Before using your version of Picture",
    read: items, value: "bSecond aTheirs", was: "aTheirs bSecond", image: true },
  "picture name": { fields: { field: "visualImage", conflictField: "Picture name “Mine”", imageValue: ref("b"), titleValue: "Mine" },
    label: "Before using your version of Picture name “Mine”", read: items, value: "aTheirs bMine", was: "aTheirs bSecond", image: true },
  "cleared picture": { fields: { field: "visualImage", conflictField: "Picture", emptyValue: true }, label: "Before using your version of Picture",
    read: cover, value: ref("b").sha256, was: ref("a").sha256, image: true },
  "B-roll note": { fields: recordCard("brollShots", "b1", "notes", "City · Note"), label: "Before using your version of City · Note",
    read: doc => doc.brollShots[0].notes, value: "Mine", was: "Theirs" },
  "cleared B-roll note": { fields: { ...recordCard("brollShots", "b1", "notes", "City · Note"), titleValue: "", body: "", emptyValue: true },
    label: "Before using your version of City · Note", read: doc => doc.brollShots[0].notes, value: "", was: "Theirs" },
  "B-roll name": { fields: recordCard("brollShots", "b1", "name", "City · Name"), label: "Before using your version of City · Name",
    read: doc => doc.brollShots[0].name, value: "Mine", was: "City" },
  "packaging title": { fields: recordCard("titles", "t1", "text", "Packaging title"), label: "Before using your version of Packaging title",
    read: doc => doc.packaging.titles[0].text, value: "Mine", was: "Theirs" },
  "thumbnail note": { fields: recordCard("thumbnails", "k1", "note", "Hero · Note"), label: "Before using your version of Hero · Note",
    read: doc => doc.packaging.thumbnails[0].note, value: "Mine", was: "Theirs" },
  "thumbnail name": { fields: recordCard("thumbnails", "k1", "name", "Hero · Name"), label: "Before using your version of Hero · Name",
    read: doc => doc.packaging.thumbnails[0].name, value: "Mine", was: "Hero" },
  "scene name": { fields: recordCard("sections", "s1", "name", "Porch · Scene name"), label: "Before using your version of Porch · Scene name",
    read: doc => doc.sections[0].name, value: "Mine", was: "Porch" }
};

const gallery = () => rowSlots(currentDocument().rows[0]).map(slot => slot.ref.sha256);

async function checkpoints(docId) {
  await tick();
  const { entries } = await historyOwner().listDocHistory(docId);
  return entries.filter(entry => entry.label.startsWith("Before using your version"));
}

for (const [name, { fields, label, read, value, was, image }] of Object.entries(CONFLICTS)) {
  test("solo conflict restore of a " + name + " keeps a checkpoint, matches legacy and is one Undo", async t => {
    openSolo(t, conflict(fields), { format4: false });
    restoreConflictValue("c1");
    const legacy = { value: read(currentDocument()), gallery: gallery(), comments: currentDocument().comments.length };
    await tick();
    openSolo(t, conflict(fields));
    const show = t.mock.method(notices, "show", () => {}), docId = currentDocument().docId, before = gallery();
    restoreConflictValue("c1");
    await tick();
    assert.deepEqual({ value: read(currentDocument()), gallery: gallery(), comments: currentDocument().comments.length }, legacy);
    assert.equal(read(currentDocument()), value);
    assert.equal(show.mock.calls.filter(call => call.arguments[1] !== "ok").length, 0);
    const kept = await checkpoints(docId);
    assert.deepEqual(kept.map(entry => entry.label), [label]);
    const saved = await historyOwner().getHistorySnapshot({ docId, id: kept[0].id });
    assert.equal(read(JSON.parse(saved.stateJson)), was, "the checkpoint holds the exact field that was replaced");
    assert.equal(undo().ok, true);
    assert.equal(read(currentDocument()), was);
    assert.deepEqual([gallery(), currentDocument().comments.map(comment => comment.id)], [before, ["c1"]]);
    assert.equal(sharedUndoRoute().actions.undo().empty, true);
    assert.equal(redo().ok, true);
    assert.deepEqual([read(currentDocument()), currentDocument().comments.length], [value, 0]);
  });

  test("a shared script " + (image ? "refuses" : "applies") + " the " + name + " conflict and keeps no local checkpoint", async t => {
    openSolo(t, conflict(fields), { format4: false });
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(() => { if (sharedSession()) hook.leave(); });
    t.mock.method(notices, "show", () => {});
    const docId = currentDocument().docId;
    assert.equal(!!nativeEditorRecords().comments.restoresImages, false);
    openCommentsPanel();
    const button = document.querySelector('#comments-list .comment-card[data-id="c1"] [data-action="restore-conflict"]');
    assert.ok(button, "the conflict card offers the restore button");
    assert.equal(button.disabled, !!image);
    restoreConflictValue("c1");
    await tick();
    assert.equal(read(currentDocument()), image ? was : value);
    assert.equal(currentDocument().comments.length, image ? 1 : 0);
    assert.deepEqual(await checkpoints(docId), []);
  });
}

for (const format4 of [true, false]) test((format4 ? "Format 4" : "legacy") + " refuses a name card whose picture is gone and keeps the card", async t => {
  openSolo(t, conflict({ field: "visualImage", conflictField: "Picture name “Mine”", imageValue: ref("d"), titleValue: "Mine" }), { format4 });
  const show = t.mock.method(notices, "show", () => {}), before = items(currentDocument());
  restoreConflictValue("c1");
  await tick();
  assert.equal(items(currentDocument()), before);
  assert.deepEqual(currentDocument().comments.map(comment => comment.id), ["c1"]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments.slice(0, 2)), [["That picture is no longer in this beat, so its name was not changed.", "warn"]]);
});

for (const format4 of [true, false]) test((format4 ? "Format 4" : "legacy") + " keeps the card of a shot that is gone, names it B-roll and exports its words", async t => {
  openSolo(t, conflict(recordCard("brollShots", "gone", "notes", "City · Note")), { format4 });
  const show = t.mock.method(notices, "show", () => {});
  openCommentsPanel();
  assert.equal(document.querySelector("#comments-list .comment-loc").textContent, "B-roll");
  restoreConflictValue("c1");
  await tick();
  assert.deepEqual(currentDocument().comments.map(comment => comment.id), ["c1"]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments.slice(0, 2)), [["That shot no longer exists.", "warn"]]);
  assert.deepEqual(commentEntries(captureExportDocument()).map(({ location, body }) => [location, body]), [["B-roll · City · Note", "Mine"]]);
});

for (const format4 of [true, false]) test((format4 ? "Format 4" : "legacy") + " keeps the card of a scene that is gone, names its place and can dismiss it", async t => {
  openSolo(t, conflict(recordCard("sections", "gone", "name", "Porch · Scene name")), { format4 });
  const show = t.mock.method(notices, "show", () => {});
  openCommentsPanel();
  assert.equal(document.querySelector("#comments-list .comment-loc").textContent, "Scenes");
  restoreConflictValue("c1");
  await tick();
  assert.deepEqual(currentDocument().comments.map(comment => comment.id), ["c1"]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments.slice(0, 2)), [["That scene no longer exists.", "warn"]]);
  assert.deepEqual(commentEntries(captureExportDocument()).map(({ location, body }) => [location, body]), [["Scenes · Porch · Scene name", "Mine"]]);
  const remove = () => document.querySelector('#comments-list .comment-card[data-id="c1"] [data-action="delete-comment"]');
  armDeleteComment(remove(), "c1");
  armDeleteComment(remove(), "c1");
  assert.deepEqual([currentDocument().comments.length, currentDocument().sections[0].name], [0, "Porch"]);
  assert.equal(undo().ok, true);
  assert.deepEqual(currentDocument().comments.map(comment => comment.id), ["c1"]);
});

for (const format4 of [true, false]) for (const [field, label] of [["name", "Name"], ["desc", "Description"]]) {
  test((format4 ? "Format 4" : "legacy") + " keeps the " + label + " card of a shot that a beat holds and says where to change it", async t => {
    const script = conflict(recordCard("brollShots", "b1", field, "City · " + label));
    script.rows[0].visualText = '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span> City<br>Wide';
    openSolo(t, script, { format4 });
    const show = t.mock.method(notices, "show", () => {}), before = copy(currentDocument().brollShots);
    restoreConflictValue("c1");
    await tick();
    assert.deepEqual(currentDocument().comments.map(comment => comment.id), ["c1"]);
    assert.deepEqual(copy(currentDocument().brollShots), before);
    assert.deepEqual(show.mock.calls.map(call => call.arguments.slice(0, 2)), [["A beat holds that shot, so change its name or description there.", "warn"]]);
  });
}

test("every solo export captures typing still in the cell and matches the live script", async t => {
  openSolo(t, { title: "Export me", rows: [{ id: "r1", audioText: "Hello", visualText: "Wide" }, { id: "r2", audioText: "Bye", visualText: "Close" }] });
  typeAt(splitCell(), 5, " typed words");
  typeAt(splitCell("r2", "visualText"), 5, " on the pier");
  const captured = captureExportDocument();
  assert.equal(projectedSession(), true);
  const pairs = currentDocument().rows.map(row => [row.visualText, row.audioText]);
  assert.deepEqual(pairs, [["Wide", "Hello typed words"], ["Close on the pier", "Bye"]]);
  assert.deepEqual(captured.beats.map(row => [row.visualText, row.audioText]), pairs);
  const read = rows => rows.map(row => [row.visualText, row.audioText]);
  assert.deepEqual(read(csvToRows(buildCsv(captured))), pairs);
  const docx = buildDocx(captured);
  const back = await docxToRows({ arrayBuffer: async () => docx.buffer });
  assert.deepEqual([back.title, read(back.rows)], ["Export me", pairs]);
  const page = standaloneHtmlFor(captured, { title: captured.title });
  for (const [name, text] of Object.entries({ page, markdown: toMarkdownDoc(captured), table: toMarkdownTableDoc(captured), text: htmlToPlainScript(captured) })) {
    for (const words of ["Export me", ...pairs.flat()]) assert.ok(text.includes(words), name + " holds " + words);
  }
  typeAt(splitCell(), 0, "Later ");
  settleBeforeCapture();
  assert.equal(captured.beats[0].audioText, "Hello typed words", "the capture does not follow later typing");
});
