import { test } from "node:test";
import assert from "node:assert/strict";
import {
  byId, commentContentEqual, conflictComment, mergeComments, mergeRows, rowContentEqual, rowFieldKey
} from "../../../src/core/merge/rows.ts";
import type { MergeComment, MergeConflict, MergeRow, MergeStats } from "../../../src/core/merge/rows.ts";
import { PROTOTYPE_IDS } from "../../../src/core/document/id-map.ts";
import type { MergeDoc } from "../../../src/core/merge/states.ts";
import { textMergeContext } from "../../../src/core/merge/text-field.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import type { Run } from "../../../src/core/text/runs.ts";
import { T } from "../text/cells.ts";
import { EDITOR, FIXED_ISO, countingIds, fakeDecoder, fixedClock, jsonCopy } from "./fakes.ts";

const OLD = "2026-01-01T09:00:00.000Z";
const pic = (ch: string) => ({ sha256: ch.repeat(64), width: 640, height: 360, mime: "image/png" });

function row(id: string, audio: Run[] | string, extra?: Partial<MergeRow>): MergeRow {
  return Object.assign({
    id: id, status: "todo", visualText: "", audioText: typeof audio === "string" ? audio : toHtml(audio),
    imageRef: null, updatedAt: OLD, updatedBy: "Base Writer"
  }, extra || {});
}

function runRows(cells: Run[][], base: MergeDoc | null, mine: MergeDoc, theirs: MergeDoc) {
  const { decode } = fakeDecoder(cells);
  const conflicts: MergeConflict[] = [];
  const stats: MergeStats = { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 };
  const before = JSON.stringify([base, mine, theirs]);
  const text = textMergeContext(decode, base, mine, theirs);
  const rows = mergeRows(base, mine, theirs, {
    text: text, conflicts: conflicts, stats: stats, clock: fixedClock, editor: function () { return EDITOR; }
  });
  assert.equal(JSON.stringify([base, mine, theirs]), before, "the inputs are left as they were");
  return { rows: rows, conflicts: conflicts, stats: stats };
}

test("byId maps by id, the last entry winning, into a map with no prototype", () => {
  const a = { id: "a", n: 1 }, a2 = { id: "a", n: 2 }, b = { id: "b", n: 3 };
  const map = byId([a, b, a2]);
  assert.deepEqual(Object.keys(map), ["a", "b"]);
  assert.equal(map.a, a2);
  assert.deepEqual(Object.keys(byId(null)), []);
  assert.equal(Object.getPrototypeOf(byId([])), null);
});

test("byId stores an id of __proto__ like any other, and a missing prototype name is missing (#278)", () => {
  const p = { id: "__proto__", n: 1 };
  const map = byId([p]);
  assert.deepEqual(Object.keys(map), ["__proto__"]);
  assert.equal(map["__proto__"], p);
  assert.equal(Object.getPrototypeOf(map), null);
  PROTOTYPE_IDS.forEach((id) => {
    assert.equal(byId([])[id], undefined, id);
    const item = { id: id };
    assert.equal(byId([item])[id], item, id);
  });
});

test("a row's field keys and content equality ignore stamps but not a set length", () => {
  const r = row("r1", [T("Hi.")], { imageRef: pic("a"), imageLinks: [{ href: "https://v.example/1", poster: true }], lengthSeconds: 12 });
  assert.equal(rowFieldKey(r, "imageRef"), "a".repeat(64));
  assert.equal(rowFieldKey(r, "imageLinks"), "u:https://v.example/1*");
  assert.equal(rowFieldKey(r, "moreImages"), null);
  assert.equal(rowFieldKey(r, "audioText"), toHtml([T("Hi.")]));
  assert.equal(rowFieldKey(r, "visualText"), null);
  assert.equal(rowFieldKey(null, "audioText"), null);
  assert.equal(rowFieldKey({ imageRef: { sha256: 7 } }, "imageRef"), null);
  assert.equal(rowContentEqual(r, Object.assign(jsonCopy(r), { updatedAt: FIXED_ISO, updatedBy: "Someone", status: "shot" })), true);
  assert.equal(rowContentEqual(r, Object.assign(jsonCopy(r), { lengthSeconds: 13 })), false);
  assert.equal(rowContentEqual(r, Object.assign(jsonCopy(r), { lengthSeconds: -1 })), false);
  assert.equal(rowContentEqual(row("x", ""), row("y", "", { lengthSeconds: "12" })), true);
  assert.equal(rowContentEqual(r, null), false);
});

test("comment content equality looks at the body, resolution, assignee and replies only", () => {
  const c: MergeComment = { id: "c1", body: "Look", resolved: false, assignee: "", replies: [], updatedAt: OLD };
  assert.equal(commentContentEqual(c, { id: "c1", body: "Look", updatedAt: FIXED_ISO, author: "Other" }), true);
  assert.equal(commentContentEqual(c, Object.assign(jsonCopy(c), { body: "Look again" })), false);
  assert.equal(commentContentEqual(c, Object.assign(jsonCopy(c), { resolved: true })), false);
  assert.equal(commentContentEqual(c, Object.assign(jsonCopy(c), { assignee: "Ada" })), false);
  assert.equal(commentContentEqual(c, Object.assign(jsonCopy(c), { replies: [{ id: "rp1" }] })), false);
  assert.equal(commentContentEqual(c, null), false);
});

const ONE = [T("one two")], ONE_M = [T("ONE two")], ONE_T = [T("one TWO")], ONE_MT = [T("ONE TWO")];
const TWO = [T("two")], THREE = [T("three")], FOUR = [T("four")], FOUR_M = [T("four, mine")];
const NEW_M = [T("mine new")], NEW_T = [T("theirs new")];

test("rows: a one-sided swap survives in either orientation", () => {
  const base = { rows: [row("a", ONE), row("b", TWO)] };
  const changed = { rows: [row("b", TWO), row("a", ONE)] };
  for (const [mine, theirs] of [[changed, base], [base, changed], [changed, changed]] as const) {
    assert.deepEqual(runRows([ONE, TWO], base, mine, theirs).rows, changed.rows);
  }
});

test("rows: a local reorder combines with incoming edits and additions without changing content merge decisions", () => {
  const base = { rows: [row("a", ONE), row("b", TWO), row("c", THREE), row("d", FOUR)] };
  const mine = { rows: [row("b", TWO), row("x", NEW_M), row("a", ONE_M), row("c", THREE)] };
  const theirs = { rows: [row("a", ONE_T), row("b", TWO), row("y", NEW_T), row("c", THREE), row("d", FOUR_M)] };
  const result = runRows([ONE, ONE_M, ONE_T, TWO, THREE, FOUR, FOUR_M, NEW_M, NEW_T], base, mine, theirs);
  assert.deepEqual(result.rows, [mine.rows[0], theirs.rows[2], mine.rows[1],
    row("a", ONE_MT, { updatedAt: FIXED_ISO, updatedBy: EDITOR }), mine.rows[3], theirs.rows[4]]);
  assert.deepEqual(result.stats, { rowsFromThem: 0, rowsFromMe: 1, rowsAddedByMe: 1, rowsAddedByThem: 1 });
  assert.deepEqual(result.conflicts, []);
});

test("rows: competing reorders and merges without a base retain incoming order", () => {
  const base = { rows: [row("a", ONE), row("b", TWO), row("c", THREE)] };
  const mine = { rows: [row("b", TWO), row("a", ONE), row("c", THREE)] };
  const theirs = { rows: [row("a", ONE), row("c", THREE), row("b", TWO)] };
  for (const original of [base, null]) {
    assert.deepEqual(runRows([ONE, TWO, THREE], original, mine, theirs).rows, theirs.rows);
    assert.deepEqual(runRows([ONE, TWO, THREE], original, theirs, mine).rows, mine.rows);
  }
});

test("rows: inserts land after their neighbour, deletes of untouched rows hold, edits merge and stamp mine", () => {
  const base = { rows: [row("r1", ONE), row("r2", TWO), row("r3", THREE), row("r4", FOUR)] };
  const mine = { rows: [row("r1", ONE_M, { updatedBy: "Mine" }), row("r2", TWO), row("rM", NEW_M), row("r4", FOUR_M, { updatedBy: "Mine" })] };
  const theirs = { rows: [row("r1", ONE_T, { updatedBy: "Theirs" }), row("r2", TWO), row("r3", THREE), row("rT", NEW_T)] };
  const r = runRows([ONE, ONE_M, ONE_T, TWO, THREE, FOUR, FOUR_M, NEW_M, NEW_T], base, mine, theirs);
  assert.deepEqual(r.rows.map((x) => x.id), ["r1", "r2", "rM", "r4", "rT"]);
  assert.deepEqual(r.rows[0], row("r1", ONE_MT, { updatedAt: FIXED_ISO, updatedBy: EDITOR }));
  assert.deepEqual(r.rows[1], row("r2", TWO));
  assert.deepEqual(r.rows[3], mine.rows[3]);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.stats, { rowsFromThem: 0, rowsFromMe: 1, rowsAddedByMe: 1, rowsAddedByThem: 1 });
});

test("rows: a word changed two ways is a conflict that keeps theirs and is not stamped", () => {
  const CAT = [T("the cat sat")], DOG = [T("the dog sat")], COW = [T("the cow sat")];
  const r = runRows([CAT, DOG, COW], { rows: [row("r1", CAT)] }, { rows: [row("r1", DOG)] },
    { rows: [row("r1", COW, { updatedBy: "Theirs" })] });
  assert.deepEqual(r.rows, [row("r1", COW, { updatedBy: "Theirs" })]);
  assert.deepEqual(r.conflicts, [{ rowId: "r1", field: "audioText", mine: toHtml(DOG), theirs: toHtml(COW) }]);
  assert.deepEqual(r.stats, { rowsFromThem: 1, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 });
});

test("rows: a picture only I changed comes with its name and drawing; changed both ways it is a conflict", () => {
  const ann = { imageRef: pic("f"), marks: [{ kind: "pen" }] };
  const base = { rows: [row("r1", "", { imageRef: pic("a"), imageName: "a.png" }), row("r2", "", { imageRef: pic("b") })] };
  const mine = { rows: [row("r1", "", { imageRef: pic("e"), imageAnnotation: ann }), row("r2", "", { imageRef: pic("1") })] };
  const theirs = { rows: [row("r1", "", { imageRef: pic("a"), imageName: "a.png" }), row("r2", "", { imageRef: pic("2") })] };
  const r = runRows([], base, mine, theirs);
  assert.deepEqual(r.rows[0], row("r1", "", { imageRef: pic("e"), imageAnnotation: ann, updatedAt: FIXED_ISO, updatedBy: EDITOR }));
  assert.deepEqual(r.rows[1], theirs.rows[1]);
  assert.deepEqual(r.conflicts, [{ rowId: "r2", field: "imageRef", mine: pic("1"), theirs: pic("2") }]);
});

test("rows: the further status wins, a set length follows the side that changed it, and gallery lists merge", () => {
  const v = (s: string) => ({ href: "https://v.example/" + s });
  const base = { rows: [row("r1", "", { status: "ready", lengthSeconds: 12, imageLinks: [v("a")] })] };
  const mine = { rows: [row("r1", "", { status: "todo", lengthSeconds: 20, imageLinks: [v("a"), v("m")] })] };
  const theirs = { rows: [row("r1", "", { status: "shot", lengthSeconds: 12, imageLinks: [v("a"), v("t")] })] };
  const r = runRows([], base, mine, theirs);
  assert.deepEqual(r.rows[0], row("r1", "", {
    status: "shot", lengthSeconds: 20, imageLinks: [v("a"), v("t"), v("m")], updatedAt: FIXED_ISO, updatedBy: EDITOR
  }));
  assert.deepEqual(r.stats, { rowsFromThem: 0, rowsFromMe: 1, rowsAddedByMe: 0, rowsAddedByThem: 0 });
});

test("rows: a cell theirs holds as null, or not at all, is left so when the merge keeps it", () => {
  const holed = () => {
    const r = row("r1", [T("One.")], { visualText: null });
    Reflect.deleteProperty(r, "audioText");
    return r;
  };
  const r = runRows([], { rows: [holed()] }, { rows: [holed()] }, { rows: [holed()] });
  assert.equal(r.rows[0]?.visualText, null);
  assert.equal("audioText" in (r.rows[0] as MergeRow), false);
  assert.deepEqual(r.rows, [holed()]);
});

test("rows: equal status ranks keep mine, and an unknown status ranks as todo, before migration", () => {
  const status = (mine: string, theirs: string) => runRows([ONE], { rows: [row("r1", ONE)] },
    { rows: [row("r1", ONE, { status: mine })] }, { rows: [row("r1", ONE, { status: theirs })] }).rows[0]?.status;
  assert.equal(status("todo", "bogus"), "todo");
  assert.equal(status("bogus", "todo"), "bogus");
  assert.equal(status("bogus", "ready"), "ready");
  assert.equal(status("shot", "ready"), "shot");
});

test("rows: one id added on both sides has no base, so an empty cell of mine beside their text is a conflict", () => {
  const r = runRows([ONE, TWO], { rows: [row("r1", ONE)] },
    { rows: [row("r1", ONE), row("r9", "")] }, { rows: [row("r1", ONE), row("r9", TWO)] });
  assert.deepEqual(r.conflicts, [{ rowId: "r9", field: "audioText", mine: null, theirs: toHtml(TWO) }]);
  assert.deepEqual(r.rows.map((x) => x.id), ["r1", "r9"]);
  assert.equal(r.rows[1]?.audioText, toHtml(TWO));
});

test("rows: with no base nothing is a delete, and a row only they hold counts as theirs", () => {
  const r = runRows([ONE, TWO], null, { rows: [row("r1", ONE)] }, { rows: [row("r2", TWO)] });
  assert.deepEqual(r.rows.map((x) => x.id), ["r1", "r2"]);
  assert.deepEqual(r.stats, { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 1, rowsAddedByThem: 1 });
});

const PROTO_IDS = ["constructor", "__proto__", "toString", "hasOwnProperty"];

test("rows with Object.prototype ids: each side's new ones are added once, after their neighbour (#278)", () => {
  const cells = [[T("One.")], [T("Mine ctor.")], [T("Mine proto.")], [T("Their ts.")], [T("Their hop.")]];
  const base = { rows: [row("r1", [T("One.")])] };
  const mine = { rows: [row("r1", [T("One.")]), row("constructor", [T("Mine ctor.")]), row("__proto__", [T("Mine proto.")])] };
  const theirs = { rows: [row("r1", [T("One.")]), row("toString", [T("Their ts.")]), row("hasOwnProperty", [T("Their hop.")])] };
  const r = runRows(cells, base, mine, theirs);
  assert.deepEqual(r.rows.map((x) => x.id), ["r1", "constructor", "__proto__", "toString", "hasOwnProperty"]);
  assert.deepEqual(r.rows.slice(1), [mine.rows[1], mine.rows[2], theirs.rows[1], theirs.rows[2]]);
  assert.deepEqual(r.stats, { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 2, rowsAddedByThem: 2 });
});

test("rows with Object.prototype ids that one side deleted stay deleted, and nothing is blanked (#278)", () => {
  const cells = PROTO_IDS.flatMap((id) => [[T("Row " + id + ".")], [T("Visual " + id + ".")]]);
  const all = [row("r1", "")].concat(PROTO_IDS.map((id) =>
    row(id, [T("Row " + id + ".")], { visualText: toHtml([T("Visual " + id + ".")]) })));
  const byMine = runRows(cells, { rows: jsonCopy(all) }, { rows: [row("r1", "")] }, { rows: jsonCopy(all) });
  assert.deepEqual(byMine.rows, [row("r1", "")]);
  assert.deepEqual(byMine.stats, { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 });
  const byTheirs = runRows(cells, { rows: jsonCopy(all) }, { rows: jsonCopy(all) }, { rows: [row("r1", "")] });
  assert.deepEqual(byTheirs.rows, [row("r1", "")]);
});

test("a row with an Object.prototype id that only one side holds keeps its own status and stamps (#278)", () => {
  PROTO_IDS.forEach((id) => ["todo", "ready", "shot"].forEach((status) => {
    const theirsOnly = row(id, [T("One.")], { status: status, updatedBy: "Theirs" });
    const t = runRows([[T("One.")]], { rows: [] }, { rows: [] }, { rows: [theirsOnly] });
    assert.deepEqual(t.rows, [theirsOnly], id + " " + status);
    const mineOnly = row(id, [T("One.")], { status: status, updatedBy: "Mine" });
    const m = runRows([[T("One.")]], null, { rows: [mineOnly] }, { rows: [] });
    assert.deepEqual(m.rows, [mineOnly], id + " " + status);
  }));
});

test("edits to different fields of a row with an Object.prototype id combine (#278)", () => {
  PROTO_IDS.forEach((id) => {
    const cells = [[T("One.")], [T("One, mine.")], [T("Look.")], [T("Look, theirs.")]];
    const b = row(id, [T("One.")], { visualText: toHtml([T("Look.")]) });
    const m = row(id, [T("One, mine.")], { visualText: toHtml([T("Look.")]) });
    const t = row(id, [T("One.")], { visualText: toHtml([T("Look, theirs.")]), status: "ready" });
    const r = runRows(cells, { rows: [b] }, { rows: [m] }, { rows: [t] });
    assert.deepEqual(r.rows, [row(id, [T("One, mine.")], {
      visualText: toHtml([T("Look, theirs.")]), status: "ready", updatedAt: FIXED_ISO, updatedBy: EDITOR
    })], id);
    assert.deepEqual(r.conflicts, [], id);
  });
});

function cm(id: string, extra?: Partial<MergeComment>): MergeComment {
  return Object.assign({
    id: id, rowId: "r1", field: "audioText", body: "Look at " + id, resolved: false, resolvedBy: null, resolvedAt: null,
    assignee: "", kind: "anchor", createdAt: OLD, updatedAt: OLD, replies: []
  }, extra || {});
}
const reply = (id: string, when: string) => ({ id: id, body: "Reply " + id, createdAt: when });
const at = (day: number) => "2026-02-0" + String(day) + "T09:00:00.000Z";

function mergedThread(base: Partial<MergeComment>, mine: Partial<MergeComment>, theirs: Partial<MergeComment>) {
  const side = (fields: Partial<MergeComment>) => ({ rows: [], comments: [cm("c1", { ...base, ...fields })] });
  return mergeComments(side({}), side(mine), side(theirs))[0] as MergeComment;
}

test("comments: a newer resolution keeps an independent body edit", () => {
  const result = mergedThread({}, { body: "Reworded", updatedAt: at(2) },
    { resolved: true, resolvedBy: "Bo", resolvedAt: at(3), updatedAt: at(3) });
  assert.deepEqual([result.body, result.resolved, result.resolvedBy, result.resolvedAt],
    ["Reworded", true, "Bo", at(3)]);
});

test("comments: a newer assignment keeps an independent body edit", () => {
  const result = mergedThread({}, { body: "Reworded", updatedAt: at(2) }, { assignee: "Bo", updatedAt: at(3) });
  assert.deepEqual([result.body, result.assignee], ["Reworded", "Bo"]);
});

test("comments: editing a reply survives an unchanged reply on disk", () => {
  const original = reply("r1", at(1));
  const edited = { ...original, body: "Reworded", updatedAt: at(2) };
  assert.deepEqual(mergedThread({ replies: [original] }, { replies: [edited] }, {}).replies, [edited]);
});

test("comments: an existing resolution still wins over reopening", () => {
  const result = mergedThread({ resolved: true, resolvedBy: "Bo", resolvedAt: at(1) },
    { resolved: false, resolvedBy: null, resolvedAt: null, updatedAt: at(2) }, {});
  assert.deepEqual([result.resolved, result.resolvedBy, result.resolvedAt], [true, "Bo", at(1)]);
});

test("comments: B-roll, title and thumbnail conflict cards keep an existing resolution", () => {
  for (const record of [
    { list: "brollShots", id: "shot", field: "notes" },
    { list: "titles", id: "title", field: "text" },
    { list: "thumbnails", id: "thumb", field: "note" }
  ]) {
    const result = mergedThread({ kind: "conflict", field: "record", conflictRecord: record,
      resolved: true, resolvedBy: "Ada", resolvedAt: at(1) }, { resolved: false, resolvedBy: null, resolvedAt: null }, {});
    assert.deepEqual([result.resolved, result.resolvedBy, result.resolvedAt], [true, "Ada", at(1)], record.list);
  }
});

test("comments: clearing an assignee survives an unchanged assignee on disk", () => {
  const result = mergedThread({ assignee: "Bo" }, { assignee: "", updatedAt: at(2) }, {});
  assert.equal(result.assignee, "");
});

test("comments: deleting a reply survives an unchanged reply on disk", () => {
  assert.deepEqual(mergedThread({ replies: [reply("r1", at(1))] }, { replies: [] }, {}).replies, []);
});

test("comments: a reply edited on either side survives deletion on the other", () => {
  const original = reply("r1", at(1));
  const edit = { replies: [{ ...original, body: "Reworded" }] };
  const deletion = { replies: [] };
  assert.deepEqual(mergedThread({ replies: [original] }, edit, deletion).replies, edit.replies);
  assert.deepEqual(mergedThread({ replies: [original] }, deletion, edit).replies, edit.replies);
});

test("comments: plain fields merge independently and missing fields compare equal to empty ones", () => {
  const result = mergedThread({ quotedText: "Before", anchorId: "old", assignee: undefined },
    { quotedText: "After", assignee: "Ada", updatedAt: at(2) },
    { anchorId: "moved", rowId: "r2", field: "visualText", assignee: "", updatedAt: at(3) });
  assert.deepEqual([result.quotedText, result.anchorId, result.rowId, result.field, result.assignee, result.updatedAt],
    ["After", "moved", "r2", "visualText", "Ada", at(3)]);
  assert.equal(mergedThread({ assignee: "Ada" }, { assignee: "Bo", updatedAt: at(2) },
    { assignee: "", updatedAt: at(3) }).assignee, "Bo");
});

test("comments: a competing resolution wins over reopening with its own metadata", () => {
  const result = mergedThread({ resolved: true, resolvedBy: "Ada", resolvedAt: at(1) },
    { resolved: false, updatedAt: at(3) }, { resolved: true, resolvedBy: "Bo", resolvedAt: at(2), updatedAt: at(2) });
  assert.deepEqual([result.resolved, result.resolvedBy, result.resolvedAt], [true, "Bo", at(2)]);
});

test("comments: competing bodies keep the disk text live and give matching cards the same id", () => {
  const before = { replies: [reply("r1", at(1))] };
  const mine = {
    body: "<b>Local note</b>", author: "Ada", updatedAt: at(2),
    replies: [{ ...reply("r1", at(1)), body: "<i>Local reply</i>", author: "Cy", extra: "mine" }]
  };
  const theirs = {
    body: "Disk note", author: "Bo", updatedAt: at(3),
    replies: [{ ...reply("r1", at(1)), body: "Disk reply", author: "Dee" }]
  };
  const side = (fields: Partial<MergeComment>) => ({ rows: [], comments: [cm("c1", fields)] });
  for (const base of [side(before), null, { rows: [], comments: [] }]) {
    const conflicts: MergeConflict[] = [];
    const merged = mergeComments(base, side(mine), side(theirs), undefined, conflicts);
    assert.equal(merged[0]?.body, "Disk note");
    assert.deepEqual(merged[0]?.replies?.map(reply => reply.body), ["Disk reply"]);
    const ports = { ids: countingIds(), clock: fixedClock, editor: () => EDITOR };
    const cards = jsonCopy(conflicts.map(conflict => conflictComment(conflict, ports)));
    assert.deepEqual(cards.map(c => [c.rowId, c.conflictField, c.author, c.body]), [
      [null, "Comment by Ada", "Ada", "<b>Local note</b>"], [null, "Reply by Cy", "Cy", "<i>Local reply</i>"]
    ]);
    assert.deepEqual(cards.map(c => c.conflictRecord), [
      { list: "comments", id: "c1", field: "body", beatId: "r1" }, { list: "comments", id: "c1", field: "body", replyId: "r1", beatId: "r1" }
    ]);
    assert.equal(new Set(cards.map(c => c.id)).size, 2);
    const otherPorts = { ...ports, ids: { ...ports.ids, id: () => "different-id" } };
    assert.deepEqual(conflicts.map(c => conflictComment(c, otherPorts).id), cards.map(c => c.id));
  }
});

test("comments: a one-sided restore wins even with the restored words on the other side's cards", () => {
  const side = (note: string, text: string) => ({ rows: [], comments: [cm("c1", { body: note, replies: [{ ...reply("r1", at(1)), body: text }] })] });
  const original = side("Original note", "Original reply"), mine = side("My note", "My reply"), disk = side("Disk note", "Disk reply");
  const conflicts: MergeConflict[] = [];
  const thread = mergeComments(original, mine, disk, undefined, conflicts);
  const ports = { ids: countingIds(), clock: fixedClock, editor: () => EDITOR };
  const before = { rows: [], comments: [...thread, ...conflicts.map(conflict => conflictComment(conflict, ports))] };
  for (const [m, t] of [[before, mine], [mine, before]] as const) {
    conflicts.length = 0;
    const restored = mergeComments(before, m, t, undefined, conflicts);
    assert.deepEqual(conflicts, []);
    assert.deepEqual(restored, mine.comments);
  }
});

test("comments: a thread missing from the base uses the same rules as a merge without a base", () => {
  const mine = { rows: [], comments: [cm("c1", { body: "Mine", assignee: "Ada", updatedAt: at(1) })] };
  const theirs = { rows: [], comments: [cm("c1", { body: "Theirs", assignee: "", updatedAt: at(2) })] };
  const expected = [cm("c1", { body: "Theirs", assignee: "Ada", updatedAt: at(2) })];
  assert.deepEqual(mergeComments(null, mine, theirs), expected);
  assert.deepEqual(mergeComments({ rows: [], comments: [cm("different")] }, mine, theirs), expected);
});

test("comments: the newer copy wins, resolution and assignee are kept, replies are joined in time order", () => {
  const base = { rows: [], comments: [cm("c1"), cm("c2"), cm("c3")] };
  const mine = { rows: [], comments: [
    cm("c1", { resolved: true, resolvedBy: "Sam", resolvedAt: at(5), assignee: "Ada", updatedAt: at(5), replies: [reply("rpM", at(3))] }),
    cm("c3"), cm("cM", { createdAt: at(5), updatedAt: at(5) })
  ] };
  const theirs = { rows: [], comments: [
    cm("c1", { body: "Edited", updatedAt: at(6), replies: [reply("rpT", at(2))] }), cm("c2", { body: "Theirs" })
  ] };
  const before = JSON.stringify([base, mine, theirs]);
  const out = mergeComments(base, mine, theirs);
  assert.equal(JSON.stringify([base, mine, theirs]), before);
  assert.deepEqual(out.map((c) => c.id), ["c1", "c2", "cM"]);
  assert.deepEqual(out[0], cm("c1", {
    body: "Edited", updatedAt: at(6), resolved: true, resolvedBy: "Sam", resolvedAt: at(5), assignee: "Ada",
    replies: [reply("rpT", at(2)), reply("rpM", at(3))]
  }));
  assert.deepEqual(mergeComments(null, { rows: [], comments: [cm("c1")] }, { rows: [], comments: [cm("c1", { resolved: true, resolvedBy: "Bo", resolvedAt: at(7) })] })[0],
    cm("c1", { resolved: true, resolvedBy: "Bo", resolvedAt: at(7) }));
});

test("comments: disk words win a body conflict regardless of timestamps, while on a resolvedAt tie theirs names the resolver", () => {
  const side = (body: string, by: string, extra?: Partial<MergeComment>) => ({ rows: [], comments: [
    cm("c1", Object.assign({ body: body, updatedAt: at(5), resolved: true, resolvedBy: by, resolvedAt: at(5) }, extra || {}))
  ] });
  const out = mergeComments(null, side("Mine", "Sam"), side("Theirs", "Bo"))[0] as MergeComment;
  assert.deepEqual([out.body, out.resolvedBy], ["Theirs", "Bo"]);
  const created = mergeComments(null, side("Mine", "Sam", { updatedAt: null }), side("Theirs", "Bo", { updatedAt: null }))[0] as MergeComment;
  assert.equal(created.body, "Theirs");
});

test("comments: the replies of a comment both sides hold are copies, not the input objects (#303)", () => {
  const mineShared = reply("rp1", at(2)), mineOwn = reply("rpM", at(3));
  const theirsShared = Object.assign(reply("rp1", at(2)), { body: "Theirs" }), theirsOwn = reply("rpT", at(4));
  const onlyMine = reply("rpX", at(5));
  const mine = { rows: [], comments: [cm("c1", { replies: [mineShared, mineOwn] }), cm("c2", { replies: [onlyMine] })] };
  const theirs = { rows: [], comments: [cm("c1", { replies: [theirsShared, theirsOwn] })] };
  const out = mergeComments(null, mine, theirs);
  const both = (out[0] as MergeComment).replies || [];
  assert.deepEqual(both, [theirsShared, mineOwn, theirsOwn], "theirs replaces a reply id both hold");
  [mineShared, mineOwn, theirsShared, theirsOwn].forEach(function (r) {
    assert.equal(both.includes(r), false, "no merged reply is an input's own object");
  });
  const one = (out[1] as MergeComment).replies || [];
  assert.notEqual(one[0], onlyMine, "a comment only one side holds is copied whole");
  assert.deepEqual(one[0], onlyMine);
});

test("comments and replies with Object.prototype ids merge like any other (#278)", () => {
  const base = { rows: [], comments: [cm("constructor"), cm("toString"), cm("c1", { replies: [reply("constructor", at(3)), reply("__proto__", at(3))] })] };
  const mine = jsonCopy(base);
  (mine.comments[0] as MergeComment).body = "Ctor, mine";
  mine.comments.push(cm("__proto__"));
  ((mine.comments[2] as MergeComment).replies as unknown[]).push(reply("hasOwnProperty", at(5)));
  const theirs = jsonCopy(base);
  (theirs.comments[1] as MergeComment).resolved = true;
  theirs.comments.push(cm("hasOwnProperty"));
  ((theirs.comments[2] as MergeComment).replies as unknown[]).push(reply("toString", at(6)));
  const out = mergeComments(base, mine, theirs);
  assert.deepEqual(out.map((c) => c.id), ["constructor", "toString", "c1", "hasOwnProperty", "__proto__"]);
  assert.deepEqual(out[0], cm("constructor", { body: "Ctor, mine" }));
  assert.deepEqual(out[1], cm("toString", { resolved: true }));
  assert.deepEqual((out[2] as MergeComment).replies?.map((x) => x.id), ["constructor", "__proto__", "hasOwnProperty", "toString"]);
  assert.deepEqual(out[3], cm("hasOwnProperty"));
  assert.deepEqual(out[4], cm("__proto__"));
  const deleted = jsonCopy(base);
  deleted.comments = deleted.comments.filter((c) => c.id === "c1");
  assert.deepEqual(mergeComments(base, deleted, jsonCopy(base)).map((c) => c.id), ["c1"]);
  assert.deepEqual(mergeComments(base, jsonCopy(base), deleted).map((c) => c.id), ["c1"]);
});

test("a conflict card takes its id, time and author from the ports, in today's key order", () => {
  const ids = countingIds();
  const ports = { ids: ids, clock: fixedClock, editor: function () { return EDITOR; } };
  const image = conflictComment({ rowId: "r2", field: "imageRef", mine: pic("1"), theirs: pic("2") }, ports);
  assert.equal(JSON.stringify(image), JSON.stringify({
    id: "c-fake-1", rowId: "r2", field: "visualImage", imageValue: pic("1"), anchorId: null, quotedText: "", author: EDITOR,
    body: '<img class="comment-img" data-blob="' + "1".repeat(64) + '" data-w="640" data-h="360" data-mime="image/png">',
    resolved: false, createdAt: FIXED_ISO, updatedAt: FIXED_ISO, kind: "conflict", conflictField: "Visual image", emptyValue: false,
    replies: []
  }));
  assert.equal("titleValue" in image && image.titleValue === undefined, true);
  const title = conflictComment({ rowId: null, field: "title", mine: "Fish & Chips <3", theirs: "Theirs" }, ports);
  assert.equal(title.id, "c-fake-2");
  assert.equal(title.body, "Fish &amp; Chips &lt;3");
  assert.equal(title.conflictField, "Title");
  assert.equal(title.titleValue, "Fish & Chips <3");
  assert.equal(title.imageValue, undefined);
  const audio = conflictComment({ rowId: "r1", field: "audioText", mine: null, theirs: "<b>x</b>" }, ports);
  assert.deepEqual([audio.body, audio.conflictField, audio.emptyValue, audio.field], ["", "Audio", true, "audioText"]);
  const visual = conflictComment({ rowId: "r1", field: "visualText", mine: "<em>v</em>", theirs: "" }, ports);
  assert.deepEqual([visual.body, visual.conflictField, visual.emptyValue], ["<em>v</em>", "Visual", false]);
  assert.deepEqual(ids.minted, ["c-fake-1", "c-fake-2", "c-fake-3", "c-fake-4"]);
  const name = conflictComment({ rowId: "r2", field: "imageRef", mine: pic("1"), theirs: pic("1"), name: "Wide" }, ports);
  assert.deepEqual([name.field, name.imageValue, name.conflictField, name.titleValue], ["visualImage", pic("1"), "Picture name “Wide”", "Wide"]);
});

test("rows: with no base, a set length comes from the side that has one, and theirs wins when both do", () => {
  const length = (mine: number | undefined, theirs: number | undefined) => runRows([ONE], null,
    { rows: [row("r1", ONE, mine === undefined ? {} : { lengthSeconds: mine })] },
    { rows: [row("r1", ONE, theirs === undefined ? {} : { lengthSeconds: theirs })] }).rows[0]?.lengthSeconds;
  assert.equal(length(20, undefined), 20);
  assert.equal(length(undefined, 15), 15);
  assert.equal(length(20, 15), 15);
  assert.equal(length(undefined, undefined), undefined);
});

test("rows: with no base, a row both sides hold counts as theirs unless it is empty", () => {
  const stats = (extra: Partial<MergeRow>) => runRows([ONE], null,
    { rows: [row("r1", extra.audioText ? ONE : "", extra)] }, { rows: [row("r1", extra.audioText ? ONE : "", extra)] }).stats;
  assert.deepEqual(stats({}), { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 });
  assert.deepEqual(stats({ audioText: toHtml(ONE) }), { rowsFromThem: 1, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 });
});

test("rows: a picture only they changed is counted as theirs, and one only I changed drops their drawing", () => {
  const ann = { imageRef: pic("a"), marks: [{ kind: "pen" }] };
  const base = { rows: [row("r1", "", { imageRef: pic("a") }), row("r2", "", { imageRef: pic("a"), imageAnnotation: ann })] };
  const mine = { rows: [row("r1", "", { imageRef: pic("a") }), row("r2", "", { imageRef: pic("e") })] };
  const theirs = { rows: [row("r1", "", { imageRef: pic("b") }), row("r2", "", { imageRef: pic("a"), imageAnnotation: ann })] };
  const r = runRows([], base, mine, theirs);
  assert.deepEqual(r.rows[0], theirs.rows[0]);
  assert.equal("imageAnnotation" in (r.rows[1] as MergeRow), false);
  assert.deepEqual(r.stats, { rowsFromThem: 1, rowsFromMe: 1, rowsAddedByMe: 0, rowsAddedByThem: 0 });
});
