import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { adoptReplacement, runCommand, sessionStamps } = await import("../bootstrap/wiring/session-owner.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { addCommentCommand, toggleResolveCommand } = await import("../application/commands/comments.ts");
const { addBeatCommand } = await import("../application/commands/rows.ts");
const { registerTagCommand } = await import("../application/commands/production-records.ts");
const { wordsPerMinuteCommand } = await import("../application/commands/document-settings.ts");
const { preferences, viewFlags } = await import("../bootstrap/wiring/preferences-owner.ts");
const { announceTagged } = await import("../features/tags/production-tags.ts");
const { replaceWithTag } = await import("../core/text/edits.ts");
const { namedTagId } = await import("../core/text/runs.ts");
const { cellEditing } = await import("../bootstrap/wiring/editor-owners.ts");
const { beatStatusCommand } = await import("../application/commands/beat-status.ts");
const { beatLengthCommand } = await import("../application/commands/beat-length.ts");
const { targetLengthCommand } = await import("../application/commands/document-settings.ts");
const { openProductionPanel } = await import("../features/tags/panels.ts");
const { sidePanels } = await import("../bootstrap/wiring/ports/panels.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const flushEdits = () => undoOwner().flush();
const { mountPanelListenersFeature, stopPanelListenersFeature } = await import("../bootstrap/wiring/panels.ts");
const writer = await import("../features/writer/writer.ts");

after(closeApp);

const el = (id) => document.getElementById(id);
const counts = () => window.__renderTest.counts();

function script() {
  return migrateRows({
    title: "Panels",
    docId: "d" + "a".repeat(32),
    rows: [
      { id: "r1", visualText: "Wide", audioText: "One two three four five six seven eight nine ten eleven twelve.", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Four five.", status: "todo" }
    ]
  });
}

function open() {
  if (viewFlags().writerOpen()) writer.closeWriter();
  adoptReplacement(script());
  flushEdits();
  window.__renderTest.reset();
}

function comment(id) {
  return {
    id: id, rowId: "r1", field: "audioText", quote: "One", body: "Check this", author: "Rae",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", resolved: false, replies: []
  };
}

test("a comment added through the session updates the comments count and list with no direct call", () => {
  open();
  assert.equal(el("comments-badge").hidden, true);
  runCommand(addCommentCommand(comment("c1")));
  assert.equal(el("comments-badge").hidden, false);
  assert.equal(el("comments-badge").textContent, "1");
  runCommand(toggleResolveCommand("c1", sessionStamps));
  assert.equal(el("comments-badge").hidden, true);
});

test("an opened document paints the comments count and the stats chips once", () => {
  open();
  adoptReplacement(migrateRows({ title: "Arrived", comments: [comment("c2")], rows: [{ id: "a1", visualText: "", audioText: "Here it is.", status: "todo" }] }));
  assert.equal(el("comments-badge").hidden, false);
  assert.ok(el("runtime-chip").textContent.length > 0);
  assert.equal(counts().render, 1);
});

test("the tag count follows a tag registered through the session, without a whole-screen paint", () => {
  open();
  runCommand(registerTagCommand({ cat: "prop", name: "Lamp" }));
  assert.equal(counts().render, 0);
  assert.equal(el("production-badge").hidden, false);
});

test("an open writer repaints from a scene added through the session", () => {
  open();
  writer.openWriter();
  assert.equal(document.querySelectorAll("#writer-doc .wr-beat").length > 0, true);
  const before = el("wr-scenes").textContent;
  runCommand(addBeatCommand("r1", "w1", sessionStamps));
  assert.equal(el("wr-scenes").textContent, String(Number(before) + 1));
  writer.closeWriter();
});

test("a reading-speed change that repaints the screen refreshes the length chips with no direct call", () => {
  open();
  const before = el("length-status").textContent;
  runCommand(wordsPerMinuteCommand(60));
  assert.notEqual(el("length-status").textContent, before);
});

test("tagging text with an existing tag refreshes the open production panel with no direct call", () => {
  open();
  runCommand(registerTagCommand({ cat: "prop", name: "Lamp" }));
  openProductionPanel();
  document.querySelector('#production-modes [data-group="cat"]').click();
  const list = el("production-list");
  assert.equal(list.innerHTML.includes("tag-orphan-badge"), true);
  const cellEl = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  cellEditing().edit(cellEl, (cell) => {
    const r = replaceWithTag(cell, 0, 3, "One", namedTagId("prop", "Lamp"));
    return { cell: r.cell, sel: { from: r.end, to: r.end }, records: { tags: [{ cat: "prop", name: "Lamp" }] } };
  });
  flushEdits();
  announceTagged();
  const after = list.innerHTML;
  sidePanels().close("production-panel");
  assert.equal(after.includes("tag-orphan-badge"), false);
});

test("a clock preference change repaints the open comments list", () => {
  open();
  runCommand(addCommentCommand(comment("c4")));
  const list = el("comments-list");
  list.innerHTML = "stale";
  preferences().setClock(preferences().clock() === "24" ? "12" : "24");
  assert.notEqual(list.innerHTML, "stale");
});

test("status, scene length and target length changes update the length chips with no direct call", () => {
  open();
  const chip = () => el("length-status").textContent;
  const seen = [chip()];
  runCommand(beatLengthCommand("r2", 600, sessionStamps));
  seen.push(chip());
  assert.notEqual(seen[1], seen[0]);
  runCommand(targetLengthCommand(60));
  seen.push(chip());
  assert.notEqual(seen[2], seen[1]);
  assert.equal(el("progress-chip").hidden, true);
  runCommand(beatStatusCommand("r1", sessionStamps));
  runCommand(beatStatusCommand("r1", sessionStamps));
  assert.equal(el("progress-chip").hidden, false);
  assert.equal(el("progress-text").textContent, "1/2 filmed");
});

test("the panel listeners stop when the feature is stopped", () => {
  open();
  stopPanelListenersFeature();
  runCommand(addCommentCommand(comment("c3")));
  assert.equal(el("comments-badge").hidden, true);
  mountPanelListenersFeature();
});
