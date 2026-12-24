import { test } from "node:test";
import assert from "node:assert/strict";
import { newBrollShot } from "../../../src/core/document/broll.ts";
import { mergeComments } from "../../../src/core/merge/rows.ts";
import type { MergeComment } from "../../../src/core/merge/rows.ts";
import { mergeStates } from "../../../src/core/merge-states.ts";
import type { MergeDoc } from "../../../src/core/merge/states.ts";
import { fakeMigration, migratedThenSet } from "../migrate-ports.ts";
import { EDITOR, FIXED_ISO, fakeDecoder } from "./fakes.ts";

const PIC = { sha256: "a".repeat(64), width: 1280, height: 720, mime: "image/png" };

type Value = string | boolean;
interface FieldCase { readonly name: string; readonly label: string; readonly doc: (value: Value) => Partial<MergeDoc>; readonly read: (merged: MergeDoc) => unknown }

function shotCase(field: string, label: string): FieldCase {
  return {
    name: "shot " + field, label,
    doc: (value) => ({ brollShots: [newBrollShot("b1", { name: "City at night", origin: "list", [field]: value })] }),
    read: (merged) => (merged["brollShots"] as Record<string, unknown>[])[0]?.[field]
  };
}

function thumbCase(field: "name" | "note", label: string): FieldCase {
  return {
    name: "thumbnail " + field, label,
    doc: (value) => ({ packaging: { thumbnails: [{ id: "k1", imageRef: PIC, name: "Hero", note: "", layers: {}, [field]: value }], titles: [], pairs: [] } }),
    read: (merged) => (merged["packaging"] as { thumbnails: Record<string, unknown>[] }).thumbnails[0]?.[field]
  };
}

const TITLE: FieldCase = {
  name: "packaging title", label: "Packaging title",
  doc: (value) => ({ packaging: { thumbnails: [], titles: [{ id: "t1", text: value }], pairs: [] } }),
  read: (merged) => (merged["packaging"] as { titles: { text: string }[] }).titles[0]?.text
};

const TEXT_CASES: readonly FieldCase[] = [
  shotCase("name", "Theirs · Name"), shotCase("desc", "City at night · Description"), shotCase("notes", "City at night · Note"),
  shotCase("audioRef", "City at night · Cuts against"), shotCase("location", "City at night · Location"),
  thumbCase("name", "Theirs · Name"), thumbCase("note", "Hero · Note"), TITLE
];

function merge(base: Partial<MergeDoc> | null, mine: Partial<MergeDoc>, theirs: Partial<MergeDoc>) {
  const doc = (over: Partial<MergeDoc>) => migratedThenSet(Object.assign({ title: "T", rows: [], comments: [], people: [], productionTags: [], brollShots: [] }, over));
  const migration = fakeMigration();
  const r = mergeStates(base && doc(base), doc(mine), doc(theirs), { migrate: migration.ports, ids: migration.ids,
    decode: fakeDecoder([]).decode, clock: { nowIso: () => FIXED_ISO }, editor: () => EDITOR });
  return { merged: r.merged as unknown as MergeDoc, conflicts: r.conflicts };
}

for (const c of TEXT_CASES) {
  test(c.name + ": a side that alone changed it wins, cleared included, and nothing is called unmerged", () => {
    for (const next of c === TITLE || c.name === "shot name" ? ["New"] : ["New", ""]) {
      for (const [mine, theirs] of [[next, "Old"], ["Old", next], [next, next]] as const) {
        const { merged, conflicts } = merge(c.doc("Old"), c.doc(mine), c.doc(theirs));
        assert.equal(c.read(merged), next, JSON.stringify([mine, theirs]));
        assert.deepEqual([conflicts.length, merged.comments?.length], [0, 0], JSON.stringify([mine, theirs]));
      }
    }
  });

  test(c.name + ": when both sides changed it theirs is live and mine is an Unmerged edit", () => {
    for (const base of [c.doc("Old"), null]) {
      const { merged, conflicts } = merge(base, c.doc("Mine <b>"), c.doc("Theirs"));
      assert.equal(c.read(merged), "Theirs");
      assert.equal(conflicts.length, 1);
      const card = merged.comments?.[0] as MergeComment;
      assert.deepEqual([card.kind, card.field, card.rowId, card.anchorId, card["conflictField"], card["titleValue"], card.body, card["emptyValue"]],
        ["conflict", "record", null, null, c.label, "Mine <b>", "Mine &lt;b&gt;", false]);
    }
  });
}

test("a shot note I cleared while they changed it is an Unmerged edit marked as cleared", () => {
  const c = shotCase("notes", "");
  const { merged } = merge(c.doc("Old"), c.doc(""), c.doc("Theirs"));
  assert.equal(c.read(merged), "Theirs");
  assert.deepEqual(merged.comments?.map((card) => card["emptyValue"]), [true]);
});

test("a script shot's own words make no second card, since the beat that holds them makes one", () => {
  const at = (name: string) => ({ brollShots: [newBrollShot("b1", { name, desc: name })] });
  assert.deepEqual(merge(at("Old"), at("Mine"), at("Theirs")).conflicts, []);
});

test("shots that repeat one id make no cards, whatever their notes say (#519)", () => {
  const twins = { brollShots: [newBrollShot("b1", { notes: "One" }), newBrollShot("b1", { notes: "Two" })] };
  assert.deepEqual(merge(twins, twins, twins).conflicts, []);
});

test("a reshoot flag follows the only side that changed it, clearing included, and stays when there is no base", () => {
  const c = shotCase("reshoot", "");
  for (const [base, mine, theirs, want] of [
    [true, false, true, false], [true, true, false, false], [false, true, false, true], [false, false, true, true], [true, false, false, false]
  ] as const) assert.equal(c.read(merge(c.doc(base), c.doc(mine), c.doc(theirs)).merged), want, JSON.stringify([base, mine, theirs]));
  assert.equal(c.read(merge(null, c.doc(true), c.doc(false)).merged), true);
});

test("a comment's assignee follows the only side that changed it, clearing included", () => {
  const at = (day: number) => "2026-02-0" + String(day) + "T09:00:00.000Z";
  const side = (assignee: string, day: number) => ({ rows: [], comments: [{ id: "c1", rowId: "r1", field: "audioText", body: "Look", resolved: false,
    assignee, kind: "anchor", createdAt: at(1), updatedAt: at(day), replies: [] }] });
  for (const [base, mine, theirs, want] of [
    ["Sam", "", "Sam", ""], ["Sam", "Sam", "", ""], ["Sam", "Ada", "Sam", "Ada"], ["Sam", "Sam", "Ada", "Ada"], ["", "Ada", "", "Ada"], ["Sam", "", "", ""]
  ] as const) {
    for (const [mineDay, theirDay] of [[2, 3], [3, 2]] as const) {
      const out = mergeComments(side(base, 1), side(mine, mineDay), side(theirs, theirDay));
      assert.equal(out[0]?.assignee, want, JSON.stringify([base, mine, theirs, mineDay, theirDay]));
    }
  }
  assert.equal(mergeComments(side("Sam", 1), side("", 3), side("Ada", 2))[0]?.assignee, "Ada", "a new person beats a clear");
  assert.equal(mergeComments(null, side("", 3), side("Ada", 2))[0]?.assignee, "Ada", "with no base a set person stays");
});