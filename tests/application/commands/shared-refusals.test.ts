import test from "node:test";
import assert from "node:assert/strict";
import type { Command, DocumentView, Replay, Stamp } from "../../../src/application/session/document-session.ts";
import { cellRuns, cellTextCommand } from "../../../src/application/commands/cell-text.ts";
import { moveBeatCommand, moveBeatsCommand, shiftBeatsCommand, swapBeatsCommand } from "../../../src/application/commands/rows.ts";
import { addSceneCommand, moveSceneCommand, renameSceneCommand } from "../../../src/application/commands/scenes.ts";
import { pasteBeatsCommand } from "../../../src/application/commands/beats.ts";
import { importRowsCommand } from "../../../src/application/commands/import-rows.ts";
import { restoreConflictCommand } from "../../../src/application/commands/comments.ts";
import { fileTitleCommand, titleCommand } from "../../../src/application/commands/title.ts";
import { documentIdStamp, editStamp } from "../../../src/application/commands/save-stamps.ts";
import { initializeFlowParagraphs, standaloneFlowCommand } from "../../../src/application/commands/flow.ts";
import { rewriteCellsCommand } from "../../../src/application/commands/document-edit.ts";
import { renameTagCommand, retagCommand, tagCellsCommand } from "../../../src/application/commands/production-records.ts";
import { createSessionCapabilities } from "../../../src/application/session/capabilities.ts";
import { SHARED_SESSION_DISABLED } from "../../../src/application/session/ports.ts";
import { sharedCommandRefusalNotice } from "../../../src/bootstrap/wiring/ports/shared-command-notices.ts";
import { beatPos, caretAt, typeWithMarks } from "../../../src/core/flow/flow.ts";
import type { FlowDoc } from "../../../src/core/flow/flow.ts";
import { builderOperationCoverage } from "../../core/collab/coverage-fixture.ts";
import { createFlowLoadRuntime } from "../../core/flow/load.ts";
import { fakeReplica, sharedHarness } from "../session/shared-session-support.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeNotices } from "../../features/fakes.ts";

const replicaOf = (raw: Record<string, unknown>) => fakeReplica(migrateRows(raw, fakeMigration().ports));
const runtime = createFlowLoadRuntime();
const stamps = { clock: { nowIso: () => "2026-11-13T12:00:00.000Z" }, editor: { name: () => "Editor" } };
const text = { ...stamps, cells: runtime.cells };
const rewrites = () => [{ rowId: "R1", field: "visualText", html: "Changed" }];
const paragraph = () => {};
const flowEdit = (doc: FlowDoc) => typeWithMarks(doc, beatPos("R1", 1), "Z", {}, runtime.ports);
const asCommand = (task: Replay | Stamp): Command => ({ name: task.name, needs: "nothing", plan: doc => task.plan(runtime.load(doc)) });
const factories: Record<string, (doc: DocumentView) => Command> = {
  cellTextCommand: () => cellTextCommand("R1", "audioText", cellRuns([{ text: "Changed", marks: {} }]), text),
  moveBeatCommand: () => moveBeatCommand("R1", "R2", true),
  moveBeatsCommand: () => moveBeatsCommand(["R1"], "R2", true),
  shiftBeatsCommand: () => shiftBeatsCommand(["R1"], 1),
  swapBeatsCommand: () => swapBeatsCommand("R1", 1),
  moveSceneCommand: () => moveSceneCommand("H1", "H2", true),
  addSceneCommand: () => addSceneCommand("R2", "H3", "New scene"),
  renameSceneCommand: () => renameSceneCommand("H1", "Changed"),
  pasteBeatsCommand: () => pasteBeatsCommand({ plan: () => ({ inserted: ["R3"], replaced: null, title: false, saveNow: true }), apply: () => { assert.fail("paste wrote"); } }),
  titleCommand: () => titleCommand("Changed"),
  fileTitleCommand: doc => fileTitleCommand({ before: { title: doc.title, titleOrigin: doc.titleOrigin, titleVersion: doc.titleVersion }, title: "Changed", titleOrigin: "file", titleVersion: undefined }),
  tagCellsCommand: () => tagCellsCommand("tag", rewrites, { cat: "prop", name: "Cup" }, stamps),
  retagCommand: () => retagCommand(rewrites, stamps),
  renameTagCommand: () => renameTagCommand({ cat: "prop", name: "Cup" }, "Mug", () => ({ rewrites: rewrites(), updated: 1, blocked: null, cascade: [] }), stamps),
  rewriteCellsCommand: () => rewriteCellsCommand("rewrite", rewrites, stamps, { needs: "edit", stamped: true }),
  importRowsCommand: () => importRowsCommand({ rows: [{ id: "R3", audioText: "Imported" }], replace: false, scan: () => { assert.fail("import scanned"); } }, stamps).command,
  restoreConflictCommand: () => restoreConflictCommand("C1", { kind: "title", title: "Changed" }, stamps),
  editStamp: () => asCommand(editStamp({ rev: 7, lastEditedAt: "later", lastEditedBy: "Editor" })),
  documentIdStamp: () => asCommand(documentIdStamp(null, "new-id")),
  initializeFlowParagraphs: () => asCommand(initializeFlowParagraphs(runtime.ports, () => true, paragraph)),
  standaloneFlowCommand: () => standaloneFlowCommand("type", flowEdit, stamps, caretAt(beatPos("R1", 1)))
};

const refused = builderOperationCoverage.filter(row => row[0] !== "createBulkTagRows" && (row.shared === "refuse" || row.shared === "could not classify"));

test("C5d refusal cases cover the existing builder decision table exactly", () => {
  assert.deepEqual(Object.keys(factories).sort(), refused.map(row => row[0]).sort());
});

test("rule 73: each refused builder warns once, preserves the replica document and records no standalone undo", () => {
  for (const [builder] of refused) {
    const replica = replicaOf({ title: "Title", rows: [{ id: "R1", audioText: "abc" }, { id: "R2", audioText: "def" }],
      sections: [{ id: "H1", name: "First", firstSceneId: "R1" }], comments: [{ id: "C1", rowId: "R1", field: "audioText", body: "Conflict" }] });
    const notices = fakeNotices();
    const h = sharedHarness(replica.port, { refused: sharedCommandRefusalNotice(notices.notices) });
    try {
      const before = replica.port.project();
      const doc = h.session.read(doc => doc); assert.ok(doc);
      const make = factories[builder]; assert.ok(make);
      const outcome = h.session.run(make(doc));
      assert.equal(outcome.kind, "rejected", builder);
      assert.deepEqual(notices.shown.map(item => [item.message, item.kind]), [["This is not available in a shared session yet.", "warn"]]);
      assert.deepEqual(replica.port.project(), before);
      assert.deepEqual([h.undo, h.published], [[], []]);
      assert.equal(h.session.generation(), 0);
    } finally { h.session.dispose(); }
  }
});

const MOVES: Readonly<Record<string, () => Command>> = {
  moveBeatCommand: () => moveBeatCommand("R1", "R2", true),
  moveBeatsCommand: () => moveBeatsCommand(["R1"], "R2", true),
  shiftBeatsCommand: () => shiftBeatsCommand(["R1"], 1),
  swapBeatsCommand: () => swapBeatsCommand("R1", 1),
  "swapBeatsCommand at an absent beat": () => swapBeatsCommand("absent", 1),
  moveSceneCommand: () => moveSceneCommand("H1", "H2", true)
};

for (const [name, make] of Object.entries(MOVES)) {
  test(`D23: ${name} asks moves before it plans, and its reason reaches the notice as written`, () => {
    const allowed = () => ({ allowed: true }) as const;
    const doc = migrateRows({ rows: [{ id: "R1", audioText: "abc" }, { id: "R2", audioText: "def" }], sections: [{ id: "H1", name: "First", firstSceneId: "R1" }] }, fakeMigration().ports);
    const plan = make().plan(doc, createSessionCapabilities("shared", { edit: allowed, comment: allowed }));
    assert.deepEqual(plan && "refused" in plan ? plan : "not refused", { refused: SHARED_SESSION_DISABLED.moves });
    const notices = fakeNotices();
    sharedCommandRefusalNotice(notices.notices)(SHARED_SESSION_DISABLED.moves);
    assert.deepEqual(notices.shown.map(item => [item.message, item.kind]), [[SHARED_SESSION_DISABLED.moves, "warn"]]);
  });
}

for (const reason of ["flow-clipboard-records-unavailable", "move-in-shared-session", "unhandled-kind", "flow-operations-empty", "flow-operations-unavailable", "visual-selection-unavailable", "buffer-heading-changed"]) {
  test(`rule 73: named refusal ${reason} maps to the warning sentence once`, () => {
    const replica = replicaOf({ rows: [{ id: "R1", audioText: "abc" }] });
    const notices = fakeNotices();
    const h = sharedHarness(replica.port, { refused: sharedCommandRefusalNotice(notices.notices) });
    try {
      const before = replica.port.project();
      assert.deepEqual(h.session.refuse(reason), { kind: "rejected", reason, notified: true });
      assert.deepEqual(notices.shown.map(item => [item.message, item.kind]), [["This is not available in a shared session yet.", "warn"]]);
      assert.deepEqual(replica.port.project(), before);
      assert.deepEqual(h.undo, []);
    } finally { h.session.dispose(); }
  });
}
