import { test } from "node:test";
import assert from "node:assert/strict";
import { changesBetween } from "../../../src/application/session/projection-changes.ts";
import type { DocumentShape } from "../../../src/core/document/validated.ts";
import { writesOutside } from "../session-fakes.ts";
import { namesUnchanged } from "./change-set-checks.ts";

function script(parts: Record<string, unknown> = {}): DocumentShape {
  return {
    schema: 2,
    title: "Title",
    docId: "d1",
    rows: [
      { id: "R1", status: "todo", visualText: "", audioText: "one", updatedAt: "", updatedBy: null },
      { id: "R2", status: "todo", visualText: "", audioText: "two", updatedAt: "", updatedBy: null },
      { id: "R3", status: "todo", visualText: "", audioText: "three", updatedAt: "", updatedBy: null }
    ],
    comments: [],
    people: [],
    productionTags: [],
    brollShots: [],
    wordsPerMinute: 150,
    rev: 0,
    sections: [{ id: "H1", name: "Scene", firstSceneId: "R1" }],
    ...parts
  };
}

const NOTHING = { whole: false, cells: [], rowsInserted: [], rowsRemoved: [], rowsMoved: false, runsMoved: false, docFields: [], derive: [], saveNow: false };

test("equal projections give the empty set, frozen", () => {
  const changes = changesBetween(script(), script());
  assert.deepEqual(changes, NOTHING);
  assert.ok(Object.isFrozen(changes) && Object.isFrozen(changes.cells) && Object.isFrozen(changes.docFields));
});

test("INV-07: one changed narration names one cell and nothing else", () => {
  const after = script();
  after.rows[1] = { id: "R2", status: "todo", visualText: "", audioText: "twoX", updatedAt: "", updatedBy: null };
  assert.deepEqual(changesBetween(script(), after), { ...NOTHING, cells: [{ rowId: "R2", field: "audioText" }] });
});

test("beat fields are named cell by cell in the projection's row and key order; an added field follows, a dropped one comes last", () => {
  const after = script();
  after.rows[0] = { id: "R1", status: "ready", visualText: "", audioText: "one", updatedAt: "", updatedBy: null, lengthSeconds: 7 };
  after.rows[2] = { id: "R3", status: "todo", visualText: "wide", audioText: "three", updatedAt: "" };
  assert.deepEqual(changesBetween(script(), after), { ...NOTHING, cells: [
    { rowId: "R1", field: "status" }, { rowId: "R1", field: "lengthSeconds" },
    { rowId: "R3", field: "visualText" }, { rowId: "R3", field: "updatedBy" }
  ] });
});

test("inserted and removed beats are named by id; the beats that stay are not, and their order did not move", () => {
  const after = script();
  after.rows.splice(1, 1, { id: "R4", status: "todo", visualText: "", audioText: "four", updatedAt: "", updatedBy: null });
  assert.deepEqual(changesBetween(script(), after), { ...NOTHING, rowsInserted: ["R4"], rowsRemoved: ["R2"] });
});

test("a moved beat sets rowsMoved and names no cell", () => {
  const after = script();
  after.rows.push(...after.rows.splice(0, 1));
  assert.deepEqual(changesBetween(script(), after), { ...NOTHING, rowsMoved: true });
});

test("headings, records and document scalars are document fields in the projection's key order; a dropped field comes last", () => {
  const after = script({
    title: "Renamed",
    people: [{ id: "P1", name: "Ann" }],
    sections: [{ id: "H1", name: "Scene!", firstSceneId: "R1" }],
    targetSeconds: 90
  });
  Reflect.deleteProperty(after, "wordsPerMinute");
  assert.deepEqual(changesBetween(script(), after), { ...NOTHING, docFields: ["title", "people", "sections", "targetSeconds", "wordsPerMinute"] });
});

test("a repeated beat id on either side reports the whole document", () => {
  const twice = script();
  twice.rows.push({ id: "R1", status: "todo", visualText: "", audioText: "again", updatedAt: "", updatedBy: null });
  const whole = { ...NOTHING, whole: true };
  assert.deepEqual(changesBetween(script(), twice), whole);
  assert.deepEqual(changesBetween(twice, script()), whole);
});

type Bag = Record<string, unknown>;

function copyOf(doc: DocumentShape): Bag {
  return JSON.parse(JSON.stringify(doc)) as Bag;
}

function frozen<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Reflect.ownKeys(value)) frozen((value as Record<string | symbol, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

function shared(before: DocumentShape, parts: Partial<DocumentShape>): DocumentShape {
  return frozen({ ...before, ...parts });
}

function clonedChanges(before: DocumentShape, after: DocumentShape) {
  return changesBetween(copyOf(before) as DocumentShape, copyOf(after) as DocumentShape);
}

function row(id: string, audioText: string, extra: Record<string, unknown> = {}): DocumentShape["rows"][number] {
  return { id, status: "todo", visualText: "", audioText, updatedAt: "", updatedBy: null, ...extra };
}

test("projections that share unchanged rows and fields by reference give the same set as deep copies", () => {
  const before = frozen(script({ people: [{ id: "P1", name: "Ann" }] }));
  const [r1, r2, r3] = before.rows;
  assert.ok(r1 && r2 && r3);
  const cases: [string, DocumentShape, Partial<ReturnType<typeof changesBetween>>][] = [
    ["nothing", shared(before, {}), {}],
    ["the same rows array", shared(before, { rows: before.rows }), {}],
    ["a copied rows array", shared(before, { rows: [r1, r2, r3] }), {}],
    ["one cell", shared(before, { rows: [r1, row("R2", "twoX"), r3] }), { cells: [{ rowId: "R2", field: "audioText" }] }],
    ["an equal copy of one row", shared(before, { rows: [r1, row("R2", "two"), r3] }), {}],
    ["two cells of one row", shared(before, { rows: [r1, r2, row("R3", "three", { status: "ready", lengthSeconds: 4 })] }),
      { cells: [{ rowId: "R3", field: "status" }, { rowId: "R3", field: "lengthSeconds" }] }],
    ["an inserted row", shared(before, { rows: [r1, row("R4", "four"), r2, r3] }), { rowsInserted: ["R4"] }],
    ["a removed row", shared(before, { rows: [r1, r3] }), { rowsRemoved: ["R2"] }],
    ["a moved row", shared(before, { rows: [r2, r1, r3] }), { rowsMoved: true }],
    ["a moved and edited row", shared(before, { rows: [r3, r1, row("R2", "twoX")] }), { rowsMoved: true, cells: [{ rowId: "R2", field: "audioText" }] }],
    ["a document scalar", shared(before, { title: "Renamed" }), { docFields: ["title"] }],
    ["a record list", shared(before, { people: [{ id: "P1", name: "Bea" }] }), { docFields: ["people"] }],
    ["an equal copy of a record list", shared(before, { people: [{ id: "P1", name: "Ann" }], sections: [{ id: "H1", name: "Scene", firstSceneId: "R1" }] }), {}],
    ["a field and a cell", shared(before, { title: "Renamed", rows: [row("R1", "oneX"), r2, r3] }),
      { cells: [{ rowId: "R1", field: "audioText" }], docFields: ["title"] }]
  ];
  for (const [label, after, expected] of cases) {
    const changes = changesBetween(before, after);
    assert.deepEqual(changes, { ...NOTHING, ...expected }, label);
    assert.deepEqual(changes, clonedChanges(before, after), label + ": deep copies");
    assert.deepEqual(changesBetween(after, before), clonedChanges(after, before), label + ": reversed");
  }
});

test("seeded: copy-on-write projections that reuse frozen rows and fields give the same set as deep copies", () => {
  let random = 0x4a11;
  const next = (below: number) => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random % below; };
  const fields = ["status", "audioText", "visualText", "lengthSeconds", "updatedAt"];
  const docFields = ["title", "people", "comments", "sections", "targetSeconds", "productionTags", "brollShots"];
  let serial = 0, reused = 0;
  for (let round = 0; round < 300; round++) {
    const base = script();
    for (let fill = next(6); fill > 0; fill--) base.rows.push(row(`N${++serial}`, "filler"));
    const before = frozen(base);
    const rows = [...before.rows];
    const parts: Record<string, unknown> = { rows };
    for (let edits = next(4); edits > 0; edits--) {
      const kind = next(6), at = next(rows.length || 1), old = rows[at];
      if (kind === 0 && old) rows[at] = { ...old, [fields[next(fields.length)] ?? "status"]: `v${next(3)}` };
      else if (kind === 1) rows.splice(next(rows.length + 1), 0, row(`N${++serial}`, "new"));
      else if (kind === 2 && rows.length) rows.splice(at, 1);
      else if (kind === 3 && rows.length > 1) rows.splice(next(rows.length), 0, ...rows.splice(at, 1));
      else if (kind === 4) parts[docFields[next(docFields.length)] ?? "title"] = [{ id: `X${next(3)}`, name: `n${next(3)}` }];
      else if (kind === 5 && old) rows[at] = { ...old };
    }
    const after = shared(before, parts as Partial<DocumentShape>);
    reused += after.rows.filter(entry => before.rows.includes(entry)).length;
    const changes = changesBetween(before, after);
    assert.deepEqual(changes, clonedChanges(before, after), `round ${round}`);
    const was = copyOf(before), now = copyOf(after);
    assert.deepEqual(writesOutside(was, now, changes), [], `round ${round}`);
    assert.deepEqual(namesUnchanged(was, now, changes), [], `round ${round}`);
  }
  assert.ok(reused > 300, "setup: most rows are shared by reference");
});

test("seeded: the compared set covers every difference between two projections and names nothing that is equal", () => {
  let random = 0x7b0014;
  const next = (below: number) => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random % below; };
  const fields = ["status", "audioText", "visualText", "lengthSeconds", "updatedAt", "imageRef"];
  const docFields = ["title", "people", "comments", "sections", "targetSeconds", "productionTags", "brollShots", "extra"];
  const kinds = new Set<string>();
  let serial = 0, compared = 0;
  for (let round = 0; round < 300; round++) {
    const before = script();
    for (let fill = next(4); fill > 0; fill--) before.rows.push({ id: `N${++serial}`, status: "todo", audioText: "" });
    const after = script({ rows: JSON.parse(JSON.stringify(before.rows)) as DocumentShape["rows"] });
    for (let edits = 1 + next(4); edits > 0; edits--) {
      const kind = ["set", "drop", "insert", "remove", "move", "field", "unfield", "same"][next(8)] ?? "same";
      const row = after.rows[next(after.rows.length || 1)];
      kinds.add(kind);
      if (kind === "set" && row) row[fields[next(fields.length)] ?? "status"] = `v${next(3)}`;
      else if (kind === "drop" && row) Reflect.deleteProperty(row, fields[next(fields.length)] ?? "status");
      else if (kind === "insert") after.rows.splice(next(after.rows.length + 1), 0, { id: `N${++serial}`, status: "todo", audioText: "new" });
      else if (kind === "remove" && after.rows.length) after.rows.splice(next(after.rows.length), 1);
      else if (kind === "move" && after.rows.length > 1) after.rows.splice(next(after.rows.length), 0, ...after.rows.splice(next(after.rows.length), 1));
      else if (kind === "field") after[docFields[next(docFields.length)] ?? "title"] = [{ id: `X${next(3)}`, name: `n${next(3)}` }];
      else if (kind === "unfield") Reflect.deleteProperty(after, docFields[next(docFields.length)] ?? "title");
    }
    const changes = changesBetween(before, after);
    const was = copyOf(before), now = copyOf(after);
    assert.deepEqual(writesOutside(was, now, changes), [], `round ${round}`);
    assert.deepEqual(namesUnchanged(was, now, changes), [], `round ${round}`);
    assert.deepEqual([changes.derive, changes.saveNow], [[], false]);
    assert.deepEqual(changesBetween(after, after), NOTHING);
    compared++;
  }
  assert.equal(compared, 300);
  assert.deepEqual([...kinds].sort(), ["drop", "field", "insert", "move", "remove", "same", "set", "unfield"]);
});
