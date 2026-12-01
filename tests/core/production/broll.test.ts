import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anchorBrollCell,
  brollAnchorTodo,
  brollCountIn,
  brollCellLines,
  brollEntries,
  brollInCell,
  brollLineKey,
  brollMarkerLines,
  brollPropsInCell,
  brollPropsRenamed,
  brollRenamedCell,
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
import type { Marks, Run } from "../../../src/core/text/runs.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { migratedThenSet } from "../migrate-ports.ts";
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

const renamed = (cell: Run[], ordinal: number, id: string, was: string, now: string) => {
  const out = brollRenamedCell(normalizeCell(cell), ordinal, id, was, now);
  return out && normalizeCell(out);
};

test("a rename changes only the words that changed: tags, comments, formatting and the rest of the cell stay", () => {
  const before = [T("Desk\n"), B("b1"), T(" pencil on "), tag("prop", "toothpick", "the toothpick"), T(" there\nslowly")];
  assert.deepEqual(renamed(before, 0, "b1", "pencil on the toothpick there", "Pencil on the toothpick there"),
    normalizeCell([T("Desk\n"), B("b1"), T(" Pencil on "), tag("prop", "toothpick", "the toothpick"), T(" there\nslowly")]));
  assert.deepEqual(renamed(before, 0, "b1", "pencil on the toothpick there", "pencil on the toothpick there, slow"),
    normalizeCell([T("Desk\n"), B("b1"), T(" pencil on "), tag("prop", "toothpick", "the toothpick"), T(" there, slow\nslowly")]));

  const commented = [B("b1"), T(" open the "), T("shutter", { cmt: ["c1"] })];
  assert.deepEqual(renamed(commented, 0, "b1", "open the shutter", "open the shutter (tripod)"),
    normalizeCell([B("b1"), T(" open the "), T("shutter", { cmt: ["c1"] }), T(" (tripod)")]), "an append after a comment stays out of it");
  assert.deepEqual(renamed(commented, 0, "b1", "open the shutter", "open the Shutter"),
    normalizeCell([B("b1"), T(" open the "), T("Shutter", { cmt: ["c1"] })]), "a change inside a comment keeps it");

  const bold = [B("b1", "B-roll:", { cmt: ["c2"] }), T(" a "), T("wide", { b: true }), T(" shot")];
  assert.deepEqual(renamed(bold, 0, "b1", "a wide shot", "a wide shot of the quay"),
    normalizeCell([B("b1", "B-roll:", { cmt: ["c2"] }), T(" a "), T("wide", { b: true }), T(" shot of the quay")]), "the key keeps its comment");
});

test("a rename keeps the line past the name limit, and writes a name onto a bare key with a space", () => {
  const long = "word ".repeat(60).trim();
  const shown = long.slice(0, 200).trimEnd();
  const out = renamed([B("b1"), T(" " + long)], 0, "b1", shown, "Word" + shown.slice(4));
  assert.deepEqual(out, normalizeCell([B("b1"), T(" Word" + long.slice(4))]));
  assert.deepEqual(renamed([T("x\n"), B("b1")], 0, "b1", "", "Wide"), normalizeCell([T("x\n"), B("b1"), T(" Wide")]));
  assert.deepEqual(renamed([B("b1"), T("tight")], 0, "b1", "tight", "loose"), normalizeCell([B("b1"), T(" loose")]));
});

test("a rename keys a line that had no key, and re-keys one holding another shot's id, keeping its marks", () => {
  assert.deepEqual(renamed([T("intro\n  B-roll — the gulls")], 0, "bsNew", "the gulls", "the gulls, low"),
    normalizeCell([T("intro\n"), B("bsNew"), T(" the gulls, low")]));
  assert.deepEqual(renamed([B("old", "B-roll:", { cmt: ["c3"] }), T(" gulls")], 0, "bsNew", "gulls", "gulls low"),
    normalizeCell([B("bsNew", "B-roll:", { cmt: ["c3"] }), T(" gulls low")]));
});

test("a rename that edits a key inside the name replaces that whole key, and one beside an edit keeps it", () => {
  const inner = [B("b1"), T(" x "), B("b2"), T(" y")];
  assert.deepEqual(renamed(inner, 0, "b1", "x B-roll: y", "x B-ROLL: y"), normalizeCell([B("b1"), T(" x B-ROLL: y")]));
  assert.deepEqual(renamed(inner, 0, "b1", "x B-roll: y", "x B-rolls: y"), normalizeCell([B("b1"), T(" x B-rolls: y")]));
  assert.deepEqual(renamed(inner, 0, "b1", "x B-roll: y", "x B-roll: yz"), normalizeCell([B("b1"), T(" x "), B("b2"), T(" yz")]));
  assert.deepEqual(renamed(inner, 0, "b1", "x B-roll: y", "xx B-roll: y"), normalizeCell([B("b1"), T(" xx "), B("b2"), T(" y")]));
});

test("a rename whose edit spans a video card or a picture keeps it and edits only the words around it", () => {
  const video: Run = { atom: "video", href: "https://youtu.be/x", host: "youtu.be", text: "", marks: {} };
  const image: Run = { atom: "image", ref: { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" }, text: "", marks: {} };
  assert.deepEqual(renamed([B("b1"), T(" drone"), video, T("shot over the pier")], 0, "b1", "droneshot over the pier", "plane over the pier"),
    normalizeCell([B("b1"), T(" plane"), video, T(" over the pier")]));
  assert.deepEqual(renamed([B("b1"), T(" wide "), image, T(" shot\nnext")], 0, "b1", "wide  shot", "close"),
    normalizeCell([B("b1"), T(" close"), image, T("\nnext")]));
  assert.deepEqual(renamed([B("b1"), T(" a "), video, T(" b "), image, T(" c")], 0, "b1", "a  b  c", "z"),
    normalizeCell([B("b1"), T(" z"), video, image]));
  assert.deepEqual(renamed([T("B-roll: x"), video, T("y")], 0, "bsNew", "xy", "q"), normalizeCell([B("bsNew"), T(" q"), video]));
});

test("a rename that edits words on both sides keeps the marks of the words between them", () => {
  const before = [B("b1"), T(" wide shot of the "), T("shutter", { cmt: ["c1"] }), T(" with the "), tag("prop", "toothpick", "toothpick"),
    T(" at "), T("dawn", { b: true })];
  assert.deepEqual(renamed(before, 0, "b1", "wide shot of the shutter with the toothpick at dawn", "tight shot of the shutter with the toothpick at dusk"),
    normalizeCell([B("b1"), T(" tight shot of the "), T("shutter", { cmt: ["c1"] }), T(" with the "), tag("prop", "toothpick", "toothpick"),
      T(" at "), T("dusk", { b: true })]));
  assert.deepEqual(renamed(before, 0, "b1", "wide shot of the shutter with the toothpick at dawn", "a shot of the shutter and the toothpick, dawn"),
    normalizeCell([B("b1"), T(" a shot of the "), T("shutter", { cmt: ["c1"] }), T(" and the "), tag("prop", "toothpick", "toothpick"),
      T(", "), T("dawn", { b: true })]));
});

test("a rename matches words, never spaces: a word that stays keeps its marks wherever it moves", () => {
  const shutter = T("shutter", { cmt: ["c1"], b: true });
  assert.deepEqual(renamed([B("b1"), T(" Wide "), shutter, T(" shot")], 0, "b1", "Wide shutter shot", "Close on shutter"),
    normalizeCell([B("b1"), T(" Close on "), shutter]));
  assert.deepEqual(renamed([B("b1"), T(" Wide "), shutter, T(" shot")], 0, "b1", "Wide shutter shot", "A tight shutter"),
    normalizeCell([B("b1"), T(" A tight "), shutter]));
});

test("an edit inside a link or tag keeps the marks of the words in it that did not change", () => {
  const link = "https://e.x/kit";
  const before = [B("b1"), T(" the "), T("red ", { href: link }), T("camera", { href: link, cmt: ["c1"], b: true }), T(" kit", { href: link })];
  assert.deepEqual(renamed(before, 0, "b1", "the red camera kit", "the Red camera kit"),
    normalizeCell([B("b1"), T(" the "), T("Red ", { href: link }), T("camera", { href: link, cmt: ["c1"], b: true }), T(" kit", { href: link })]));
  assert.deepEqual(renamed(before, 0, "b1", "the red camera kit", "the red camera tripod kit"),
    normalizeCell([B("b1"), T(" the "), T("red ", { href: link }), T("camera", { href: link, cmt: ["c1"], b: true }), T(" tripod kit", { href: link })]));
});

test("a name cut inside a word never drops or joins the hidden rest of that word", () => {
  const lead = "a ".repeat(95);
  const line = lead + "on the careful after";
  const shown = line.slice(0, 200);
  assert.ok(shown.endsWith("the car"));
  const cell = [B("b1"), T(" " + line)];
  assert.deepEqual(renamed(cell, 0, "b1", shown, lead + "on shutter"), normalizeCell([B("b1"), T(" " + lead + "on shutter eful after")]));
  assert.deepEqual(renamed(cell, 0, "b1", shown, shown + " and more"), normalizeCell([B("b1"), T(" " + lead + "on the careful and more after")]));
  assert.deepEqual(renamed(cell, 0, "b1", shown, lead + "on the"), normalizeCell([B("b1"), T(" " + lead + "on the eful after")]));
  assert.deepEqual(renamed(cell, 0, "b1", shown, "A " + shown.slice(2)), normalizeCell([B("b1"), T(" A " + line.slice(2))]));
});

test("a rename never splits a tag or a link: an edit inside one rewrites it whole and it stays one", () => {
  const before = [B("b1"), T(" the "), tag("prop", "toothpick", "toothpick"), T(" by the "), T("door", { href: "https://e.x/" })];
  const name = "the toothpick by the door";
  assert.deepEqual(renamed(before, 0, "b1", name, "the toothp-ick by the door"),
    normalizeCell([B("b1"), T(" the "), tag("prop", "toothpick", "toothp-ick"), T(" by the "), T("door", { href: "https://e.x/" })]));
  assert.deepEqual(renamed(before, 0, "b1", name, "the toothpck by the dor"),
    normalizeCell([B("b1"), T(" the "), tag("prop", "toothpick", "toothpck"), T(" by the "), T("dor", { href: "https://e.x/" })]));
  assert.deepEqual(renamed(before, 0, "b1", name, "the toothpicks by the doors"),
    normalizeCell([B("b1"), T(" the "), tag("prop", "toothpick", "toothpick"), T("s by the "), T("door", { href: "https://e.x/" }), T("s")]),
    "text typed just after a tag or link stays outside it");
});

test("a rename never joins two spans of one tag that have different links or comments", () => {
  const u1 = "https://e.x/1", u2 = "https://e.x/2";
  const desk = (text: string, marks: { href?: string; cmt?: string[] }) => tag("prop", "desk", text, marks);
  assert.deepEqual(renamed([B("b1"), T(" "), desk("Desk ", { href: u1 }), T("and "), desk("desk", { href: u2 })], 0, "b1", "Desk and desk", "Desk desk"),
    normalizeCell([B("b1"), T(" "), desk("Desk", { href: u1 }), T(" "), desk("desk", { href: u2 })]));
  assert.deepEqual(renamed([B("b1"), T(" "), desk("Desk ", { cmt: ["c1"] }), T("and "), desk("desk", {})], 0, "b1", "Desk and desk", "Desk desk"),
    normalizeCell([B("b1"), T(" "), desk("Desk", { cmt: ["c1"] }), T(" "), desk("desk", {})]));
});

test("a rename keys an unkeyed line whose old key runs from the marker into the name, keeping the whole new name", () => {
  const legacy = [T("x\n"), B("old", "B-roll: Wide", { b: true }), T(" Desk")];
  assert.deepEqual(renamed(legacy, 0, "bsNew", "Wide Desk", "Tight Desk"), normalizeCell([T("x\n"), B("bsNew"), T(" Tight Desk")]));
  assert.deepEqual(renamed(legacy, 0, "bsNew", "Wide Desk", "Wide Desks"), normalizeCell([T("x\n"), B("bsNew"), T(" Wide Desks")]));
});

test("a rename that keys an unkeyed line keeps a video card inside the marker", () => {
  const video: Run = { atom: "video", href: "https://youtu.be/x", host: "youtu.be", text: "", marks: {} };
  assert.deepEqual(renamed([T("B-"), video, T("roll: Wide Desk")], 0, "bsNew", "Wide Desk", "Tight Desk"),
    normalizeCell([B("bsNew"), T(" "), video, T("Tight Desk")]));
});

test("seeded: a rename keeps the marks of each kept word when words share a tag with different links or comments", () => {
  let seed = 0x1884b8af, spanned = 0;
  const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
  const extras: { href?: string; cmt?: string[] }[] = [{}, { href: "https://e.x/1" }, { href: "https://e.x/2" }, { cmt: ["c1"] }, { cmt: ["c2"] }];
  for (let round = 0; round < 1500; round++) {
    const count = 2 + rand(6);
    const words = Array.from({ length: count }, (_, k) => "w" + k);
    const runs = words.flatMap((word, k) => {
      const space = k < count - 1 ? " " : "";
      if (rand(3) === 0) return [T(word + space)];
      const marks = extras[rand(extras.length)];
      return rand(2) ? [tag("prop", "p" + rand(2), word + space, marks)] : [tag("prop", "p" + rand(2), word, marks), T(space)];
    });
    const cell = normalizeCell([B("b1"), T(" "), ...runs]);
    const before = cell.flatMap((run) => (run.atom ? [] : [...run.text].map(() => run.marks)));
    const at = (list: string[], k: number) => 1 + list.slice(0, k).join(" ").length + (k ? 1 : 0);
    const now: string[] = [], kept: number[] = [];
    words.forEach((word, k) => {
      const fate = rand(4);
      if (fate === 0) return;
      if (fate === 1) now.push("r" + k);
      else { kept.push(now.length); now.push(word); }
    });
    if (!now.length) continue;
    const marksOf = (word: string) => before[at(words, words.indexOf(word))] as Marks;
    if (kept.some((n, k) => {
      const was = now[kept[k - 1] as number] as string, word = now[n] as string;
      return k > 0 && n - (kept[k - 1] as number) === 1 && words.indexOf(word) - words.indexOf(was) > 1 &&
        !!marksOf(word).tag && marksOf(word).tag === marksOf(was).tag && JSON.stringify(marksOf(word)) !== JSON.stringify(marksOf(was));
    })) spanned++;
    const out = renamed(cell, 0, "b1", words.join(" "), now.join(" "));
    assert.ok(out, words.join(" "));
    const chars = out.flatMap((run) => (run.atom ? [] : [...run.text].map(() => run.marks)));
    for (const k of kept) {
      const word = now[k] as string, from = at(words, words.indexOf(word)), to = at(now, k);
      for (let c = 0; c < word.length; c++) {
        assert.deepEqual(chars[to + c], before[from + c], JSON.stringify(cell) + " -> " + now.join(" ") + " at " + word);
      }
    }
    assert.equal(out.filter((run) => !run.atom).map((run) => run.text).join(""), " " + now.join(" "));
  }
  assert.ok(spanned > 40, "renames that bring two kept words of one tag with different marks together: " + spanned);
});

test("seeded: a rename keeps every mark on each word it did not change", () => {
  let seed = 3, spanned = 0;
  const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
  const looks: { cmt?: string[]; b?: true; href?: string }[] = [{}, {}, { cmt: ["c1"] }, { b: true }, { href: "https://e.x/" }];
  for (let round = 0; round < 600; round++) {
    const count = 2 + rand(8);
    const words = Array.from({ length: count }, (_, k) => "w" + k + "x".repeat(rand(3)));
    const kinds = words.map(() => rand(looks.length + 1));
    const runs = words.map((word, k) => (kinds[k] === looks.length ? tag("prop", "p" + k, word) : T(word, looks[kinds[k] as number])));
    const cell = [B("b1"), ...runs.flatMap((run) => [T(" "), run])];
    const now: string[] = [], kept: number[] = [];
    words.forEach((word, k) => {
      if (rand(4) === 0) now.push("n" + k + "y".repeat(rand(3)));
      const fate = rand(5);
      if (fate === 0) return;
      if (fate === 1) now.push("r" + k);
      else { kept.push(now.length); now.push(word); }
    });
    if (!now.length) continue;
    if (kept.some((at, k) => k > 0 && at - (kept[k - 1] as number) > 1)) spanned++;
    const out = renamed(cell, 0, "b1", words.join(" "), now.join(" "));
    assert.ok(out, words.join(" "));
    const chars = out.flatMap((run) => (run.atom ? [] : [...run.text].map(() => run.marks)));
    const starts = now.map((_, k) => 1 + now.slice(0, k).join(" ").length + (k ? 1 : 0));
    for (const k of kept) {
      const word = now[k] as string, want = (runs[words.indexOf(word)] as Run).marks;
      for (let c = 0; c < word.length; c++) assert.deepEqual(chars[(starts[k] as number) + c], want, words.join(" ") + " -> " + now.join(" ") + " at " + word);
    }
    assert.equal(out.filter((run) => !run.atom).map((run) => run.text).join(""), " " + now.join(" "));
  }
  assert.ok(spanned > 100, "renames with a changed stretch between two kept words: " + spanned);
});

test("a rename finds nothing to do on a line that is gone or no longer holds the old name", () => {
  assert.equal(renamed([B("b1"), T(" gulls")], 1, "b1", "gulls", "terns"), null);
  assert.equal(renamed([B("b1"), T(" gulls")], 0, "b1", "terns", "gulls"), null);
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
