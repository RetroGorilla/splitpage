import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anchorBrollCell,
  applyBrollRecords,
  brollAnchorTodo,
  brollCountIn,
  brollCellLines,
  brollEntries,
  brollInCell,
  brollKeyCarries,
  brollLineKey,
  brollMarkerLines,
  brollPropsInCell,
  brollPropsRenamed,
  brollSeedLocation,
  brollSeedRef,
  brollSortedForList,
  collectBrollFromRows,
  planBrollAnchors,
  planBrollRecords
} from "../../../src/core/production/broll.ts";
import type { BrollShot, BrollState } from "../../../src/core/production/broll.ts";
import type { RegistryTag } from "../../../src/core/production/tags.ts";
import { normalizeCell } from "../../../src/core/text/runs.ts";
import type { Run } from "../../../src/core/text/runs.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration, migratedThenSet } from "../migrate-ports.ts";
import { B, T, countingIds, jsonCopy, mapDecoder, plainTextOf, readersOver, tag } from "./cells.ts";

const cells = mapDecoder();
const EMPTY = cells.html([]);
const readers = readersOver(cells);

function shot(id: string, name: string, extra?: Partial<BrollShot>): BrollShot {
  return Object.assign({
    id: id, name: name, desc: "", status: "unshot", reshoot: false, notes: "", owner: "", audioRef: "", location: "",
    props: [], origin: "script"
  }, extra || {});
}

const read = (cell: Run[]) => brollInCell(normalizeCell(cell));

test("shot numbering follows tag order and a keyed tag moving between beats preserves its record", () => {
  const first = cells.html([B("bs_one"), T(" One\n"), B("bs_two"), T(" Two")]);
  const state = doc({ rows: [{ id: "r1", visualText: EMPTY, audioText: EMPTY },
    { id: "r2", visualText: first, audioText: EMPTY }, { id: "r3", visualText: EMPTY, audioText: EMPTY }],
    sections: [{ id: "second", name: "Second", firstSceneId: "r2" }],
    productionTags: [], brollShots: [shot("bs_one", "One", { status: "shot", notes: "Keep this" }),
      shot("bs_two", "Two"), shot("bs_added", "Added", { origin: "manual" })] });
  const before = JSON.stringify(state);
  const entries = () => brollEntries(state, readers, countingIds(), plainTextOf);
  assert.deepEqual(entries().map(e => [e.id, e.shotNumber, e.shortShotNumber]),
    [["bs_one", "B.1.1", "1.1"], ["bs_two", "B.1.2", "1.2"], ["bs_added", "", ""]]);
  assert.equal(JSON.stringify(state), before);
  const source = state.rows[1], target = state.rows[2];
  assert.ok(source && target);
  source.visualText = cells.html([B("bs_two"), T(" Two")]);
  target.visualText = cells.html([B("bs_one"), T(" One")]);
  assert.deepEqual(entries().map(e => [e.id, e.shotNumber]), [["bs_two", "B.1.1"], ["bs_one", "B.2.1"], ["bs_added", ""]]);
  const moved = entries().find(e => e.id === "bs_one");
  assert.equal(moved?.status, "shot");
  assert.equal(moved?.notes, "Keep this");
  assert.equal(moved?.rec, state.brollShots[0]);
});

test("brollCellLines splits a cell into lines of positioned items, a key counting one position", () => {
  const cell = normalizeCell([B("bs1"), T(" gulls\n\nover"), T(" the pier", { b: true })]);
  const key = cell[0] as Run;
  assert.deepEqual(brollCellLines(cell), [
    { start: 0, end: 7, items: [{ atom: key, text: "B-roll:", marks: {}, pos: 0 }, { text: " gulls", marks: {}, pos: 1 }] },
    { start: 8, end: 8, items: [] },
    { start: 9, end: 22, items: [{ text: "over", marks: {}, pos: 9 }, { text: " the pier", marks: { b: true }, pos: 13 }] }
  ]);
});

test("brollInCell reads a key or a typed marker at a line's start, and the lines under it as the description", () => {
  assert.deepEqual(read([T("  "), B("b1"), T(" gulls\ndesc\n\n")]), [{ id: "b1", name: "gulls", desc: "desc" }]);
  assert.deepEqual(read([T("B-roll:", { b: true }), T(" the gulls\nlow")]), [{ id: "", name: "the gulls", desc: "low" }]);
  assert.deepEqual(read([T("b roll - drone\nB-Roll — boat")]), [{ id: "", name: "drone", desc: "" }, { id: "", name: "boat", desc: "" }]);
  assert.deepEqual(read([T("Intro "), B("b1"), T(" mid-line")]), []);
  assert.deepEqual(read([T("B-roll: " + "n".repeat(205) + "\n" + "d".repeat(2005))]),
    [{ id: "", name: "n".repeat(200), desc: "d".repeat(2000) }]);
});

test("a key carrying a comment still reads as a key, with its id", () => {
  assert.deepEqual(read([B("b1", "B-roll:", { cmt: ["c1"] }), T(" gulls")]), [{ id: "b1", name: "gulls", desc: "" }]);
  assert.deepEqual(read([T("  ", { cmt: ["c1"] }), B("b1", "B-roll:", { cmt: ["c1", "c2"] }), T(" gulls\ndesc", { cmt: ["c1"] })]),
    [{ id: "b1", name: "gulls", desc: "desc" }]);
});

test("a key carrying a comment and another mark still reads as a typed marker, with no id", () => {
  assert.deepEqual(read([B("b1", "B-roll:", { b: true, cmt: ["c1"] }), T(" gulls")]), [{ id: "", name: "gulls", desc: "" }]);
});

test("a commented key opens an item for the props tagged on its lines, and is collected with its id", () => {
  const html = cells.html([B("b1", "B-roll:", { cmt: ["c1"] }), T(" the "), tag("prop", "Red mug", "red mug")]);
  assert.deepEqual(brollPropsInCell(cells.decode(html)), [["Red mug"]]);
  assert.deepEqual(collectBrollFromRows([{ id: "r0", visualText: html, audioText: EMPTY }], readers), [
    { id: "b1", name: "the red mug", desc: "", rowId: "r0", rowIndex: 0, ordinal: 0, autoProps: ["Red mug"] }
  ]);
});

test("brollPropsInCell lists the props tagged on each item's own lines, once each, lined up with brollInCell", () => {
  const cell = normalizeCell([
    T("Open on the "), tag("prop", "Kettle", "kettle"), T("\n"),
    B("b1"), T(" the "), tag("prop", "Red mug", "red mug"), T(" on the sill\nwith a "), tag("prop", "Tea towel", "towel"),
    T(" and a "), tag("location", "Kitchen", "kitchen"), T(" and the "), tag("prop", " red MUG", "mug"), T("\n"),
    T("B-roll:", { b: true }), T(" steam, "), tag("prop", "P".repeat(85), "kettle"), T("\n"),
    B("b3"), T(" nothing needed")
  ]);
  assert.deepEqual(brollInCell(cell).map((b) => b.name), ["the red mug on the sill", "steam, kettle", "nothing needed"]);
  assert.deepEqual(brollPropsInCell(cell), [["Red mug", "Tea towel"], ["P".repeat(80)], []]);
  assert.deepEqual(brollPropsInCell(normalizeCell([T("no markers "), tag("prop", "Kettle")])), []);
});

test("nested props belong only to the shot containing their lines", () => {
  const cell = normalizeCell([B("b1"), T(" rain on "),
    T("umbrella", { tag: "t:sound:Rain", innerTags: ["t:prop:Umbrella"] }),
    T("\n"), B("b2"), T(" empty")]);
  assert.deepEqual(brollPropsInCell(cell), [["Umbrella"], []]);
});

test("collectBrollFromRows numbers each row's items and keeps an id only the first time it appears", () => {
  const rows = [
    { id: "r1", visualText: cells.html([B("bsA"), T(" one\n"), B("bsA"), T(" two")]), audioText: EMPTY },
    { id: "r2", visualText: cells.html([B("bsA"), T(" three "), tag("prop", "Kite")]), audioText: EMPTY }
  ];
  assert.deepEqual(collectBrollFromRows(rows, readers), [
    { id: "bsA", name: "one", desc: "", rowId: "r1", rowIndex: 0, ordinal: 0, autoProps: [] },
    { id: "", name: "two", desc: "", rowId: "r1", rowIndex: 0, ordinal: 1, autoProps: [] },
    { id: "", name: "three Kite", desc: "", rowId: "r2", rowIndex: 1, ordinal: 0, autoProps: ["Kite"] }
  ]);
});

const PIER = cells.html([T("Waves on the "), tag("location", "Pier", "pier"), T(".")]);
const QUAY = cells.html([T("Quiet "), tag("location", "Quay", "quay"), T(" now.")]);

function doc<T extends BrollState>(state: T): T & ValidatedDocument {
  return migratedThenSet(state);
}

function crafted(): BrollState & { brollShots: BrollShot[] } & ValidatedDocument {
  return doc({
    rows: [
      { id: "r1", audioText: PIER, visualText: cells.html([B("bs_keep"), T(" the gulls\nover the pier\nB-roll: drone sweep\nlow and slow")]) },
      { id: "r2", audioText: EMPTY, visualText: cells.html([B("bs_keep"), T(" the gulls again\nB-roll: The Harbour")]) },
      { id: "r3", audioText: QUAY, visualText: cells.html([T("B-roll: new wording\n"), B("bs_held"), T(" held line")]) }
    ],
    productionTags: [{ id: "t_kettle", cat: "prop", name: "Kettle", status: "have" }],
    brollShots: [
      shot("bs_keep", "the gulls", { status: "shot", notes: "got it" }),
      shot("bs_harbour", "the harbour"),
      shot("bs_held", "new wording"),
      shot("bs_orphan", "cut from the script"),
      shot("bs_list", "pickup from the list", { origin: "list", props: [{ id: "t_kettle", name: "Kettle" }] })
    ]
  });
}

test("the b-roll read model matches each line to a shot and the records plan the shots to create and rename, both writing nothing", () => {
  const state = crafted();
  const before = JSON.stringify(state);
  const ids = countingIds();
  const entries = brollEntries(state, readers, ids, plainTextOf);
  const res = { entries: entries, plan: planBrollRecords(state, readers, countingIds(), plainTextOf, null) };
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(ids.minted, ["bsmint0001", "bsmint0002", "bsmint0003"]);
  assert.deepEqual(res.entries.map((e) => [e.id, e.name, e.desc, e.rowId, e.rowIndex, e.ordinal, e.markerless, e.orphaned, e.status]), [
    ["bs_keep", "the gulls", "over the pier", "r1", 0, 0, false, false, "shot"],
    ["bsmint0001", "drone sweep", "low and slow", "r1", 0, 1, true, false, "unshot"],
    ["bsmint0002", "the gulls again", "", "r2", 1, 0, true, false, "unshot"],
    ["bs_harbour", "The Harbour", "", "r2", 1, 1, true, false, "unshot"],
    ["bsmint0003", "new wording", "", "r3", 2, 0, true, false, "unshot"],
    ["bs_held", "held line", "", "r3", 2, 1, false, false, "unshot"],
    ["bs_orphan", "cut from the script", "", null, -1, -1, false, true, "unshot"],
    ["bs_list", "pickup from the list", "", null, -1, -1, false, false, "unshot"]
  ]);
  assert.equal(res.entries[0]?.rec, state.brollShots[0], "a matched line's entry holds the stored shot");
  assert.deepEqual(res.plan.rename, [
    { at: 0, name: "the gulls", desc: "over the pier" },
    { at: 1, name: "The Harbour", desc: "" },
    { at: 2, name: "held line", desc: "" }
  ]);
  const created = (id: string, name: string, desc: string, audioRef: string, location: string) => ({
    id: id, name: name, desc: desc, status: "unshot", reshoot: false, notes: "", owner: "", audioRef: audioRef, location: location,
    props: [], origin: "script"
  });
  assert.deepEqual(res.plan.create, [
    created("bsmint0001", "drone sweep", "low and slow", "Waves on the pier.", "Pier"),
    created("bsmint0002", "the gulls again", "", "", ""),
    created("bsmint0003", "new wording", "", "Quiet quay now.", "Quay")
  ]);
  assert.deepEqual(JSON.stringify(res.entries[1]?.rec), JSON.stringify({
    status: "unshot", props: [], origin: "script", id: "bsmint0001", name: "drone sweep", desc: "low and slow",
    audioRef: "Waves on the pier.", location: "Pier"
  }), "an unmatched line's entry shows the shot it would seed, in the read model's own shape");
  assert.notEqual(res.entries[1]?.rec, res.plan.create[0]);
});

test("a read and a records plan each draw one id per line with no key, and neither writes", () => {
  const log: string[] = [];
  const ids = countingIds();
  const logged = { id: (p: string) => { const id = ids.id(p); log.push(id); return id; }, docId: ids.docId };
  const seeded = (html: string | null | undefined): string => { log.push("seed"); return plainTextOf(html); };
  const state = doc<BrollState>({
    rows: [
      { id: "r1", audioText: PIER, visualText: cells.html([T("B-roll: Steam\nB-roll: Hands")]) },
      { id: "r2", audioText: EMPTY, visualText: cells.html([B("bs_new"), T(" Cup")]) }
    ],
    brollShots: [],
    productionTags: []
  });
  const read = brollEntries(state, readers, logged, seeded);
  assert.deepEqual(log, ["bsmint0001", "seed", "bsmint0002", "seed", "seed"]);
  assert.deepEqual(read.map((e) => e.id), ["bsmint0001", "bsmint0002", "bs_new"]);
  log.length = 0;
  const plan = planBrollRecords(state, readers, logged, seeded, null);
  assert.deepEqual(log, ["bsmint0003", "seed", "bsmint0004", "seed", "seed"]);
  assert.deepEqual(plan.create.map((c) => c.id), ["bsmint0003", "bsmint0004", "bs_new"]);
  assert.deepEqual(state.brollShots, []);
});

test("a line never takes a shot a keyed line further down holds, and a typed marker takes a shot by its name", () => {
  const state = doc<BrollState>({
    rows: [
      { id: "r0", visualText: cells.html([T("B-roll: the gulls\nB-roll: Drone Sweep")]), audioText: EMPTY },
      { id: "r1", visualText: cells.html([B("bsA"), T(" the gulls")]), audioText: EMPTY }
    ],
    brollShots: [shot("bsA", "the gulls", { status: "shot" }), shot("bsD", "drone sweep")],
    productionTags: []
  });
  const entries = brollEntries(state, readers, countingIds(), plainTextOf);
  assert.deepEqual(entries.map((e) => e.id), ["bsmint0001", "bsD", "bsA"]);
  assert.deepEqual(planBrollRecords(state, readers, countingIds(), plainTextOf, null).rename, [{ at: 1, name: "Drone Sweep", desc: "" }]);
  const plan = planBrollAnchors(state, readers, countingIds("anchor"));
  assert.deepEqual(Object.entries(plan), [[brollLineKey("r0", 0), "bsanchor0001"], [brollLineKey("r0", 1), "bsD"]]);
});

test("a script edit carries a key's record across a rename only when that line was on that record just before", () => {
  const bold = (id: string, name: string): Run[] => [B(id, "B-roll:", { b: true }), T(" " + name)];
  type Cells = { visual: Run[]; audio?: Run[] };
  const state = (shots: BrollShot[], ...cellRows: Cells[]) => doc<BrollState>({
    rows: cellRows.map((c, i) => ({ id: "r" + i, visualText: cells.html(c.visual), audioText: cells.html(c.audio ?? []) })),
    brollShots: shots,
    productionTags: []
  });
  const gulls = () => [shot("bsA", "the gulls", { status: "shot", notes: "Low tide" }), shot("bsB", "the drone")];
  const edit = (s: BrollState & ValidatedDocument, rowId: string, visual: Run[]) => {
    const row = s.rows.find((r) => r.id === rowId) as { visualText: string };
    const was = { visualText: row.visualText };
    row.visualText = cells.html(visual);
    return [...brollKeyCarries(s, readers, new Map([[rowId, was]]))];
  };
  const read = (s: BrollState & ValidatedDocument) => brollEntries(s, readers, countingIds(), plainTextOf).map((e) => [e.id, e.name, e.status, e.rowId]);
  const plan = (s: BrollState & ValidatedDocument, carries: [string, string][]) =>
    planBrollRecords(s, readers, countingIds(), plainTextOf, null, undefined, undefined, new Map(carries));

  const renamed = state(gulls(), { visual: bold("bsA", "the gulls") });
  assert.deepEqual(read(renamed), [["bsA", "the gulls", "shot", "r0"], ["bsB", "the drone", "unshot", null]]);
  const carried = edit(renamed, "r0", bold("bsA", "the terns"));
  assert.deepEqual(carried, [["bsA", "r0"]]);
  const before = JSON.stringify(renamed);
  assert.deepEqual(plan(renamed, carried), { create: [], rename: [{ at: 0, name: "the terns", desc: "" }] });
  assert.deepEqual(plan(renamed, []).rename, []);
  assert.equal(JSON.stringify(renamed), before);
  applyBrollRecords(renamed.brollShots as BrollShot[], plan(renamed, carried));
  assert.deepEqual(read(renamed), [["bsA", "the terns", "shot", "r0"], ["bsB", "the drone", "unshot", null]]);
  assert.deepEqual(Object.entries(planBrollAnchors(renamed, readers, countingIds())), [[brollLineKey("r0", 0), "bsA"]]);
  const again = edit(renamed, "r0", bold("bsA", "the cliffs"));
  assert.deepEqual(again, [["bsA", "r0"]]);
  assert.deepEqual(plan(renamed, again), { create: [], rename: [{ at: 0, name: "the cliffs", desc: "" }] });

  const onOther = state([shot("bsGull", "Gull", { status: "shot", notes: "Low tide" }), shot("bsTern", "Tern", { notes: "Tide table" })],
    { visual: bold("bsGull", "Tern") });
  assert.deepEqual(read(onOther), [["bsTern", "Tern", "unshot", "r0"], ["bsGull", "Gull", "shot", null]]);
  assert.deepEqual(edit(onOther, "r0", bold("bsGull", "Egret")), []);

  const onNone = state(gulls(), { visual: bold("bsA", "the cliffs") });
  assert.deepEqual(edit(onNone, "r0", bold("bsA", "the terns")), []);

  const typed = state(gulls(), { visual: [T("B-roll: "), B("bsB"), T(" the drone")] });
  assert.deepEqual(read(typed)[0], ["bsmint0001", "B-roll: the drone", "unshot", "r0"]);
  assert.deepEqual(edit(typed, "r0", [T("B-roll: "), B("bsB"), T(" the drones")]), []);

  const inAudio = state(gulls(), { visual: bold("bsA", "the gulls") }, { visual: [T("Desk")], audio: [B("bsA")] });
  assert.deepEqual(read(inAudio)[0], ["bsA", "the gulls", "shot", "r0"]);
  assert.deepEqual(edit(inAudio, "r0", bold("bsA", "the terns")), []);

  const twice = state(gulls(), { visual: bold("bsA", "the gulls") }, { visual: bold("bsA", "the cliffs") });
  assert.deepEqual(edit(twice, "r0", bold("bsA", "the terns")), []);

  const twoKeys = state(gulls(), { visual: [...bold("bsA", "the gulls"), B("bsB")] });
  assert.deepEqual(edit(twoKeys, "r0", [...bold("bsA", "the terns"), B("bsB")]), []);
});

test("with no edit to carry from, a key off a line's start never moves a record: duplicates, two keys and crossed names match by name", () => {
  const bold = (id: string): Run => B(id, "B-roll:", { b: true });
  const state = (nameA: string, ...cellRows: Run[][]) => doc<BrollState>({
    rows: cellRows.map((cell, i) => ({ id: "r" + i, visualText: cells.html(cell), audioText: EMPTY })),
    brollShots: [shot("bsA", nameA, { status: "shot", notes: "Low tide" }), shot("bsB", "the drone")],
    productionTags: []
  });
  const read = (s: BrollState & ValidatedDocument) => brollEntries(s, readers, countingIds(), plainTextOf).map((e) => [e.id, e.name, e.status, e.rowId]);
  const plan = (s: BrollState & ValidatedDocument) => planBrollRecords(s, readers, countingIds(), plainTextOf, null);

  const pairFirst = state("the gulls B-roll:", [bold("bsA"), T(" the gulls "), bold("bsB")], [bold("bsA"), T(" the terns")]);
  assert.deepEqual(read(pairFirst),
    [["bsA", "the gulls B-roll:", "shot", "r0"], ["bsmint0001", "the terns", "unshot", "r1"], ["bsB", "the drone", "unshot", null]]);
  assert.deepEqual(plan(pairFirst).rename, []);
  assert.deepEqual(plan(pairFirst).create.map((c) => c.name), ["the terns"]);

  const sameTwice = state("the gulls", [bold("bsA"), bold("bsA"), T(" the terns")]);
  assert.deepEqual(read(sameTwice),
    [["bsmint0001", "B-roll: the terns", "unshot", "r0"], ["bsA", "the gulls", "shot", null], ["bsB", "the drone", "unshot", null]]);
  assert.deepEqual(plan(sameTwice).rename, []);

  const crossed = state("the gulls", [bold("bsA"), T(" the cliffs")], [bold("bsB"), T(" the gulls")]);
  assert.deepEqual(read(crossed),
    [["bsmint0001", "the cliffs", "unshot", "r0"], ["bsA", "the gulls", "shot", "r1"], ["bsB", "the drone", "unshot", null]]);
  assert.deepEqual(plan(crossed).rename, []);
});

test("reopening a document saved with a renamed key line keeps the line on the record that already has its name", () => {
  const f = fakeMigration();
  const notes = "Check the tide table";
  const saved = {
    schema: 2, docId: "d" + "f".repeat(32),
    rows: [{ id: "r0", visualText: f.cell([B("bsGull", "B-roll:", { b: true }), T(" Tern")]), audioText: "" }],
    brollShots: [
      shot("bsGull", "Gull", { status: "shot", notes: "Low tide" }),
      shot("bsTern", "Tern", { notes: notes })
    ]
  };
  const reopened = migrateRows(jsonCopy(saved), f.ports) as BrollState & ValidatedDocument;
  assert.deepEqual(reopened.brollShots.map((s) => [s.id, s.name, s.status, s.notes]),
    [["bsGull", "Gull", "shot", "Low tide"], ["bsTern", "Tern", "unshot", notes]]);
  assert.deepEqual(brollEntries(reopened, f.ports.readers, countingIds(), plainTextOf).map((e) => [e.id, e.name, e.notes, e.rowId]),
    [["bsTern", "Tern", notes, "r0"], ["bsGull", "Gull", "Low tide", null]]);
  assert.deepEqual(planBrollRecords(reopened, f.ports.readers, countingIds(), plainTextOf, null), { create: [], rename: [] });
});

test("anchoring hands a shot to one typed line only: a second line of the same name gets a fresh id", () => {
  const state = doc<BrollState>({
    rows: [
      { id: "r0", visualText: cells.html([T("B-roll: the gulls\nB-roll: The Gulls")]), audioText: EMPTY },
      { id: "r1", visualText: cells.html([T("B-roll: the gulls")]), audioText: EMPTY }
    ],
    brollShots: [shot("bsA", "the gulls")],
    productionTags: []
  });
  const plan = planBrollAnchors(state, readers, countingIds());
  assert.deepEqual(Object.entries(plan), [
    [brollLineKey("r0", 0), "bsA"], [brollLineKey("r0", 1), "bsmint0001"], [brollLineKey("r1", 0), "bsmint0002"]
  ]);
});

test("INV-54: anchoring gives a key repeating an earlier line's id an id of its own, and leaves the first alone", () => {
  const first = cells.html([B("bsA"), T(" the gulls")]);
  const repeat = cells.html([T("intro\n"), B("bsA"), T(" the gulls")]);
  const state = doc<BrollState>({
    rows: [{ id: "r0", visualText: first, audioText: EMPTY }, { id: "r1", visualText: repeat, audioText: EMPTY }],
    brollShots: [shot("bsA", "the gulls", { status: "shot" })],
    productionTags: []
  });
  const before = JSON.stringify(state);
  const ids = countingIds();
  const plan = planBrollAnchors(state, readers, ids);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(Object.entries(plan), [[brollLineKey("r1", 0), "bsmint0001"]]);
  assert.deepEqual(brollAnchorTodo(cells.decode(first), "r0", plan), []);
  const todo = brollAnchorTodo(cells.decode(repeat), "r1", plan);
  assert.deepEqual(todo.map((t) => [t.found.index, t.id, !!t.found.marker.key]), [[1, "bsmint0001", true]]);
  assert.deepEqual(anchorBrollCell(cells.decode(repeat), todo), {
    cell: normalizeCell([T("intro\n"), B("bsmint0001"), T(" the gulls")]),
    anchored: 1
  });
});

test("anchoring turns a typed marker into a key and a space, and leaves a commented key and its comment alone", () => {
  const typed = cells.html([T("B-roll: the gulls\nlow\nb roll - drone")]);
  const commented = cells.html([B("b1", "B-roll:", { cmt: ["c1"] }), T(" gulls", { cmt: ["c1"] })]);
  const state = doc<BrollState>({
    rows: [{ id: "r0", visualText: typed, audioText: EMPTY }, { id: "r1", visualText: commented, audioText: EMPTY }],
    brollShots: [],
    productionTags: []
  });
  const plan = planBrollAnchors(state, readers, countingIds());
  assert.deepEqual(Object.values(plan), ["bsmint0001", "bsmint0002"]);
  const typedCell = cells.decode(typed);
  assert.deepEqual(anchorBrollCell(typedCell, brollAnchorTodo(typedCell, "r0", plan)), {
    cell: normalizeCell([B("bsmint0001"), T(" the gulls\nlow\n"), B("bsmint0002", "b roll-"), T(" drone")]),
    anchored: 2
  });
  const commentedCell = cells.decode(commented);
  const todo = brollAnchorTodo(commentedCell, "r1", plan);
  assert.deepEqual(todo, []);
  assert.deepEqual(anchorBrollCell(commentedCell, todo), { cell: commentedCell, anchored: 0 });
  assert.deepEqual(brollMarkerLines(typedCell).map((m) => m.index), [0, 2]);
});

test("anchoring a commented key that repeats an earlier id gives it a fresh id and keeps its comment", () => {
  const first = cells.html([B("bsA"), T(" the gulls")]);
  const repeat = cells.html([T("intro\n"), B("bsA", "B-roll:", { cmt: ["c1"] }), T(" the gulls", { cmt: ["c1"] })]);
  const state = doc<BrollState>({
    rows: [{ id: "r0", visualText: first, audioText: EMPTY }, { id: "r1", visualText: repeat, audioText: EMPTY }],
    brollShots: [shot("bsA", "the gulls", { status: "shot" })],
    productionTags: []
  });
  const plan = planBrollAnchors(state, readers, countingIds());
  assert.deepEqual(Object.entries(plan), [[brollLineKey("r1", 0), "bsmint0001"]]);
  const cell = cells.decode(repeat);
  assert.deepEqual(anchorBrollCell(cell, brollAnchorTodo(cell, "r1", plan)), {
    cell: normalizeCell([T("intro\n"), B("bsmint0001", "B-roll:", { cmt: ["c1"] }), T(" the gulls", { cmt: ["c1"] })]),
    anchored: 1
  });
});

test("INV-56: a shot shows props tagged on its lines and hand-added ones by registry id; a created shot stores none", () => {
  const registry: RegistryTag[] = [
    { id: "t_mug", cat: "prop", name: "Red mug", status: "have" },
    { id: "t_kettle", cat: "prop", name: "Kettle" }
  ];
  const state = doc<BrollState>({
    rows: [
      { id: "r0", visualText: cells.html([B("b1"), T(" the "), tag("prop", "Red mug", "red mug"), T(" on the sill")]), audioText: EMPTY },
      { id: "r1", visualText: cells.html([B("b2"), T(" a "), tag("prop", "Lamp", "lamp")]), audioText: EMPTY }
    ],
    brollShots: [shot("b1", "the red mug on the sill", {
      props: [{ id: "t_mug", name: "Red mug" }, { id: "", name: "Boat hook" }, { id: "t_kettle", name: "old kettle name" }, null]
    })],
    productionTags: registry
  });
  const res = { entries: brollEntries(state, readers, countingIds(), plainTextOf), plan: planBrollRecords(state, readers, countingIds(), plainTextOf, null) };
  assert.deepEqual(res.entries[0]?.props, [
    { key: "t:t_mug", id: "t_mug", name: "Red mug", status: "have", auto: true, hand: true, tracked: true, ref: "t_mug" },
    { key: "n:boat hook", id: "", name: "Boat hook", status: "", auto: false, hand: true, tracked: false, ref: "n:boat hook" },
    { key: "t:t_kettle", id: "t_kettle", name: "Kettle", status: "needed", auto: false, hand: true, tracked: true, ref: "t_kettle" }
  ]);
  assert.deepEqual(res.entries[1]?.props, [
    { key: "n:lamp", id: "", name: "Lamp", status: "", auto: true, hand: false, tracked: false, ref: "" }
  ]);
  assert.deepEqual(res.plan.create.map((c) => c.props), [[]]);
});

test("INV-56: renaming a prop is planned per shot, by id and by name for a prop with none, and normalised", () => {
  const state = {
    brollShots: [
      shot("s1", "one", { props: [{ id: "t_k", name: "Kettle" }, { id: "", name: "kettle" }, { id: "", name: "Mug" }] }),
      shot("s2", "two"),
      { id: "s3", name: "three" },
      shot("s4", "four", { props: [null, { id: "", name: "old" }] })
    ],
    productionTags: [{ id: "t_k", cat: "prop", name: "Copper kettle" }, { id: "t_m", cat: "prop", name: "Mug" }]
  };
  const before = JSON.stringify(state);
  assert.deepEqual(brollPropsRenamed(state, "t_k", "kettle", "t_k", "Copper kettle"), [
    { at: 0, props: [{ id: "t_k", name: "Copper kettle" }, { id: "t_m", name: "Mug" }] }
  ]);
  assert.deepEqual(brollPropsRenamed(state, "t_k", "", "t_m", "Mug"), [
    { at: 0, props: [{ id: "t_m", name: "Mug" }, { id: "", name: "kettle" }] }
  ], "folding onto another entry re-points the shot at it");
  assert.equal(JSON.stringify(state), before, "the plan leaves the shots to the caller");
  assert.deepEqual(brollPropsRenamed(state, "t_k", "", "", "Copper pot"), [
    { at: 0, props: [{ id: "t_k", name: "Copper kettle" }, { id: "", name: "kettle" }, { id: "t_m", name: "Mug" }] }
  ], "with no new id a renamed prop keeps its own, and the registry names it");
  assert.deepEqual(brollPropsRenamed(state, null, "old", null, "New"), [
    { at: 3, props: [{ id: "", name: "New" }] }
  ], "with no ids at all a prop is renamed by name and stays untracked");
  assert.deepEqual(brollPropsRenamed({
    brollShots: [shot("s5", "five", { props: [{ id: "t_other", name: "Kettle" }] })],
    productionTags: []
  }, "t_k", "kettle", "t_k", "Copper kettle"), [], "a prop with an id of its own is not taken for the old name's");
  assert.deepEqual(brollPropsRenamed(null, "t_k", "kettle", "t_k", "x"), []);
  assert.deepEqual(brollPropsRenamed({ productionTags: [] }, "t_k", "kettle", "t_k", "x"), []);
});

test("the seeds read the scene's audio as plain text and its first location tag, cut to size", () => {
  const row = {
    id: "r1",
    visualText: cells.html([tag("location", "L".repeat(85), "there")]),
    audioText: cells.html([T("w".repeat(2005))])
  };
  assert.equal(brollSeedRef(row, plainTextOf), "w".repeat(2000));
  assert.equal(brollSeedLocation(row, readers), "L".repeat(80));
  assert.equal(brollSeedRef(null, plainTextOf), "");
  assert.equal(brollSeedLocation(undefined, readers), "");
});

test("the shot list sorts by scene and line, then shots outside the script by name", () => {
  const list = [
    { rowIndex: -1, ordinal: -1, name: "b" }, { rowIndex: 1, ordinal: 0, name: "z" }, { rowIndex: 0, ordinal: 1, name: "y" },
    { rowIndex: -1, ordinal: -1, name: "a" }, { rowIndex: 0, ordinal: 0, name: "x" }, { rowIndex: -1, ordinal: -1, name: undefined }
  ];
  const copy = jsonCopy(list);
  assert.deepEqual(brollSortedForList(list).map((e) => e.name), ["x", "y", "z", undefined, "a", "b"]);
  assert.deepEqual(jsonCopy(list), copy, "the input keeps its order");
});

test("brollCountIn counts the items in a row's visual cell and is zero for a row with none", () => {
  const item = { id: "k", name: "Shot", desc: "" };
  const counting = { brollInField: (html: string | null | undefined) => (html === "two" ? [item, item] : html ? [item] : []) };
  assert.equal(brollCountIn({ visualText: "two" }, counting), 2);
  assert.equal(brollCountIn({ visualText: "one" }, counting), 1);
  assert.equal(brollCountIn({ visualText: "" }, counting), 0);
  assert.equal(brollCountIn({}, counting), 0);
  assert.equal(brollCountIn(null, counting), 0);
  assert.equal(brollCountIn(undefined, counting), 0);
});
