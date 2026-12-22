import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BROLL_PROPS_MAX } from "../../../src/core/document/broll.ts";
import { tagPlaceName } from "../../../src/core/document/tags.ts";
import { STATE_FIELDS } from "../../../src/core/document/fields.ts";
import {
  LIST_MERGERS, foldKeepsTag, mergeBrollProps, mergeBrollShots, mergePeople, mergeProductionTags, personIdRemap, personSurvives, repointOwners
} from "../../../src/core/merge/lists.ts";
import type { BrollShotEntry, ListMerger, TagInput } from "../../../src/core/merge/lists.ts";
import { jsonCopy } from "./fakes.ts";

type ListCase = { fn: string; case: string; base: unknown; mine: unknown; theirs: unknown; out: unknown };

const GOLDEN = new URL("../../../src/test/fixtures/golden/merge-list-mergers.json", import.meta.url);

const shot = (id: string, extra?: Partial<BrollShotEntry>): BrollShotEntry => Object.assign({
  id: id, name: "Shot " + id, desc: "", status: "unshot", reshoot: false, notes: "", owner: "", audioRef: "", location: "",
  props: [], origin: "script"
}, extra || {});
const tag = (id: string, name: string, extra?: TagInput): TagInput =>
  Object.assign({ id: id, cat: "prop", name: name, owner: "", notes: "", status: "needed" }, extra || {});
const prop = (id: string, name: string) => ({ id: id, name: name });

test("LIST_MERGERS holds a merger for exactly the fields merged as lists", () => {
  assert.ok(Object.isFrozen(LIST_MERGERS));
  assert.deepEqual(Object.keys(LIST_MERGERS),
    STATE_FIELDS.filter((f) => f.merge === "list-union-with-base").map((f) => f.key));
});

test("LIST_MERGERS reproduces every stored list-merger case, key order included, without touching its inputs", () => {
  const cases = JSON.parse(readFileSync(GOLDEN, "utf8")) as ListCase[];
  assert.ok(cases.length > 0);
  for (const c of cases) {
    const args = jsonCopy({ base: c.base, mine: c.mine, theirs: c.theirs });
    const before = JSON.stringify(args);
    const merger = LIST_MERGERS[c.fn];
    assert.ok(merger, c.fn);
    assert.equal(JSON.stringify(merger(args.base, args.mine, args.theirs)), JSON.stringify(c.out), c.fn + ": " + c.case);
    assert.equal(JSON.stringify(args), before, c.fn + ": " + c.case);
  }
});

test("each list merger is the named function", () => {
  const merger = (key: string): ListMerger => LIST_MERGERS[key] as ListMerger;
  const people = [{ id: "p1", name: "Sam" }, { id: "p2", name: "sam" }];
  assert.deepEqual(merger("people")(null, people, []), mergePeople(null, people, []));
  const tags = [tag("t_a", "A"), tag("t_b", "a")];
  assert.deepEqual(merger("productionTags")(null, tags, []), mergeProductionTags(null, tags, []));
  const shots = [shot("b1"), shot("b1", { notes: "again" })];
  assert.deepEqual(merger("brollShots")(null, shots, []), mergeBrollShots(null, shots, []));
});

test("people: theirs first, one entry per id and per name, and a delete one side made the other left alone", () => {
  const base = [{ id: "p1", name: "Sam" }, { id: "p2", name: "Ada" }];
  const mine = [{ id: "p1", name: "Sam" }, { id: "p3", name: "bo" }];
  const theirs = [{ id: "p1", name: "Sam" }, { id: "p2", name: "Ada" }, { id: "p4", name: "Bo " }];
  assert.deepEqual(mergePeople(base, mine, theirs), [{ id: "p1", name: "Sam" }, { id: "p4", name: "Bo " }]);
  assert.deepEqual(mergePeople(null, mine, theirs),
    [{ id: "p1", name: "Sam" }, { id: "p2", name: "Ada" }, { id: "p4", name: "Bo " }]);
});

test("personIdRemap maps each id that did not survive to the survivor with its name, and nothing else (#283)", () => {
  const theirs = [{ id: "p1", name: "Sam" }, { id: "p4", name: "Bo " }];
  const mine = [{ id: "p1", name: "Sam" }, { id: "p3", name: "bo" }, { id: "p5", name: "Gone" }];
  const merged = mergePeople(null, mine, theirs);
  assert.deepEqual({ ...personIdRemap(theirs.concat(mine), merged) }, { p3: "p4" });
  const remap = personIdRemap([{ id: "constructor", name: "Ada" }, { id: "p9", name: "toString" }],
    [{ id: "pA", name: "ada" }]);
  assert.deepEqual(Object.keys(remap), ["constructor"]);
  assert.equal(remap.toString, undefined, "a map with no prototype");
  assert.deepEqual({ ...personIdRemap(undefined, undefined) }, {});
  assert.deepEqual({ ...personIdRemap([null, { id: "x", name: "" }], [null, { id: "p1", name: "Sam" }]) }, {});
});

test("repointOwners rewrites only owners the map names, in place, and skips what is not an item (#283)", () => {
  const tags = [tag("t_a", "A", { owner: "p3" }), tag("t_b", "B", { owner: "p1" }), tag("t_c", "C")];
  const shots: unknown[] = [shot("b1", { owner: "p3" }), null, "x", { owner: 7 }];
  repointOwners([tags, shots, undefined, "not a list"], personIdRemap([{ id: "p3", name: "Bo" }], [{ id: "p4", name: "bo" }]));
  assert.deepEqual(tags.map((t) => t.owner), ["p4", "p1", ""]);
  assert.deepEqual(shots.map((s) => s && typeof s === "object" ? (s as BrollShotEntry).owner : s), ["p4", null, "x", 7]);
});

test("personSurvives holds for a merged person's id and for an id that moves to one, and nothing else (#353)", () => {
  const theirs = [{ id: "p1", name: "Sam" }, { id: "p4", name: "Bo " }];
  const mine = [{ id: "p3", name: "bo" }, { id: "constructor", name: "Gone" }];
  const survives = personSurvives(theirs.concat(mine), mergePeople([{ id: "p1", name: "Sam" }], mine, theirs));
  assert.deepEqual(["p1", "p3", "p4", "constructor", "toString", "__proto__", ""].map(survives), [false, true, true, true, false, false, false]);
  assert.equal(personSurvives(undefined, undefined)("p1"), false);
  assert.equal(personSurvives([null], [null, { id: "p1", name: "" }])("p1"), false);
});

test("an owner who did not survive gives way to the other side's live owner, in tags and shots (#353)", () => {
  const survives = (id: string) => id === "pAda" || id === "pBo";
  const tagsOf = (owner: string) => [tag("t_k", "Kettle", { owner: owner })];
  const shotsOf = (owner: unknown) => [shot("b1", { owner: owner })];
  const tagOwner = (mine: string, theirs: string, check?: (id: string) => boolean) =>
    mergeProductionTags(tagsOf("pSam"), tagsOf(mine), tagsOf(theirs), check)[0]?.owner;
  const shotOwner = (mine: unknown, theirs: unknown, check?: (id: string) => boolean) =>
    mergeBrollShots(shotsOf("pSam"), shotsOf(mine), shotsOf(theirs), check)[0]?.owner;
  for (const owner of [tagOwner, shotOwner]) {
    assert.equal(owner("pAda", "pSam", survives), "pAda", owner.name + ": my live owner replaces their deleted one");
    assert.equal(owner("pSam", "pAda", survives), "pAda", owner.name + ": their live owner stays");
    assert.equal(owner("pAda", "pBo", survives), "pBo", owner.name + ": a live owner on their side is never replaced");
    assert.equal(owner("pCy", "pSam", survives), "pSam", owner.name + ": a deleted owner gives way only to a live one");
    assert.equal(owner("", "pSam", survives), "", owner.name + ": my unassignment wins over the owner they left alone");
    assert.equal(owner("", "pBo", survives), "pBo", owner.name + ": but not over an owner they changed");
    assert.equal(owner("pCy", "pSam"), "pCy", owner.name + ": with no check every owner counts as live");
  }
  assert.equal(shotOwner("pAda", 7, survives), 7, "an owner that is not an id is left as it was");
  assert.equal(shotOwner(7, "pSam", survives), "pSam");
  const tags = [tag("t_k", "Kettle", { owner: "pSam" })];
  const before = JSON.stringify(tags);
  mergeProductionTags(tags, [tag("t_k", "Kettle", { owner: "pAda" })], tags, survives);
  assert.equal(JSON.stringify(tags), before);
});

test("a one-sided reassignment or unassignment wins over an owner the other side left as it was in the base, in tags and shots (#353)", () => {
  const survives = (id: string) => id !== "pGone";
  const tagOwner = (base: string | null, mine: string, theirs: string) =>
    mergeProductionTags(base === null ? [] : [tag("t_k", "Kettle", { owner: base })], [tag("t_k", "Kettle", { owner: mine })],
      [tag("t_k", "Kettle", { owner: theirs })], survives)[0]?.owner;
  const shotOwner = (base: string | null, mine: unknown, theirs: string) =>
    mergeBrollShots(base === null ? [] : [shot("b1", { owner: base })], [shot("b1", { owner: mine })],
      [shot("b1", { owner: theirs })], survives)[0]?.owner;
  for (const owner of [tagOwner, shotOwner]) {
    assert.equal(owner("pSam", "pAda", "pSam"), "pAda", owner.name + ": their side kept the base owner");
    assert.equal(owner("", "pAda", ""), "pAda", owner.name + ": no owner in the base or theirs");
    assert.equal(owner("pSam", "pAda", "pBo"), "pBo", owner.name + ": both sides reassigned: theirs stays");
    assert.equal(owner("pSam", "pSam", "pBo"), "pBo", owner.name + ": only their side reassigned");
    assert.equal(owner("pSam", "", "pSam"), "", owner.name + ": my one-sided unassignment wins");
    assert.equal(owner("pSam", "pSam", ""), "", owner.name + ": their one-sided unassignment wins");
    assert.equal(owner("pSam", "", "pBo"), "pBo", owner.name + ": both changed, theirs reassigned: their owner stays");
    assert.equal(owner("pSam", "pBo", ""), "pBo", owner.name + ": both changed, theirs unassigned: my owner stays");
    assert.equal(owner("", "", ""), "", owner.name + ": no owner anywhere");
    assert.equal(owner("pSam", "pSam", "pGone"), "pSam", owner.name + ": their change to a person who is gone gives way to my live owner");
    assert.equal(owner("pSam", undefined as unknown as string, "pSam"), "", owner.name + ": a missing owner on my side is an unassignment, stored as empty");
    assert.equal(owner("pSam", "pGone", "pSam"), "pSam", owner.name + ": a reassignment to a person who is gone loses");
    assert.equal(owner(null, "pAda", "pSam"), "pSam", owner.name + ": with no base entry theirs stays");
  }
  assert.equal(shotOwner("pSam", 7, "pSam"), "pSam", "an owner that is not an id never wins");
  const base = [shot("b1", { owner: "pSam" })];
  const mine = [shot("b1", { owner: "pSam", notes: "kept" }), shot("b1", { owner: "pBo" })];
  assert.equal(mergeBrollShots(base, mine, [shot("b2")], survives).find((b) => b.id === "b1")?.owner, "pSam",
    "my own duplicate is not their side");
  assert.equal(mergeProductionTags([tag("t_k", "Kettle", { owner: "pSam" })],
    [tag("t_k", "Kettle", { owner: "pSam", notes: "kept" }), tag("t_k", "Kettle", { owner: "pBo" })], [tag("t_l", "Lamp")], survives)
    .find((t) => t.name === "Kettle")?.owner, "pSam");
});

test("two or more entries for one tag name: a deleted owner gives way to the next live one, in list order (#353)", () => {
  const survives = (id: string) => id === "pAda" || id === "pBo";
  const names = ["Ladder", "ladder", "LADDER ", " Ladder"];
  const theirOwner = (owners: string[], check?: (id: string) => boolean) =>
    mergeProductionTags([], [], owners.map((o, i) => tag("t" + i, names[i] as string, { owner: o })), check)[0]?.owner;
  assert.equal(theirOwner(["pSam", "pCy"], survives), "pSam", "both deleted: the first stays, and migrateRows clears it");
  assert.equal(theirOwner(["pAda", "pBo"], survives), "pAda", "both alive: the first keeps its owner");
  assert.equal(theirOwner(["pSam", "pCy", "pBo"], survives), "pBo");
  assert.equal(theirOwner(["pSam", "pAda", "pBo"], survives), "pAda");
  assert.equal(theirOwner(["", "pSam", "pBo"], survives), "pBo");
  assert.equal(theirOwner(["pSam", "pBo"]), "pSam", "with no check, the first owner stays");
  assert.equal(theirOwner(["", "pSam", "pBo"]), "pSam");
  const mineOwner = (mine: string[], theirs: string[], check?: (id: string) => boolean) =>
    mergeProductionTags([], mine.map((o, i) => tag("tm" + i, "ladder", { owner: o })),
      theirs.map((o, i) => tag("tt" + i, "Ladder", { owner: o })), check)[0];
  assert.deepEqual(mineOwner(["pAda"], ["pSam"], survives), { cat: "prop", name: "Ladder", owner: "pAda", notes: "", status: "needed", id: "tt0" });
  assert.equal(mineOwner(["pAda", "pBo"], ["pSam"], survives)?.owner, "pAda");
  assert.equal(mineOwner(["pSam", "pBo"], [], survives)?.owner, "pBo", "duplicates on my side alone");
  assert.equal(mineOwner(["pAda"], ["pSam"])?.owner, "pSam");
  const theirs = [{ id: "pT", name: "ada" }], mine = [{ id: "pM", name: "Ada" }];
  const known = personSurvives(theirs.concat(mine), mergePeople([], mine, theirs));
  assert.equal(mineOwner(["pM"], ["pSam"], known)?.owner, "pM", "a live owner known under another id (#283)");
});

test("production tags: a status only ever rises, and two entries for one name become the first", () => {
  const out = mergeProductionTags([], [tag("t_a", "Ladder", { status: "have", owner: "p1" })],
    [tag("t_b", "ladder", { notes: "6 ft" }), tag("t_a", "Ladder", { status: "sourcing" })]);
  assert.deepEqual(out, [{ cat: "prop", name: "ladder", owner: "p1", notes: "6 ft", status: "have", id: "t_b",
    unmergedEdits: [{ field: "status", value: "sourcing" }] }]);
  assert.deepEqual(mergeProductionTags(null, [tag("t_a", "A", { status: "bogus" })], [])[0]?.status, "needed");
});

test("production tags: of two entries for one name, the first keeps its own owner, notes and status", () => {
  const out = mergeProductionTags([], [], [
    tag("t_a", "Ladder", { owner: "p1", notes: "first", status: "have" }),
    tag("t_b", "ladder", { owner: "p2", notes: "second", status: "sourcing" })
  ]);
  assert.deepEqual(out, [{ cat: "prop", name: "Ladder", owner: "p1", notes: "first", status: "have", id: "t_a" }]);
});

test("production tags: merging saved copies preserves alternate values from sharing", () => {
  const note = { field: "notes", value: "Bring the spare" } as const;
  const other = { field: "notes", value: "Check the case" } as const;
  const status = { field: "status", value: "have" } as const;
  const mine = [tag("t_lens", "Lens", { unmergedEdits: [note, other] }), tag("t_other", "lens", { unmergedEdits: [status] })];
  const theirs = [tag("t_lens", "Lens", { unmergedEdits: [note] })];
  assert.deepEqual(mergeProductionTags([], mine, theirs), [{
    id: "t_lens", cat: "prop", name: "Lens", owner: "", notes: "", status: "needed", unmergedEdits: [note, other, status]
  }]);
});

test("production tags: concurrent notes on the same saved fold retain the displaced note", () => {
  const version = (notes: string) => [tag("t_kettle", "Kettle", { notes, sharedFold: true })];
  const merged = mergeProductionTags(version("Base"), version("Mine"), version("Theirs"));
  assert.deepEqual(merged, [{ id: "t_kettle", cat: "prop", name: "Kettle", owner: "", notes: "Theirs", status: "needed",
    sharedFold: true, unmergedEdits: [{ field: "notes", value: "Mine" }] }]);
  assert.equal(mergeProductionTags(version("Base"), version("Base"), version("Theirs"))[0]?.unmergedEdits, undefined);
});

test("production tags: saved folds with different IDs retain both primary notes and both alternatives", () => {
  const saved = (id: string, notes: string, value: string) => tag(id, "Lens", { notes, unmergedEdits: [{ field: "notes", value }] });
  const merged = mergeProductionTags([], [saved("t_first", "A", "B")], [saved("t_second", "C", "D")]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.notes, "C");
  assert.deepEqual(merged[0]?.unmergedEdits?.map(edit => edit.value).sort(), ["A", "B", "D"]);
  const resolved = (id: string, notes: string) => tag(id, "Lens", { notes, sharedFold: true });
  const result = mergeProductionTags([], [resolved("t_first", "A")], [resolved("t_second", "C")]);
  assert.deepEqual(result[0]?.unmergedEdits, [{ field: "notes", value: "A" }]);
  assert.equal(result[0]?.sharedFold, true);
});

const tagNotes = (base: string | null, mine: string, theirs: string) => {
  const out = mergeProductionTags(base === null ? [] : [tag("t_mug", "Mug", { notes: base })], [tag("t_mug", "Mug", { notes: mine })],
    [tag("t_mug", "Mug", { notes: theirs })]);
  assert.equal(out.length, 1);
  return { notes: out[0]?.notes, unmerged: out[0]?.unmergedEdits };
};
const SHOT_TEXT_KEYS = ["notes", "audioRef", "location"];
const shotText = (key: string, base: string | null, mine: string, theirs: string) =>
  mergeBrollShots(base === null ? [] : [shot("b1", { [key]: base })], [shot("b1", { [key]: mine })], [shot("b1", { [key]: theirs })])[0]?.[key];

test("production tags: my notes edit is kept when their copy left the notes as in the base (#1899)", () => {
  assert.deepEqual(tagNotes("Two rolls", "Two rolls\nZippo", "Two rolls"), { notes: "Two rolls\nZippo", unmerged: undefined });
  assert.deepEqual(tagNotes("Two rolls", "", "Two rolls"), { notes: "", unmerged: undefined }, "clearing is an edit");
  const base = [tag("t_mug", "Mug", { notes: "Two rolls" })], mine = [tag("t_mug", "Mug", { notes: "Two rolls\nZippo" })];
  const before = JSON.stringify([base, mine]);
  mergeProductionTags(base, mine, base);
  assert.equal(JSON.stringify([base, mine]), before);
});

test("production tags: their notes edit is kept when my copy left the notes as in the base (#1899)", () => {
  assert.deepEqual(tagNotes("Two rolls", "Two rolls", "Two rolls\nZippo"), { notes: "Two rolls\nZippo", unmerged: undefined });
  assert.deepEqual(tagNotes("Two rolls", "Two rolls", ""), { notes: "", unmerged: undefined }, "clearing is an edit");
});

test("production tags: notes both sides edited keep theirs and carry mine as an unmerged edit, as a shared fold does (#1899)", () => {
  assert.deepEqual(tagNotes("Two rolls", "Mine", "Theirs"), { notes: "Theirs", unmerged: [{ field: "notes", value: "Mine" }] });
  assert.deepEqual(tagNotes("Two rolls", "Zippo", "Zippo"), { notes: "Zippo", unmerged: undefined }, "the same edit on both sides");
  assert.deepEqual(tagNotes("Two rolls", "", "Theirs"), { notes: "Theirs", unmerged: undefined }, "an empty note is not kept aside");
  assert.deepEqual(tagNotes("Two rolls", "Mine", ""), { notes: "", unmerged: [{ field: "notes", value: "Mine" }] });
});

test("production tags: notes neither side edited, or with no base entry, keep the same live value as before (#1899, #2329)", () => {
  assert.deepEqual(tagNotes("Two rolls", "Two rolls", "Two rolls"), { notes: "Two rolls", unmerged: undefined });
  assert.deepEqual(tagNotes("", "", ""), { notes: "", unmerged: undefined });
  assert.deepEqual(tagNotes(null, "Mine", ""), { notes: "Mine", unmerged: undefined }, "with no base entry, filled beats empty");
  assert.deepEqual(tagNotes(null, "", "Theirs"), { notes: "Theirs", unmerged: undefined });
  assert.deepEqual(tagNotes(null, "Mine", "Theirs"), { notes: "Theirs", unmerged: [{ field: "notes", value: "Mine" }] },
    "with no base entry theirs stays, and mine is kept aside");
});

test("production tags: a notes conflict keeps both edits without creating owner or status alternatives on a same-name fold (#1899)", () => {
  const mug = tag("t_mug", "Mug", { notes: "Base", owner: "p1", status: "have" });
  const cup = tag("t_cup", "Cup", { owner: "p2", status: "sourcing" });
  const mine = [{ ...mug, name: "Goblet", notes: "Mine" }, cup];
  const theirMug = { ...mug, notes: "Theirs" };
  const theirCup = { ...cup, name: "Goblet" };
  const merged = mergeProductionTags([mug, cup], mine, [theirMug, theirCup]);
  assert.deepEqual(merged, [tag("t_mug", "Goblet", {
    notes: "Theirs", owner: "p1", status: "have", unmergedEdits: [{ field: "notes", value: "Mine" }]
  })]);
  const folded = mergeProductionTags([mug, cup], mine, [{ ...theirCup, notes: "Cup note" }, theirMug]);
  assert.deepEqual(folded, [tag("t_cup", "Goblet", {
    notes: "Cup note", owner: "p2", status: "have", unmergedEdits: [
      { field: "notes", value: "Mine" }, { field: "notes", value: "Theirs" }
    ]
  })]);
});

const cupOf = (id: string, extra?: TagInput) => tag(id, "Cup", extra);
const folded = (mine: TagInput, theirs: TagInput, survives?: (id: string) => boolean, base: TagInput[] = []) => {
  const out = mergeProductionTags(base, [mine], [theirs], survives);
  assert.equal(out.length, 1);
  const { id, notes, owner, status, path, unmergedEdits } = out[0] ?? {};
  return { live: [id, notes, owner, status, path], kept: (unmergedEdits ?? []).map((edit) => edit.field + "=" + edit.value) };
};

// why: a new tag's id is a hash of its category and name, so two copies that add one name normally share the id
const MINE_IDS = ["t_t", "t_m"];

test("production tags: one name added on both sides keeps every differing value it displaces as an unmerged edit (#2329)", () => {
  for (const id of MINE_IDS) {
    assert.deepEqual(folded(cupOf(id, { notes: "Mine", owner: "p1", status: "sourcing", path: "m.pdf" }),
      cupOf("t_t", { notes: "Theirs", owner: "p2", status: "have", path: "t.pdf" })),
    { live: ["t_t", "Theirs", "p2", "have", "t.pdf"], kept: ["notes=Mine", "owner=p1", "status=sourcing", "path=m.pdf"] }, id);
    assert.deepEqual(folded(cupOf(id, { status: "have" }), cupOf("t_t", { status: "sourcing" })),
      { live: ["t_t", "", "", "have", undefined], kept: ["status=sourcing"] }, id + ": the status that got less far is kept whichever side it came from");
    assert.deepEqual(folded(cupOf(id, { notes: "Mine", owner: "p1" }), cupOf("t_t", { status: "have" })),
      { live: ["t_t", "Mine", "p1", "have", undefined], kept: [] }, id + ": a value that fills an empty field is not displaced");
  }
});

test("production tags: two new entries of one name keep no empty, default, equal or deleted value aside (#2329)", () => {
  const survives = (id: string) => id !== "pGone";
  for (const id of MINE_IDS) {
    assert.deepEqual(folded(cupOf(id), cupOf("t_t", { notes: "Theirs", owner: "p2", status: "have" })).kept, [], id);
    assert.deepEqual(folded(cupOf(id, { status: "have" }), cupOf("t_t")).kept, [], id + ": their needed status is a default");
    const same = { notes: "Same", owner: "p1", status: "have" };
    assert.deepEqual(folded(cupOf(id, same), cupOf("t_t", same)).kept, [], id);
    assert.deepEqual(folded(cupOf(id, { owner: "pGone" }), cupOf("t_t", { owner: "p2" }), survives),
      { live: ["t_t", "", "p2", "needed", undefined], kept: [] }, id);
    assert.deepEqual(folded(cupOf(id, { owner: "p1" }), cupOf("t_t", { owner: "pGone" }), survives),
      { live: ["t_t", "", "p1", "needed", undefined], kept: [] }, id);
  }
});

test("production tags: one side's own duplicate of a new entry is not kept aside (#2329)", () => {
  const out = mergeProductionTags([], [cupOf("t_m", { notes: "First", owner: "p1" }), cupOf("t_m", { notes: "Second", owner: "p2" })], []);
  assert.deepEqual(out, [cupOf("t_m", { notes: "First", owner: "p1" })]);
});

test("production tags: a new entry that folds with one the base or both sides held is not kept aside (#2329)", () => {
  const mug = tag("t_mug", "Mug", { notes: "Base", owner: "p1", status: "have" });
  const cup = cupOf("t_cup", { notes: "New", owner: "p2", status: "sourcing" }), renamed = { ...mug, name: "Cup" };
  for (const [base, mine, theirs] of [[[mug], [mug, cup], [renamed]], [[mug], [renamed], [mug, cup]], [[mug], [cup], [renamed]],
    [[mug], [renamed], [cup]], [[], [renamed, cup], [renamed]]] as TagInput[][][]) {
    const out = mergeProductionTags(base, mine, theirs);
    assert.equal(out.length, 1);
    assert.equal(out[0]?.unmergedEdits, undefined, JSON.stringify([base, mine, theirs]));
  }
});

test("production tags: merging two new entries of one name again adds nothing and loses nothing (#2329)", () => {
  const values = (tags: ReturnType<typeof mergeProductionTags>) => {
    assert.equal(tags.length, 1);
    const live = tags[0];
    return [live?.notes, live?.owner, live?.status, ...(live?.unmergedEdits ?? []).map((edit) => edit.value)].sort();
  };
  for (const mine of MINE_IDS.flatMap((id) => [cupOf(id, { notes: "Mine", owner: "p1", status: "sourcing" }), cupOf(id, { notes: "Mine", owner: "p1" })])) {
    const theirs = cupOf("t_t", { notes: "Theirs", owner: "p2", status: "have" });
    const once = mergeProductionTags([], [mine], [theirs]), expected = values(once);
    assert.deepEqual(expected, ["Mine", "Theirs", "have", "p1", "p2", ...(mine.status === "sourcing" ? ["sourcing"] : [])].sort());
    assert.deepEqual(mergeProductionTags([], [mine], [theirs]), once);
    assert.deepEqual(mergeProductionTags(once, once, once), once);
    for (const base of [[], [theirs], [mine]]) {
      assert.deepEqual(mergeProductionTags(base, once, once), once);
      for (const side of [mine, theirs]) {
        // why: against a base with this id, a side that holds the other value has edited it on purpose
        if (mine.id === theirs.id && base[0] && base[0] !== side) continue;
        const label = JSON.stringify([base.map((entry) => entry.id), side.id]);
        assert.deepEqual(values(mergeProductionTags(base, once, [side])), expected, label);
        assert.deepEqual(values(mergeProductionTags(base, [side], once)), expected, label);
      }
    }
  }
});

test("production tags: an unmerged edit one copy settled does not come back from the other (#2361)", () => {
  const edit = (field: "notes" | "owner" | "status" | "path", value: string) => ({ field, value });
  const base = cupOf("t_t", { notes: "Blue", owner: "p1", status: "have", path: "blue.pdf", unmergedEdits: [edit("notes", "Red"), edit("notes", "Green"),
    edit("owner", "p2"), edit("status", "sourcing"), edit("path", "red.pdf")] });
  const kept = base.unmergedEdits ?? [], without = (...fields: string[]) => kept.filter((entry) => !fields.includes(entry.field));
  const both = (one: TagInput, other: TagInput, expected: ReturnType<typeof folded>, label: string) => {
    assert.deepEqual(folded(one, other, undefined, [base]), expected, label + ", mine");
    assert.deepEqual(folded(other, one, undefined, [base]), expected, label + ", theirs");
  };
  both({ ...base, notes: "Red", unmergedEdits: without("notes") }, base,
    { live: ["t_t", "Red", "p1", "have", "blue.pdf"], kept: ["owner=p2", "status=sourcing", "path=red.pdf"] }, "picked notes");
  both({ ...base, owner: "p2", path: "red.pdf", unmergedEdits: without("owner", "path") }, base,
    { live: ["t_t", "Blue", "p2", "have", "red.pdf"], kept: ["notes=Red", "notes=Green", "status=sourcing"] }, "picked owner and path");
  both({ ...base, unmergedEdits: without("notes") }, { ...base, unmergedEdits: without("owner") },
    { live: ["t_t", "Blue", "p1", "have", "blue.pdf"], kept: ["status=sourcing", "path=red.pdf"] }, "each kept what it had");
  both(base, base, { live: ["t_t", "Blue", "p1", "have", "blue.pdf"], kept: kept.map((entry) => entry.field + "=" + entry.value) }, "no copy settled one");
});

test("production tags: a value a copy picked stays an unmerged edit when the merge ends up with another (#2361)", () => {
  const base = cupOf("t_t", { notes: "Blue", owner: "p1", status: "have",
    unmergedEdits: [{ field: "notes", value: "Red" }, { field: "notes", value: "Green" }, { field: "status", value: "sourcing" }] });
  const status = base.unmergedEdits?.slice(2), notes = base.unmergedEdits?.slice(0, 2);
  const red = { ...base, notes: "Red", unmergedEdits: status }, green = { ...base, notes: "Green", unmergedEdits: status };
  assert.deepEqual(folded(red, green, undefined, [base]), { live: ["t_t", "Green", "p1", "have", undefined], kept: ["status=sourcing", "notes=Red"] });
  assert.deepEqual(folded({ ...base, status: "sourcing", unmergedEdits: notes }, base, undefined, [base]),
    { live: ["t_t", "Blue", "p1", "have", undefined], kept: ["notes=Red", "notes=Green", "status=sourcing"] });
});

test("production tags: settling the last unmerged edit of an item loses nothing of the one it folds with (#2361)", () => {
  const red = [{ field: "notes", value: "Red" }] as const;
  const base = tag("t_mug", "Mug", { notes: "Blue", owner: "p1", unmergedEdits: red });
  const renamed = { ...base, name: "Cup" }, settled = tag("t_mug", "Mug", { notes: "Blue", owner: "p1" });
  const theirCup = cupOf("t_cup", { notes: "Green", owner: "p3" });
  const kept = (mine: TagInput[], theirs: TagInput[]) => {
    const out = mergeProductionTags([base], mine, theirs);
    assert.deepEqual(out.map((item) => item.name), ["Cup"]);
    const { notes, owner, unmergedEdits } = out[0] ?? {};
    return new Set([notes, owner, ...(unmergedEdits ?? []).map((edit) => edit.value)]);
  };
  const all = new Set(["Blue", "p1", "Green", "p3"]);
  assert.deepEqual(kept([renamed], [settled, theirCup]), all, "mine renamed it");
  assert.deepEqual(kept([settled, theirCup], [renamed]), all, "theirs renamed it");
});

test("production tags: a place's own item keeps an unmerged edit that the item it came from also had (#2361)", () => {
  const red = [{ field: "notes", value: "Red" }] as const;
  const base = tag("t_zoom", "zoom", { cat: "vfx", notes: "Blue", unmergedEdits: red });
  const own = { ...base, id: "t_own", name: tagPlaceName("vfx", "zoom", "A", "zoom"), unmergedEdits: undefined };
  const named = (list: TagInput[]) => list.find((item) => item.name === own.name)?.unmergedEdits;
  for (const [mine, theirs] of [[own, { ...own, unmergedEdits: red }], [{ ...own, unmergedEdits: red }, own]] as const) {
    assert.deepEqual(named(mergeProductionTags([base], [base, mine], [base, theirs])), red);
  }
});

test("foldKeepsTag holds only when every value a folded tag had set is live or unmerged on the one that stays (#2329)", () => {
  const people = [{ id: "p1", name: "Sam" }, { id: "p2", name: "Ada" }, { id: "p3", name: "sam" }, { id: "p4", name: "Bo" }];
  const keeps = (from: TagInput, into: TagInput) => foldKeepsTag(cupOf("t_m", from), cupOf("t_t", into), people, people.slice(0, 2));
  const into: TagInput = { notes: "Theirs", owner: "p2", status: "have", path: "t.pdf",
    unmergedEdits: [{ field: "notes", value: "Mine" }, { field: "owner", value: "p1" }] };
  assert.equal(keeps({}, into), true, "an empty tag has nothing to lose");
  assert.equal(keeps({ notes: "Mine", owner: "p2", status: "have", path: "t.pdf" }, into), true);
  for (const lost of [{ notes: "Other" }, { status: "sourcing" }, { path: "m.pdf" }]) assert.equal(keeps(lost, into), false, JSON.stringify(lost));
  assert.equal(keeps({ owner: "p3" }, into), true, "Sam under a second id");
  assert.equal(keeps({ owner: "p4" }, into), true, "a deleted owner is not kept by any merge");
  assert.equal(keeps({ owner: "p1" }, { owner: "p2" }), false);
});

test("repointOwners moves an unmerged owner with its person, and drops one that is now the owner (#2329)", () => {
  const owner = (value: string) => ({ field: "owner", value }) as const, note = { field: "notes", value: "p3" } as const;
  const tags = [tag("t_a", "A", { owner: "p1", unmergedEdits: [owner("p3"), note] }),
    tag("t_b", "B", { owner: "p4", unmergedEdits: [owner("p3")] }), tag("t_c", "C", { owner: "p3", unmergedEdits: [owner("p1")] })];
  repointOwners([tags], { p3: "p4" });
  assert.deepEqual(tags.map((t) => [t.owner, t.unmergedEdits]),
    [["p1", [owner("p4"), note]], ["p4", undefined], ["p4", [owner("p1")]]]);
});

test("production tags: a notes merge is the same whichever side made the edit (#1899)", () => {
  for (const [base, a, b] of [["Two rolls", "Two rolls\nZippo", "Two rolls"], ["Two rolls", "", "Two rolls"], ["x", "x", "x"], ["x", "y", "y"]]) {
    assert.deepEqual(tagNotes(base as string, a as string, b as string), tagNotes(base as string, b as string, a as string), JSON.stringify([base, a, b]));
  }
  const kept = (mine: string, theirs: string) => {
    const r = tagNotes("Two rolls", mine, theirs);
    return [r.notes, ...(r.unmerged ?? []).map((e) => e.value)].sort();
  };
  assert.deepEqual(kept("Mine", "Theirs"), ["Mine", "Theirs"]);
  assert.deepEqual(kept("Theirs", "Mine"), ["Mine", "Theirs"], "both edits survive whichever side is which");
});

test("b-roll shots: my edit to notes, audio or location is kept when their copy left it as in the base (#1899)", () => {
  for (const key of SHOT_TEXT_KEYS) {
    assert.equal(shotText(key, "Two rolls", "Two rolls, wide", "Two rolls"), "Two rolls, wide", key);
    assert.equal(shotText(key, "Two rolls", "", "Two rolls"), "", key + ": clearing is an edit");
  }
});

test("b-roll shots: their edit to notes, audio or location is kept when my copy left it as in the base (#1899)", () => {
  for (const key of SHOT_TEXT_KEYS) {
    assert.equal(shotText(key, "Two rolls", "Two rolls", "Two rolls, wide"), "Two rolls, wide", key);
    assert.equal(shotText(key, "Two rolls", "Two rolls", ""), "", key + ": clearing is an edit");
  }
});

test("b-roll shots: notes, audio or location both sides edited keep theirs; untouched or with no base merge as before (#1899)", () => {
  for (const key of SHOT_TEXT_KEYS) {
    assert.equal(shotText(key, "Two rolls", "Mine", "Theirs"), "Theirs", key + ": both edited");
    assert.equal(shotText(key, "Two rolls", "Two rolls", "Two rolls"), "Two rolls", key + ": untouched");
    assert.equal(shotText(key, null, "Mine", ""), "Mine", key + ": with no base entry, filled beats empty");
    assert.equal(shotText(key, null, "Mine", "Theirs"), "Theirs", key + ": with no base entry theirs stays");
  }
});

test("b-roll shots: a one-sided edit to notes, audio or location merges the same whichever side made it (#1899)", () => {
  for (const key of SHOT_TEXT_KEYS) {
    for (const [base, a, b] of [["Two rolls", "Two rolls, wide", "Two rolls"], ["Two rolls", "", "Two rolls"], ["x", "y", "y"]]) {
      assert.equal(shotText(key, base as string, a as string, b as string), shotText(key, base as string, b as string, a as string),
        key + ": " + JSON.stringify([base, a, b]));
    }
  }
});

test("b-roll props: additions on both sides, removals, an ancestor with no list, and the cap", () => {
  const K = prop("t_kettle", "Kettle"), L = prop("t_ladder", "Ladder"), T = prop("t_tripod", "Tripod");
  assert.deepEqual(mergeBrollProps([K], [K, L], [K, T]), [K, T, L]);
  assert.deepEqual(mergeBrollProps([K, L, T], [L, T], [K, L]), [L]);
  assert.deepEqual(mergeBrollProps(undefined, [], [K]), [K]);
  assert.deepEqual(mergeBrollProps([], [prop("", "kettle")], [prop("", "Kettle")]), [prop("", "Kettle")]);
  const many = (label: string) => Array.from({ length: 30 }, (_, i) => prop("", label + " " + i));
  assert.equal(mergeBrollProps([], many("Mine"), many("Theirs")).length, BROLL_PROPS_MAX);
  assert.deepEqual(mergeBrollProps(null, [null, 7, { id: "t_x" }, "Kettle"], [{ name: "Lamp" }]), [prop("", "Lamp")]);
});

test("b-roll shots: my side fills their empty fields, shot and reshoot stick, props merge against the ancestor", () => {
  const out = mergeBrollShots([shot("b1", { props: [prop("t_k", "K")] })],
    [shot("b1", { owner: "p1", status: "shot", reshoot: true, props: [prop("t_k", "K"), prop("t_l", "L")] })],
    [shot("b1", { notes: "theirs", props: [] })]);
  assert.deepEqual(out, [shot("b1", { notes: "theirs", owner: "p1", status: "shot", reshoot: true, props: [prop("t_l", "L")] })]);
});

test("ids and names like Object.prototype members merge like any other (#278)", () => {
  assert.deepEqual(mergePeople(
    [{ id: "p1", name: "Sam" }, { id: "constructor", name: "Con" }],
    [{ id: "p1", name: "Sam" }, { id: "constructor", name: "Con" }, { id: "__proto__", name: "Proto" }, { id: "p2", name: "constructor" }],
    [{ id: "p1", name: "Sam" }, { id: "constructor", name: "Con" }, { id: "toString", name: "Tess" }, { id: "p3", name: "__proto__" }]
  ), [
    { id: "p1", name: "Sam" }, { id: "constructor", name: "Con" }, { id: "toString", name: "Tess" },
    { id: "p3", name: "__proto__" }, { id: "__proto__", name: "Proto" }, { id: "p2", name: "constructor" }
  ]);
  assert.deepEqual(mergePeople([{ id: "p9", name: "constructor" }], [], [{ id: "p9", name: "constructor" }]), []);
  const entry = (id: string, name: string) => ({ cat: "prop", name: name, owner: "", notes: "", status: "needed", id: id });
  const tags = [tag("constructor", "Kettle"), tag("toString", "Lamp")];
  assert.deepEqual(mergeProductionTags(tags, tags.concat([tag("hasOwnProperty", "Ladder")]), tags.concat([tag("__proto__", "Tripod")])),
    [entry("constructor", "Kettle"), entry("toString", "Lamp"), entry("__proto__", "Tripod"), entry("hasOwnProperty", "Ladder")]);
  assert.deepEqual(mergeProductionTags(tags, [tags[1] as TagInput], tags), [entry("toString", "Lamp")]);
  const shots = [shot("constructor"), shot("toString")];
  assert.deepEqual(mergeBrollShots(shots, [shot("constructor", { notes: "mine" }), shot("hasOwnProperty")],
    shots.concat([shot("__proto__")])), [shot("constructor", { notes: "mine" }), shot("__proto__"), shot("hasOwnProperty")]);
  assert.deepEqual(mergeBrollProps([], [prop("constructor", "Kettle"), prop("", "toString")], [prop("__proto__", "Lamp")]),
    [prop("__proto__", "Lamp"), prop("constructor", "Kettle"), prop("", "toString")]);
  assert.deepEqual(mergeBrollProps([prop("constructor", "Kettle")], [], [prop("constructor", "Kettle")]), []);
  const cup = prop("t_cup", "Cup"), hat = prop("t_hat", "Hat");
  for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const base = [shot(id, { props: [cup, hat] })];
    assert.deepEqual(mergeBrollShots(base, [shot(id, { props: [cup] })], [shot(id, { notes: "theirs", props: [cup, hat] })]),
      [shot(id, { notes: "theirs", props: [cup] })], id + ": a prop mine removed stays removed");
    assert.deepEqual(mergeBrollShots(base, [shot(id, { notes: "mine", props: [cup, hat] })], [shot(id, { props: [hat] })]),
      [shot(id, { notes: "mine", props: [hat] })], id + ": a prop theirs removed stays removed");
  }
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "notes"), false);
});

test("production tags: one place given its own item on both sides keeps each side's change to the item it came from (#2277)", () => {
  const fx = (id: string, name: string, extra?: TagInput) => tag(id, name, { cat: "vfx", notes: "was", path: "old.mov", ...extra });
  const prior = tagPlaceName("vfx", "zoom", "copy"), own = tagPlaceName("vfx", prior, "A", prior);
  const base = [fx("t_old", "zoom", { notes: "another item", path: "" }), fx("t_b", prior)];
  const mine = [...base, fx("t_m", own, { notes: "mine", status: "have" })], theirs = [...base, fx("t_t", own, { owner: "p1", path: "new.mov" })];
  for (const [left, right] of [[mine, theirs], [theirs, mine]] as const) {
    const merged = mergeProductionTags(base, left, right, () => true);
    assert.equal(merged.length, 3);
    const { owner, notes, status, path, unmergedEdits } = merged.find(entry => entry.name === own) ?? {};
    assert.deepEqual({ owner, notes, status, path, unmergedEdits }, { owner: "p1", notes: "mine", status: "have", path: "new.mov", unmergedEdits: undefined });
  }
});
