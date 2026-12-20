import "../../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { changedBetween, cosmetic, createUndoHistory, diffStates } from "../../../../src/application/editing/undo/history.ts";
import type { CellMark, UndoState } from "../../../../src/application/editing/undo/history.ts";
import { createUndo } from "../../../../src/application/editing/undo/undo.ts";
import type { Undo } from "../../../../src/application/editing/undo/undo.ts";
import { WHOLE_DOCUMENT, cellEdit, changeSet } from "../../../../src/application/session/change-set.ts";
import type { ChangeSet } from "../../../../src/application/session/change-set.ts";
import { createDocumentSession } from "../../../../src/application/session/document-session.ts";
import type { DocumentSession } from "../../../../src/application/session/document-session.ts";
import { createSessionCapabilities } from "../../../../src/application/session/capabilities.ts";
import type { TextInsertion } from "../../../../src/application/session/ports.ts";
import { beatPos, caretAt } from "../../../../src/core/flow/flow.ts";
import type { FlowSelectionPair } from "../../../../src/core/flow/flow.ts";
import { applySteps } from "../../../../src/core/text/steps.ts";
import type { Step } from "../../../../src/core/text/steps.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cellRuns } from "../../../../src/test/_cell-runs.mjs";

type Bag = Record<string, unknown>;
type Owner = Pick<Undo, "adopt" | "flush" | "noteRemote" | "absorbRemote" | "breakCoalescing" | "sizes" | "last" | "nextRedo" | "compositionMark" | "dropEmptySince" | "undo" | "redo"> & {
  readonly record: (changes: ChangeSet, selection?: FlowSelectionPair, insertion?: TextInsertion) => void;
};
interface Counts { fast: number; full: number }

const TEXT = ["audioText", "visualText"];
const STAMPS = ["updatedAt", "updatedBy"];
const SEEDS = 60;
const OPS = 60;

function copy<T>(value: T): T { return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T; }

function oneCellSteps(base: UndoState, live: UndoState, reported: readonly ChangeSet[]): Step[] | null {
  let rowId: string | null = null, key: string | null = null;
  for (const c of reported) {
    if (c.whole || c.rowsInserted.length || c.rowsRemoved.length || c.rowsMoved || c.runsMoved || c.docFields.length) return null;
    for (const cell of c.cells) {
      if (cell.rowId === null || cell.field === null) return null;
      if (STAMPS.includes(cell.field)) continue;
      if (!TEXT.includes(cell.field) || rowId !== null && (rowId !== cell.rowId || key !== cell.field)) return null;
      rowId = cell.rowId;
      key = cell.field;
    }
  }
  if (rowId === null || key === null) return null;
  const was = base.rows.filter(r => r.id === rowId), now = live.rows.filter(r => r.id === rowId);
  if (was.length !== 1 || now.length !== 1) return null;
  const before = was[0]?.[key], after = now[0]?.[key];
  if (typeof before !== "string" || typeof after !== "string") return null;
  return before === after ? [] : [{ op: "rowField", rowId, key, before, after }];
}

function fullDiffOwner(session: () => DocumentSession, now: () => number): Owner {
  const undo = createUndo({ held: () => session().held(), epoch: () => session().epoch(), runs: cellRuns, now, cleared: () => {} });
  undo.routeReplays(task => session().replay(task), null, task => session().amend(task));
  return { ...undo, record: (_changes, selection, insertion) => { undo.noteEdit(selection, insertion); } };
}

function oneCellOwner(session: () => DocumentSession, now: () => number, counts: Counts): Owner {
  const history = createUndoHistory(cellRuns);
  let base: UndoState | null = null, tracked: UndoState | null = null;
  let reported: ChangeSet[] = [], applying = false;
  let selection: FlowSelectionPair | undefined, insertion: TextInsertion | undefined;
  const held = () => session().held() as unknown as UndoState | null;
  function restart(doc: UndoState | null | undefined): void {
    history.clear();
    reported = [];
    tracked = doc || null;
    base = copy(tracked);
  }
  function flush(): void {
    const changes = reported, pair = selection, typed = insertion;
    reported = [];
    selection = undefined;
    insertion = undefined;
    if (applying) return;
    const live = held();
    if (!live || live !== tracked || !base) { restart(live); return; }
    const reference = diffStates(base, live);
    const narrow = oneCellSteps(base, live, changes);
    if (narrow) {
      counts.fast++;
      assert.deepEqual(narrow, reference, "the one-cell steps are the full diff's steps");
    } else if (changes.length) counts.full++;
    const steps = narrow ?? reference, content = steps.filter(s => !cosmetic(cellRuns, s));
    if (changes.length && content.length) history.record(content, now(), pair, typed);
    base = applySteps(base, steps);
  }
  function replay(dir: "undo" | "redo"): ReturnType<Undo["undo"]> {
    flush();
    const state = held();
    const ready = state && history.prepare(dir, state);
    if (!ready) return { ok: false, empty: true };
    if (ready.refused !== undefined) {
      ready.drop();
      base = copy(state);
      return { ok: false, reason: ready.refused, steps: ready.steps };
    }
    const seen: { result: ReturnType<Undo["undo"]> | null } = { result: null };
    applying = true;
    try {
      session().replay({ name: dir, plan: () => ({ changes: ready.changes, apply: ready.write, settle: () => { base = copy(state); seen.result = ready.finish(); } }) });
    } finally { applying = false; }
    assert.ok(seen.result);
    return seen.result;
  }
  return {
    record: (changes, pair, typed) => {
      if (reported.length) insertion = undefined;
      else { selection = pair; insertion = typed; }
      const first = !reported.length;
      reported.push(changes);
      if (first && pair) flush();
    },
    adopt: doc => { if ((doc || null) !== tracked) restart(doc); },
    flush,
    noteRemote: next => {
      flush();
      if (!next) { restart(null); return; }
      if (base) history.forget(changedBetween(base, next));
      tracked = next;
      base = copy(next);
    },
    absorbRemote: () => { restart(held()); },
    breakCoalescing: () => { flush(); history.breakCoalescing(); },
    sizes: history.sizes,
    last: () => { flush(); return history.top(); },
    nextRedo: () => { flush(); return history.nextRedo(); },
    compositionMark: (rowId, key) => {
      flush();
      return history.markCell(rowId, key, held()?.rows.find(r => r.id === rowId)?.[key]);
    },
    dropEmptySince: (mark, cancelled) => { flush(); return history.dropEmptySince(mark, cancelled); },
    undo: () => replay("undo"),
    redo: () => replay("redo")
  };
}

function script(name: string): Bag {
  return {
    schema: 2, title: name, docId: "d" + "7".repeat(32), comments: [], people: [], productionTags: [], brollShots: [],
    rows: Array.from({ length: 5 }, (_, i) => ({ id: "r" + i, status: "todo", visualText: "Shot " + i, audioText: "Line " + i + "." }))
  };
}

interface Lane {
  readonly session: DocumentSession;
  readonly owner: Owner;
  mark: CellMark | null;
}

function lane(now: () => number, counts: Counts | null): Lane {
  const made: { session?: DocumentSession } = {};
  const session = (): DocumentSession => { assert.ok(made.session); return made.session; };
  const owner = counts ? oneCellOwner(session, now, counts) : fullDiffOwner(session, now);
  made.session = createDocumentSession({
    entry: raw => migrateRows(raw),
    undo: {
      adopt: doc => { owner.adopt(doc as unknown as UndoState | null); },
      record: owner.record,
      absorbDisk: doc => { owner.noteRemote(doc as unknown as UndoState | null); },
      absorbReload: owner.absorbRemote
    },
    effects: { dirty: () => {}, draft: () => {}, save: () => {}, refresh: () => {} },
    capability: createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) }),
    reconcile: { anchors: () => 0, records: () => null },
    attribution: { attribute: () => null },
    report: error => { throw error; },
    timers: { now, start: () => 0, stop: () => {} }
  });
  return { session: session(), owner, mark: null };
}

interface Edit {
  readonly changes: ChangeSet;
  readonly apply: (doc: Bag, rows: Bag[]) => void;
  readonly selection?: FlowSelectionPair;
  readonly insertion?: TextInsertion;
}

function edit(l: Lane, e: Edit): void {
  const outcome = l.session.run({
    name: "differential", needs: "edit",
    plan: () => ({
      changes: e.changes, apply: doc => { e.apply(doc as unknown as Bag, doc.rows as unknown as Bag[]); },
      ...(e.selection ? { selection: e.selection } : {}), ...(e.insertion ? { insertion: e.insertion } : {})
    })
  });
  assert.equal(outcome.kind, "applied");
}

function textEdit(rowId: string, field: string, change: (text: string) => string, extra: Partial<Edit> = {}): Edit {
  return {
    changes: changeSet({ cells: [rowId, rowId, rowId].map((id, i) => ({ rowId: id, field: [field, ...STAMPS][i] as string })) }),
    apply: (_doc, rows) => {
      const row = rows.find(r => r["id"] === rowId) as Bag;
      row[field] = change(String(row[field]));
      row["updatedAt"] = "2026-12-19T00:00:00.000Z";
      row["updatedBy"] = "Ann";
    },
    ...extra
  };
}

function rowOf(l: Lane, id: string): Bag {
  const row = (l.session.held()?.rows as unknown as Bag[]).find(r => r["id"] === id);
  assert.ok(row);
  return row;
}

function state(l: Lane): unknown {
  return copy({ document: l.session.held(), sizes: l.owner.sizes(), top: l.owner.last(), next: l.owner.nextRedo() });
}

function pairOfLanes() {
  const clock = { now: 1e6 }, counts: Counts = { fast: 0, full: 0 };
  const full = lane(() => clock.now, null), narrow = lane(() => clock.now, counts);
  function both<T>(what: string, act: (l: Lane) => T): T {
    const want = act(full), got = act(narrow);
    assert.deepEqual(copy(got), copy(want), what + ": result");
    full.owner.flush();
    narrow.owner.flush();
    assert.deepEqual(state(narrow), state(full), what + ": document and history");
    return want;
  }
  both("open", l => { l.session.adopt(script("First")); });
  return { clock, counts, full, both };
}

function unwind(p: ReturnType<typeof pairOfLanes>): void {
  for (const dir of ["undo", "redo", "undo"] as const) {
    for (let i = 0; i < 250; i++) {
      const result = p.both("final " + dir, l => l.owner[dir]());
      if (!result.ok && "empty" in result) break;
    }
  }
}

const bold = (text: string) => "<strong>" + text.replace(/<[^>]*>/g, "") + "</strong>";
const tagged = (name: string) => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="' + name + '">' + name + "</span>";

test("one-cell undo steps match the full diff through typing groups, formatting, composition, carets, structure, saves and document switches", () => {
  const p = pairOfLanes();
  const type = (text: string, rowId = "r1", extra: Partial<Edit> = {}) =>
    p.both("type " + text, l => { edit(l, textEdit(rowId, "audioText", was => was + text, extra)); });
  type("a", "r1", { insertion: { rowId: "r1", field: "audioText", before: 7, after: 8, data: "a" } });
  type("b", "r1", { insertion: { rowId: "r1", field: "audioText", before: 8, after: 9, data: "b" } });
  assert.deepEqual(p.full.owner.sizes(), { undo: 1, redo: 0 }, "adjacent letters are one step");
  type(" ");
  type("c");
  assert.deepEqual(p.full.owner.sizes(), { undo: 2, redo: 0 }, "a new word is its own step");
  p.clock.now += 1500;
  type("d");
  assert.equal(p.full.owner.sizes().undo, 3, "a pause starts a step");
  p.both("burst in one cell", l => { for (const c of "xyz") edit(l, textEdit("r1", "audioText", was => was + c)); });
  p.both("burst across cells", l => { edit(l, textEdit("r1", "audioText", was => was + "1")); edit(l, textEdit("r2", "audioText", was => was + "2")); });
  p.both("burst that cancels out", l => { edit(l, textEdit("r2", "audioText", was => was + "q")); edit(l, textEdit("r2", "audioText", was => was.slice(0, -1))); });
  p.clock.now += 1500;
  p.both("burst whose first caret still fits the result", l => {
    edit(l, textEdit("r4", "audioText", was => was + "a", { insertion: { rowId: "r4", field: "audioText", before: 7, after: 8, data: "a" } }));
    edit(l, textEdit("r4", "audioText", was => was + "b"));
    edit(l, textEdit("r4", "audioText", was => was.slice(0, -1)));
  });
  assert.equal(p.full.owner.last()?.insertionStart, undefined, "merged edits leave the caret unverified");
  p.both("bold", l => { edit(l, textEdit("r3", "visualText", bold)); });
  p.both("paste", l => { edit(l, textEdit("r3", "audioText", () => "Pasted <strong>words</strong><br>and a line")); });
  p.both("tag", l => {
    edit(l, {
      changes: changeSet({ cells: [{ rowId: "r2", field: "audioText" }], docFields: ["productionTags"] }),
      apply: (doc, rows) => {
        (rows.find(r => r["id"] === "r2") as Bag)["audioText"] = tagged("Mug");
        (doc["productionTags"] as Bag[]).push({ id: "t1", cat: "prop", name: "Mug", notes: "", owner: "", status: "needed" });
      }
    });
  });
  p.both("comment", l => {
    edit(l, { changes: changeSet({ docFields: ["comments"] }), apply: doc => { (doc["comments"] as Bag[]).push({ id: "c1", rowId: "r1", field: "audioText", body: "Tighter", replies: [] }); } });
  });
  p.both("picture", l => { edit(l, { changes: cellEdit("r4", "imageRef"), apply: (_d, rows) => { (rows[4] as Bag)["imageRef"] = "a".repeat(64); } }); });
  p.both("split", l => {
    edit(l, {
      changes: changeSet({ cells: [{ rowId: "r1", field: "audioText" }], rowsInserted: ["split"] }),
      apply: (_d, rows) => { (rows[1] as Bag)["audioText"] = "Line"; rows.splice(2, 0, { id: "split", status: "todo", visualText: "", audioText: " 1." }); }
    });
  });
  type("after split", "split");
  p.both("join", l => {
    edit(l, {
      changes: changeSet({ cells: [{ rowId: "r1", field: "audioText" }], rowsRemoved: ["split"] }),
      apply: (_d, rows) => { (rows[1] as Bag)["audioText"] = "Line 1.after split"; rows.splice(2, 1); }
    });
  });
  const caret = { before: caretAt(beatPos("r1", 1)), after: caretAt(beatPos("r1", 2)) };
  type("w", "r1", { selection: caret });
  assert.deepEqual(p.full.owner.last()?.selection, caret);
  p.both("undo with a caret", l => l.owner.undo());
  p.both("redo with a caret", l => l.owner.redo());
  p.both("undo before new typing", l => l.owner.undo());
  type("n");
  assert.equal(p.full.owner.sizes().redo, 0, "new typing clears redo");
  p.both("typing taken back brings redo back", l => { edit(l, textEdit("r1", "audioText", was => was.slice(0, -1))); });
  assert.equal(p.full.owner.sizes().redo, 1);
  for (const cancelled of [false, true]) {
    p.both("composition starts", l => { l.mark = l.owner.compositionMark("r2", "visualText"); });
    p.both("composing", l => { edit(l, textEdit("r2", "visualText", was => was + "k")); });
    if (cancelled) p.both("composition taken back", l => { edit(l, textEdit("r2", "visualText", was => was.slice(0, -1))); });
    p.both("composition ends", l => l.owner.dropEmptySince(l.mark as CellMark, cancelled));
  }
  p.both("save", l => {
    l.session.stamp({ name: "saved", plan: () => ({ changes: changeSet({ docFields: ["rev", "lastEditedBy"] }), apply: doc => { Object.assign(doc, { rev: 3, lastEditedBy: "Ann" }); } }) });
    l.owner.breakCoalescing();
  });
  type("after save");
  unwind(p);
  p.both("switch document", l => { l.session.adopt(script("Second")); });
  assert.deepEqual(p.full.owner.sizes(), { undo: 0, redo: 0 });
  type("z");
  p.both("undo in the second document", l => l.owner.undo());
  assert.equal(rowOf(p.full, "r1")["audioText"], "Line 1.");
  assert.ok(p.counts.fast >= 12 && p.counts.full >= 6, JSON.stringify(p.counts));
});

test("one-cell undo steps match the full diff over seeded mixed histories", () => {
  const total: Counts = { fast: 0, full: 0 };
  let grouped = 0, undone = 0, redone = 0, forgotten = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    let s = Math.imul(seed, 2654435761) >>> 0 || 1;
    const r = (n: number) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return Math.floor((s >>> 8) / 16777216 * n); };
    const p = pairOfLanes();
    let lastRow = "r1", lastField = "audioText";
    for (let n = 0; n < OPS; n++) {
      p.clock.now += r(400);
      const rows = p.full.session.held()?.rows as unknown as Bag[];
      const stay = r(3) > 0 && rows.some(x => x["id"] === lastRow);
      const rowId = stay ? lastRow : String((rows[r(rows.length)] as Bag)["id"]), field = stay ? lastField : TEXT[r(2)] as string, kind = r(100), what = "seed " + seed + " op " + n + " kind " + kind;
      const word = ["a", "b", " ", " sea", "!", tagged("Mug")][r(6)] as string, before = p.full.owner.sizes();
      lastRow = rowId;
      lastField = field;
      if (kind < 40) {
        p.both(what, l => { edit(l, textEdit(rowId, field, was => was + word)); });
        if (p.full.owner.sizes().undo === before.undo) grouped++;
      } else if (kind < 46) {
        const length = 1 + r(3), same = r(2) === 0, other = String((rows[r(rows.length)] as Bag)["id"]);
        p.both(what, l => { for (let i = 0; i < length; i++) edit(l, textEdit(same || !i ? rowId : other, field, was => was + word)); });
      } else if (kind < 50) p.both(what, l => { edit(l, textEdit(rowId, field, bold)); });
      else if (kind < 54) p.both(what, l => { edit(l, textEdit(rowId, field, was => was.startsWith("<") ? "" : was.slice(0, -1))); });
      else if (kind < 58) p.both(what, l => { edit(l, { changes: changeSet({ docFields: ["title"] }), apply: doc => { doc["title"] = "Title " + word + n; } }); });
      else if (kind < 62) p.both(what, l => { edit(l, { changes: cellEdit(rowId, "status"), apply: (_d, live) => { (live.find(x => x["id"] === rowId) as Bag)["status"] = ["todo", "ready", "shot"][n % 3]; } }); });
      else if (kind < 66) p.both(what, l => { edit(l, { changes: changeSet({ rowsInserted: ["n" + n] }), apply: (_d, live) => { live.splice(1, 0, { id: "n" + n, status: "todo", visualText: "", audioText: "New." }); } }); });
      else if (kind < 69 && rows.length > 2) p.both(what, l => { edit(l, { changes: changeSet({ rowsRemoved: [rowId] }), apply: (_d, live) => { live.splice(live.findIndex(x => x["id"] === rowId), 1); } }); });
      else if (kind < 72) p.both(what, l => { edit(l, { changes: changeSet({ rowsMoved: true }), apply: (_d, live) => { live.push(live.shift() as Bag); } }); });
      else if (kind < 75) p.both(what, l => { (rowOf(l, rowId))[field] = "Written directly " + n; l.session.noteEdit(WHOLE_DOCUMENT); });
      else if (kind < 85) {
        if (p.both(what, l => l.owner.undo()).ok) undone++;
        if (r(2) && p.both(what + " then redo", l => l.owner.redo()).ok) redone++;
      }
      else if (kind < 90) { if (p.both(what, l => l.owner.redo()).ok) redone++; }
      else if (kind < 95) {
        const disk = copy(p.full.session.held()) as unknown as Bag;
        ((disk["rows"] as Bag[]).find(x => x["id"] === rowId) as Bag)[field] = "From disk " + n;
        p.both(what, l => { l.session.absorbDisk(copy(disk)); });
        const after = p.full.owner.sizes();
        if (after.undo + after.redo < before.undo + before.redo) forgotten++;
      }
      else if (kind < 98) p.both(what, l => { l.owner.breakCoalescing(); });
      else if (kind < 99) p.both(what, l => { l.session.adopt(script("Seed " + seed + " " + n)); });
      else p.clock.now += 1500;
    }
    unwind(p);
    total.fast += p.counts.fast;
    total.full += p.counts.full;
  }
  assert.ok(total.fast > 1000 && total.full > 300, JSON.stringify(total));
  assert.ok(grouped > 100 && undone > 200 && redone > 50 && forgotten > 50, JSON.stringify({ grouped, undone, redone, forgotten }));
});

test("a write nobody reported is recorded by the full diff and invisible to a one-cell diff", () => {
  const base = copy(migrateRows(script("Unreported"))) as unknown as UndoState, live = copy(base);
  (live.rows[1] as Bag)["audioText"] = "Line 1.x";
  (live.rows[3] as Bag)["status"] = "shot";
  const narrow = oneCellSteps(base, live, [cellEdit("r1", "audioText")]);
  assert.deepEqual(diffStates(base, live).map(s => s.op === "rowField" ? s.rowId + "." + s.key : s.op), ["r1.audioText", "r3.status"]);
  assert.deepEqual(narrow?.map(s => s.op === "rowField" ? s.rowId + "." + s.key : s.op), ["r1.audioText"]);
});
