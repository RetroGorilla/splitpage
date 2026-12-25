import "../../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createUndo } from "../../../../src/application/editing/undo/undo.ts";
import type { UndoPorts } from "../../../../src/application/editing/undo/undo.ts";
import { planSteps } from "../../../../src/application/editing/undo/history.ts";
import type { UndoState } from "../../../../src/application/editing/undo/history.ts";
import type { ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cellRuns } from "../../../../src/test/_cell-runs.mjs";
import { beatPos, caretAt } from "../../../../src/core/flow/flow.ts";
import { initializeFlowParagraphs } from "../../../../src/application/commands/flow.ts";

function setup() {
  const doc: ValidatedDocument = migrateRows({ title: "Owner", rows: [{ id: "r1", visualText: "", audioText: "a" }] });
  let held: ValidatedDocument | null = doc;
  const ports: UndoPorts = {
    held: () => held,
    epoch: () => 1,
    runs: cellRuns,
    now: () => 1000,
    cleared: () => {}
  };
  const owner = createUndo(ports);
  owner.track();
  return {
    owner,
    doc: () => doc,
    drop: () => { held = null; }
  };
}

function typeInto(doc: ValidatedDocument, text: string): void {
  Object.assign((doc.rows as unknown as { audioText: string }[])[0] as object, { audioText: text });
}

function initializeParagraphs(u: ReturnType<typeof setup>): void {
  const initialization = initializeFlowParagraphs({ cells: cellRuns, newId: () => "unused", hasVisual: () => false },
    () => true, starts => { u.owner.settleAfterApply(starts); });
  const plan = initialization.plan(u.doc());
  assert.ok(plan && !("refused" in plan));
  plan.apply(u.doc());
  plan.settle();
}

test("first-open initialization preserves split undo and redo without weakening changed-content refusal", () => {
  for (const changed of [false, true]) {
    const u = setup();
    typeInto(u.doc(), "Alpha.Bravo");
    u.owner.reset();
    typeInto(u.doc(), "Alpha.");
    u.doc().rows.push({ ...u.doc().rows[0], id: "r2", audioText: "Bravo" } as ValidatedDocument["rows"][number]);
    u.owner.noteEdit();
    u.owner.flush();
    initializeParagraphs(u);
    assert.deepEqual(u.owner.sizes(), { undo: 1, redo: 0 });
    if (changed) {
      Object.assign(u.doc().rows[1] as object, { audioText: "Remote bravo" });
      const refused = u.owner.undo();
      assert.equal(refused.ok, false);
      assert.ok("reason" in refused && refused.reason === "that beat has changed since");
      assert.equal(u.doc().rows[1]?.audioText, "Remote bravo");
    } else {
      assert.equal(u.owner.undo().ok, true);
      assert.equal(u.doc().rows.length, 1);
      assert.equal(u.doc().rows[0]?.audioText, "Alpha.Bravo");
      assert.equal(u.doc().paragraphsDecided, true);
      assert.deepEqual(u.owner.sizes(), { undo: 0, redo: 1 });
      assert.equal(u.owner.redo().ok, true);
      assert.equal(u.doc().rows[1]?.audioText, "Bravo");
      assert.equal(u.doc().rows[1]?.paragraphStart, true);
      assert.equal(u.doc().paragraphsDecided, true);
    }
  }
});

test("initialization keeps redo deletion snapshots and the older split in replay order", () => {
  const u = setup();
  typeInto(u.doc(), "Alpha.Bravo");
  u.owner.reset();
  typeInto(u.doc(), "Alpha.");
  u.doc().rows.push({ ...u.doc().rows[0], id: "r2", audioText: "Bravo" } as ValidatedDocument["rows"][number]);
  u.owner.noteEdit();
  u.owner.flush();
  u.doc().rows.pop();
  u.owner.noteEdit();
  u.owner.flush();
  assert.equal(u.owner.undo().ok, true);
  initializeParagraphs(u);
  assert.deepEqual(u.owner.sizes(), { undo: 1, redo: 1 });
  assert.equal(u.owner.redo().ok, true);
  assert.equal(u.doc().rows.length, 1);
  assert.equal(u.owner.undo().ok, true);
  assert.equal(u.doc().rows[1]?.paragraphStart, true);
  assert.equal(u.owner.undo().ok, true);
  assert.equal(u.doc().rows[0]?.audioText, "Alpha.Bravo");
  assert.equal(u.doc().paragraphsDecided, true);
});

test("initialization preserves earlier paragraph edits at their own history boundaries", () => {
  const u = setup();
  typeInto(u.doc(), "Alpha.");
  u.doc().rows.push({ ...u.doc().rows[0], id: "r2", audioText: "Bravo" } as ValidatedDocument["rows"][number]);
  u.owner.reset();
  const row = u.doc().rows[1];
  assert.ok(row);
  row.paragraphStart = true;
  u.owner.noteEdit();
  u.owner.flush();
  delete row.paragraphStart;
  u.owner.noteEdit();
  u.owner.flush();
  initializeParagraphs(u);
  assert.deepEqual(u.owner.sizes(), { undo: 2, redo: 0 });
  assert.equal(u.owner.undo().ok, true);
  assert.equal(row.paragraphStart, true);
  assert.equal(u.owner.undo().ok, true);
  assert.equal(row.paragraphStart, undefined);
  assert.equal(u.owner.redo().ok, true);
  assert.equal(u.owner.redo().ok, true);
  assert.equal(row.paragraphStart, true);
  assert.equal(u.doc().paragraphsDecided, true);
});

test("flow selections belong to their undo entry, survive replay and do not coalesce with native typing", () => {
  const u = setup();
  const selection = { before: { anchor: beatPos("r1", 1), head: beatPos("r1", 0) }, after: caretAt(beatPos("r1", 2)) };
  typeInto(u.doc(), "ab");
  u.owner.noteEdit(selection);
  u.owner.flush();
  assert.deepEqual(u.owner.last()?.selection, selection);
  typeInto(u.doc(), "abc");
  u.owner.noteEdit();
  u.owner.flush();
  assert.deepEqual(u.owner.sizes(), { undo: 2, redo: 0 });
  assert.equal(u.owner.last()?.selection, undefined);
  u.owner.undo();
  u.owner.undo();
  assert.deepEqual(u.owner.nextRedo()?.selection, selection);
  u.owner.redo();
  assert.deepEqual(u.owner.last()?.selection, selection);
  u.owner.reset();
  assert.equal(u.owner.last(), null);
});

test("initialization stops rebasing at the nearest paragraph transition across off-on-off history", () => {
  const u = setup();
  typeInto(u.doc(), "Alpha.");
  u.doc().rows.push({ ...u.doc().rows[0], id: "r2", audioText: "Bravo", paragraphStart: true } as ValidatedDocument["rows"][number]);
  u.owner.reset();
  const row = u.doc().rows[1];
  assert.ok(row);
  for (const start of [false, true, false]) {
    if (start) row.paragraphStart = true; else delete row.paragraphStart;
    u.owner.noteEdit();
    u.owner.flush();
  }
  initializeParagraphs(u);
  assert.deepEqual(u.owner.sizes(), { undo: 3, redo: 0 });
  for (const [index, expected] of [true, undefined, true].entries()) {
    assert.equal(u.owner.undo().ok, true, "paragraph undo " + (index + 1));
    assert.equal(row.paragraphStart, expected);
    assert.equal(u.doc().paragraphsDecided, true);
    assert.deepEqual(u.owner.sizes(), { undo: 2 - index, redo: index + 1 });
  }
  for (const expected of [undefined, true, true]) {
    assert.equal(u.owner.redo().ok, true);
    assert.equal(row.paragraphStart, expected);
  }
  assert.deepEqual(u.owner.sizes(), { undo: 3, redo: 0 });
});

test("undo owner: a reported edit is recorded on flush, and undo replays it through the unrouted runner", () => {
  const u = setup();
  typeInto(u.doc(), "ab");
  u.owner.noteEdit();
  u.owner.flush();
  assert.deepEqual(u.owner.sizes(), { undo: 1, redo: 0 });
  const result = u.owner.undo();
  assert.equal(result.ok, true);
  assert.equal((u.doc().rows[0] as { audioText: string }).audioText, "a");
  assert.deepEqual(u.owner.sizes(), { undo: 0, redo: 1 });
});

test("undo owner: an edit that was not reported moves the base without recording a step", () => {
  const u = setup();
  typeInto(u.doc(), "ab");
  u.owner.flush();
  assert.deepEqual(u.owner.sizes(), { undo: 0, redo: 0 });
});

test("undo owner: without a held document undo is empty and nothing is replayed", () => {
  const u = setup();
  u.drop();
  assert.deepEqual(u.owner.undo(), { ok: false, empty: true });
});

test("undo owner: routed replays run through the route and the route's uninstall restores the unrouted runner", () => {
  const u = setup();
  const ran: string[] = [];
  const unroute = u.owner.routeReplays(() => { ran.push("routed"); return { kind: "noop" }; }, null);
  typeInto(u.doc(), "ab");
  u.owner.noteEdit();
  u.owner.flush();
  assert.deepEqual(u.owner.undo(), { ok: false, empty: true });
  assert.deepEqual(ran, ["routed"]);
  unroute();
  assert.equal(u.owner.undo().ok, true);
  assert.deepEqual(ran, ["routed"]);
});

test("undo owner: configure installs hooks and its release puts the previous ones back", () => {
  const u = setup();
  const heard: string[] = [];
  const release = u.owner.configure({ afterApply: (_steps, dir) => { heard.push(dir); } });
  typeInto(u.doc(), "ab");
  u.owner.noteEdit();
  u.owner.flush();
  u.owner.undo();
  release();
  u.owner.redo();
  assert.deepEqual(heard, ["undo"]);
});

test("hold stops undo and redo until released, and reset leaves nothing to bring back, not even entries the limit pushed out behind a redo", () => {
  const u = setup();
  const row = (u.doc().rows as unknown as { imageLinks?: unknown }[])[0] as { imageLinks?: unknown };
  const step = () => { u.owner.noteEdit(); u.owner.flush(); u.owner.breakCoalescing(); };
  row.imageLinks = [{ name: "a.mp4", location: { kind: "bundled", name: "a.mp4" } }];
  step();
  row.imageLinks = [];
  step();
  for (let i = 0; i < 200; i++) { typeInto(u.doc(), "take " + i); step(); }
  assert.deepEqual(u.owner.sizes(), { undo: 200, redo: 0 });
  assert.equal(u.owner.undo().ok, true);
  assert.equal(u.owner.undo().ok, true);
  assert.deepEqual(u.owner.sizes(), { undo: 198, redo: 2 }, "the two link edits now sit only behind the two redo entries");
  const text = u.doc().rows[0]?.audioText;
  const release = u.owner.hold();
  const other = u.owner.hold();
  assert.deepEqual(u.owner.undo(), { ok: false, empty: true });
  assert.deepEqual(u.owner.redo(), { ok: false, empty: true });
  assert.equal(u.doc().rows[0]?.audioText, text, "a held undo changes nothing");
  release();
  release();
  assert.deepEqual(u.owner.undo(), { ok: false, empty: true }, "a second release of one hold leaves the other in place");
  other();
  assert.deepEqual(u.owner.sizes(), { undo: 198, redo: 2 });
  assert.equal(u.owner.redo().ok, true, "released, undo and redo work again");
  u.owner.reset();
  assert.deepEqual(u.owner.sizes(), { undo: 0, redo: 0 });
  for (let i = 0; i < 4; i++) { u.owner.redo(); u.owner.undo(); }
  assert.deepEqual(row.imageLinks, [], "no redo or undo brings the bundled link back after reset");
});


const insertion = { rowId: "r1", field: "audioText", before: 1, after: 2, data: "a" };

test("grouped insertions remember the first and last gestures even when the caret moves", () => {
  for (const second of [0, 2]) {
    const { owner, doc } = setup();
    typeInto(doc(), "aa");
    owner.noteEdit(undefined, insertion);
    owner.flush();
    typeInto(doc(), "aaa");
    owner.noteEdit(undefined, { ...insertion, before: second, after: second + 1 });
    owner.flush();
    assert.deepEqual(owner.sizes(), { undo: 1, redo: 0 });
    const undo = owner.undo();
    assert.ok(undo.ok && undo.offset === 1);
    assert.equal(doc().rows[0]?.audioText, "a");
    const redo = owner.redo();
    assert.ok(redo.ok && redo.offset === second + 1);
    assert.equal(doc().rows[0]?.audioText, "aaa");
  }
});

test("a whole styled run verifies the deletion offset only if the surrounding marks survive", () => {
  for (const [after, expected] of [["ac", 1], ["a<strong>c</strong>", undefined], ["ad", undefined]] as const) {
    const { owner, doc } = setup();
    typeInto(doc(), "a<strong>b</strong>c");
    owner.reset();
    typeInto(doc(), after);
    owner.noteEdit(undefined, { ...insertion, inverse: true, before: 1, after: 1, data: "b" });
    const undo = owner.undo();
    assert.ok(undo.ok);
    assert.equal(undo.offset, expected);
    assert.equal(doc().rows[0]?.audioText, "a<strong>b</strong>c");
    const redo = owner.redo();
    assert.ok(redo.ok);
    assert.equal(redo.offset, expected);
    assert.equal(doc().rows[0]?.audioText, after);
  }
});

test("forward and backward deletion restore their own carets only for verified text", () => {
  for (const [before, data, expected] of [[1, "a", 1], [2, "a", 2], [3, "a", undefined], [1, "b", undefined]] as const) {
    const { owner, doc } = setup();
    typeInto(doc(), "aaa");
    owner.reset();
    typeInto(doc(), "aa");
    owner.noteEdit(undefined, { ...insertion, inverse: true, before, after: 1, data });
    const undo = owner.undo();
    assert.ok(undo.ok);
    assert.equal(undo.offset, expected);
    assert.equal(doc().rows[0]?.audioText, "aaa");
    const redo = owner.redo();
    assert.ok(redo.ok);
    assert.equal(redo.offset, expected === undefined ? undefined : 1);
    assert.equal(doc().rows[0]?.audioText, "aa");
  }
});

test("unverified or mixed insertions never supply a partial caret", () => {
  for (const invalid of [undefined, { ...insertion, rowId: "other" }, { ...insertion, field: "visualText" },
    { ...insertion, data: "b" }, { ...insertion, after: 3 }]) {
    const { owner, doc } = setup();
    typeInto(doc(), "aa");
    owner.noteEdit(undefined, insertion);
    owner.flush();
    typeInto(doc(), "aaa");
    owner.noteEdit(undefined, invalid);
    owner.flush();
    typeInto(doc(), "aaaa");
    owner.noteEdit(undefined, insertion);
    const undo = owner.undo();
    assert.ok(undo.ok && undo.offset === undefined);
    assert.equal(doc().rows[0]?.audioText, "a");
  }
});

test("ambiguous batches, formatting changes and rebased replay fall back", () => {
  for (const mode of ["batch", "marks", "rebase"]) {
    const { owner, doc } = setup();
    typeInto(doc(), "abc def");
    owner.reset();
    typeInto(doc(), mode === "marks" ? "<b>aa</b>bc def" : "aabc def");
    owner.noteEdit(undefined, insertion);
    if (mode === "batch") owner.noteEdit();
    owner.flush();
    if (mode === "rebase") typeInto(doc(), "aabc def!");
    const undo = owner.undo();
    assert.ok(undo.ok && undo.offset === undefined, mode);
    const redo = owner.redo();
    assert.ok(redo.ok && redo.offset === undefined, mode);
  }
});

test("amending a typing entry discards its insertion endpoints", () => {
  const { owner, doc } = setup();
  typeInto(doc(), "aa");
  owner.noteEdit(undefined, insertion);
  const entry = owner.last();
  assert.equal(entry?.insertionStart, 1);
  assert.ok(owner.foldIntoEdit(entry, step => step.op === "rowField" && step.key === "audioText", draft => {
    const row = draft.rows[0];
    if (!row) return false;
    row["audioText"] = "aaa";
    return true;
  }));
  const undo = owner.undo();
  assert.ok(undo.ok && undo.offset === undefined);
  assert.equal(doc().rows[0]?.audioText, "a");
  const redo = owner.redo();
  assert.ok(redo.ok && redo.offset === undefined);
  assert.equal(doc().rows[0]?.audioText, "aaa");
});

test("a tag elsewhere leaves the verified Delete caret intact, and a deletion inside a protected name falls back", () => {
  const tag = (name: string) => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug">' + name + '</span>';
  for (const [from, to, expected] of [["a<strong>b</strong>" + tag("Mug"), "a" + tag("Mug"), 1], [tag("Mbug"), tag("Mug"), undefined]] as const) {
    const { owner, doc } = setup();
    typeInto(doc(), from);
    owner.reset();
    typeInto(doc(), to);
    owner.noteEdit(undefined, { ...insertion, inverse: true, before: 1, after: 1, data: "b" });
    assert.equal(owner.last()?.insertionStart, expected);
  }
});

test("a reported insertion inside a protected name or a surrogate pair never overrides replay", () => {
  const tag = (name: string) => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug">' + name + '</span>';
  for (const [from, to] of [[tag("Mug"), tag("Maug")], ["\u{1f600}", "\ud83da\ude00"]] as const) {
    const { owner, doc } = setup();
    typeInto(doc(), from);
    owner.reset();
    typeInto(doc(), to);
    owner.noteEdit(undefined, insertion);
    assert.equal(owner.last()?.insertionStart, undefined);
  }
});

test("a changed document field with no list merger is not replayed, even one named like an object member", () => {
  for (const key of ["toString", "constructor"]) {
    const state = { rows: [], [key]: "changed" } as unknown as UndoState;
    const planned = planSteps(cellRuns, state, [{ op: "docField", key, before: "was", after: "set" }]);
    assert.deepEqual(planned, { ok: false, reason: "it has changed since" });
  }
});
