import { test } from "node:test";
import assert from "node:assert/strict";
import { BROLL_PROPS_MAX } from "../../../src/core/document/broll.ts";
import type { DocumentShot, DocumentTag } from "../../../src/core/document/validated.ts";
import {
  PERSON_NAME_MAX,
  addBrollProp,
  addPerson,
  addRegistryTag,
  mergedTagNotes,
  peopleOf,
  personById,
  personNamed,
  registryCompletion,
  registryCompletionOf,
  registryEntryById,
  removeBrollProp,
  removePerson,
  removeRegistryTag,
  renameBrollProps,
  renameRegistryTag
} from "../../../src/core/production/records.ts";
import type { LiveRecords } from "../../../src/core/production/records.ts";
import { cappedLongText, plainText } from "../../../src/core/document/text-policy.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../migrate-ports.ts";
import { countingIds } from "./cells.ts";

function tagged(cat: string, name: string, extra?: Partial<DocumentTag>): DocumentTag {
  return Object.assign({ id: "t_" + name.toLowerCase().replace(/\W+/g, ""), cat: cat, name: name, owner: "", notes: "", status: "needed" }, extra || {});
}

function shotOf(id: string, extra?: Partial<DocumentShot>): DocumentShot {
  return Object.assign({ id: id, name: id, owner: "", props: [] }, extra || {});
}

function records(extra?: Partial<LiveRecords>): LiveRecords {
  return Object.assign({ productionTags: [], brollShots: [], people: [] }, extra || {});
}

test("registry completion offers the shortest longer name in the asked category, from what was typed", () => {
  const doc = records({ productionTags: [
    tagged("prop", "cable tray"), tagged("prop", "cable tie"), tagged("gear", "cable"),
    tagged("prop", "Camera bag"), tagged("location", "cafe")
  ] });
  assert.deepEqual(registryCompletion(doc, "prop", " ca"), { name: "cable tie", rest: "ble tie" });
  assert.deepEqual(registryCompletion(doc, "prop", "CAM"), { name: "Camera bag", rest: "era bag" });
  assert.deepEqual(registryCompletion(doc, "prop", "cable t"), { name: "cable tie", rest: "ie" });
  assert.deepEqual(registryCompletion(doc, "prop", "cable tr"), { name: "cable tray", rest: "ay" });
  assert.deepEqual(registryCompletion(doc, "location", "c"), { name: "cafe", rest: "afe" });
  assert.equal(registryCompletion(doc, "prop", "cable tray"), null, "a full name needs no completion");
  assert.equal(registryCompletion(doc, "gear", "cable"), null);
  assert.equal(registryCompletion(doc, "prop", "  "), null);
  assert.equal(registryCompletion(doc, "prop", "x"), null);
  assert.equal(registryCompletion(doc, "vfx", "c"), null, "other categories are not offered");
  assert.equal(registryCompletion(null, "prop", "c"), null);
});

test("an exact name in the category wins over longer ones: no completion is offered", () => {
  const doc = records({ productionTags: [tagged("prop", "cable tray"), tagged("prop", "Cable"), tagged("gear", "cab")] });
  assert.equal(registryCompletion(doc, "prop", "cable"), null);
  assert.equal(registryCompletion(doc, "prop", " CABLE "), null);
  assert.deepEqual(registryCompletion(doc, "prop", "cab"), { name: "Cable", rest: "le" });
  assert.deepEqual(registryCompletion(doc, "prop", "cable "), null);
  assert.deepEqual(registryCompletion(doc, "prop", "cable t"), { name: "cable tray", rest: "ray" });
});

test("a shown completion is checked against its own record: present, same category, still a longer prefix match", () => {
  const doc = records({ productionTags: [tagged("prop", "cable tray"), tagged("prop", "cab"), tagged("gear", "cable box")] });
  assert.equal(registryCompletionOf(doc, "prop", "ca", "cable tray"), "cable tray", "a shorter match added since does not displace it");
  assert.equal(registryCompletionOf(doc, "prop", "ca", "CABLE TRAY"), "cable tray");
  assert.equal(registryCompletionOf(doc, "prop", "ca", "cable box"), null, "another category's record");
  assert.equal(registryCompletionOf(doc, "prop", "ca", "camera"), null, "a record that is gone");
  assert.equal(registryCompletionOf(doc, "prop", "cx", "cable tray"), null, "no longer a prefix");
  assert.equal(registryCompletionOf(doc, "prop", "cable tray", "cable tray"), null, "not longer than the words");
  assert.equal(registryCompletionOf(doc, "prop", " ", "cable tray"), null);
  assert.equal(registryCompletionOf(null, "prop", "ca", "cable tray"), null);
});

test("a registry tag is added once per category and normalised name, and removed with every entry under that key", () => {
  const doc = records();
  const first = addRegistryTag(doc, "prop", "  Mug ");
  assert.equal(first?.name, "Mug");
  assert.equal(addRegistryTag(doc, "prop", "MUG"), null, "the same name again adds nothing");
  assert.notEqual(addRegistryTag(doc, "gear", "Mug"), null, "another category is another entry");
  assert.equal(doc.productionTags.length, 2);

  const other = tagged("prop", "Kettle");
  const mixed = records({ productionTags: [tagged("prop", "Mug"), tagged("gear", "Mug"), null, tagged("prop", "mug "), other] });
  assert.equal(removeRegistryTag(mixed, "prop", "MUG"), true);
  assert.deepEqual(mixed.productionTags.map((t) => t && t.cat + ":" + t.name), ["gear:Mug", null, "prop:Kettle"]);
  assert.equal(removeRegistryTag(mixed, "prop", "Nothing"), false);
  assert.equal(mixed.productionTags.length, 3);
});

test("registry entries and people are found by id or by cleaned name, and nothing else answers", () => {
  const kettle = tagged("prop", "Kettle");
  assert.equal(registryEntryById(records({ productionTags: [null, kettle] }), kettle.id), kettle);
  assert.equal(registryEntryById(records({ productionTags: [kettle] }), "t_other"), null);
  assert.equal(registryEntryById(records({ productionTags: [kettle] }), ""), null);
  assert.equal(registryEntryById(null, kettle.id), null);

  const sam = { id: "p1", name: "Sam Reed" };
  const doc = { people: [sam, { id: "p2", name: "Alex" }] };
  assert.deepEqual(peopleOf(doc), doc.people);
  assert.deepEqual(peopleOf({ people: "none" }), []);
  assert.deepEqual(peopleOf(null), []);
  assert.equal(personById(doc, "p1"), sam);
  assert.equal(personById(doc, "p9"), null);
  assert.equal(personById(doc, ""), null);
  assert.equal(personNamed(doc, "  sam   REED "), sam, "names match folded and trimmed");
  assert.equal(personNamed(doc, "Reed"), null);
  assert.equal(personNamed(doc, "   "), null);
});

test("a person is added once by name, cut to the name limit, and a blank name adds none", () => {
  const doc = records();
  const ids = countingIds();
  const id = addPerson(doc, "Sam", ids);
  assert.equal(id, "pmint0001");
  assert.equal(addPerson(doc, " sam ", ids), id, "the same name in another case is the same person");
  assert.equal(doc["people"] instanceof Array && doc["people"].length, 1);
  assert.deepEqual(ids.minted, [id], "a known name mints no id");
  assert.equal(addPerson(doc, "   ", ids), "");
  assert.equal(ids.minted.length, 1);

  const long = addPerson(doc, "a".repeat(PERSON_NAME_MAX + 10), ids);
  const person = peopleOf(doc).find((p) => p.id === long);
  assert.equal(person?.name.length, PERSON_NAME_MAX);
  assert.equal(PERSON_NAME_MAX, 60);
  assert.throws(() => addPerson({ productionTags: [], brollShots: [] }, "Sam", ids), /no people list/);
});

test("removing a person blanks them as owner of every tag and shot, and leaves other owners alone", () => {
  const doc = records({
    people: [{ id: "p1", name: "Sam" }, { id: "p2", name: "Alex" }],
    productionTags: [tagged("prop", "Mug", { owner: "p1" }), tagged("prop", "Kettle", { owner: "p2" }), null],
    brollShots: [shotOf("s1", { owner: "p1" }), shotOf("s2", { owner: "p2" })]
  });
  removePerson(doc, "p1");
  assert.deepEqual(peopleOf(doc), [{ id: "p2", name: "Alex" }]);
  assert.deepEqual(doc.productionTags.map((t) => t && t.owner), ["", "p2", null]);
  assert.deepEqual(doc.brollShots.map((s) => s.owner), ["", "p2"]);
});

test("renaming a prop in the registry re-points every shot at it, and says whether anything changed", () => {
  const doc = records({
    productionTags: [tagged("prop", "Kettle")],
    brollShots: [shotOf("s1", { props: [{ id: "t_kettle", name: "Old name" }] })]
  });
  assert.equal(renameBrollProps(doc, "t_kettle", "", "t_kettle", "Kettle"), true);
  assert.deepEqual(doc.brollShots[0]?.props, [{ id: "t_kettle", name: "Kettle" }]);
  assert.equal(renameBrollProps(doc, "t_kettle", "", "t_kettle", "Kettle"), false, "a shot already showing the name is left as it is");

  const renamed = records({
    productionTags: [tagged("prop", "Kettle")],
    brollShots: [shotOf("s1", { props: [{ id: "t_kettle", name: "Kettle" }] })]
  });
  assert.equal(renameRegistryTag(renamed, "prop", "Kettle", "Copper kettle"), true);
  assert.equal(renamed.productionTags[0]?.name, "Copper kettle");
  assert.deepEqual(renamed.brollShots[0]?.props, [{ id: "t_kettle", name: "Copper kettle" }]);
  assert.equal(renameRegistryTag(renamed, "prop", "Missing", "Whatever"), false);
});

test("renaming onto a name already in the registry keeps one entry, with the owner, notes and furthest status of the two", () => {
  const doc = records({
    productionTags: [tagged("prop", "Mug"), tagged("prop", "Cup", { owner: "p1", notes: "chipped", status: "have" })],
    brollShots: [
      shotOf("s1", { props: [{ id: "t_cup", name: "Cup" }] }),
      shotOf("s2", { props: [{ id: "", name: "cup" }] })
    ]
  });
  assert.equal(renameRegistryTag(doc, "prop", "Cup", "mug"), true);
  assert.deepEqual(doc.productionTags, [tagged("prop", "Mug", { owner: "p1", notes: "chipped", status: "have" })]);
  assert.deepEqual(doc.brollShots.map((s) => s.props), [[{ id: "t_mug", name: "Mug" }], [{ id: "t_mug", name: "Mug" }]], "shots by id and by bare name both follow the merge");
});

test("a merge keeps the renamed entry's file path, and both entries' unmerged edits (#2357)", () => {
  const note = (value: string) => ({ field: "notes", value }) as const, path = (value: string) => ({ field: "path", value }) as const;
  const mergedInto = (mug: Partial<DocumentTag>, cup: Partial<DocumentTag>) => {
    const doc = records({ productionTags: [tagged("prop", "Mug", mug), tagged("prop", "Cup", cup)] });
    assert.equal(renameRegistryTag(doc, "prop", "Cup", "Mug"), true);
    assert.equal(doc.productionTags.length, 1);
    return [doc.productionTags[0]?.path, doc.productionTags[0]?.unmergedEdits];
  };
  assert.deepEqual(mergedInto({}, { path: "cup.pdf" }), ["cup.pdf", undefined], "an empty path is filled");
  assert.deepEqual(mergedInto({ path: "mug.pdf" }, { path: "cup.pdf" }), ["mug.pdf", [path("cup.pdf")]]);
  assert.deepEqual(mergedInto({ path: "mug.pdf" }, { path: "mug.pdf" }), ["mug.pdf", undefined]);
  assert.deepEqual(mergedInto({ unmergedEdits: [note("A"), note("B")] }, { notes: "C", unmergedEdits: [note("B"), note("C"), note("D"), path("d.pdf")] }),
    [undefined, [note("A"), note("B"), note("D"), path("d.pdf")]], "no value twice, and none the merged entry now holds");
  assert.deepEqual(mergedInto({ notes: "keep me", unmergedEdits: [note("and me"), note("and"), note("Spare")] }, { notes: "and me" }),
    [undefined, [note("and"), note("Spare")]], "a note that is now a line of the joined notes is not listed as unmerged too");
});

test("a merge never overwrites the surviving entry's owner, nor lowers its status, and keeps both notes", () => {
  const doc = records({
    productionTags: [
      tagged("prop", "Mug", { owner: "p2", notes: "keep me", status: "returned" }),
      tagged("prop", "Cup", { owner: "p1", notes: "and me", status: "sourcing" })
    ]
  });
  assert.equal(renameRegistryTag(doc, "prop", "Cup", "Mug"), true);
  assert.deepEqual(doc.productionTags, [tagged("prop", "Mug", { owner: "p2", notes: "keep me\nand me", status: "returned" })]);
});

test("a merge writes notes the two entries share once, and keeps joined notes within the notes limit", () => {
  const same = records({ productionTags: [tagged("prop", "Mug", { notes: "Two rolls" }), tagged("prop", "Cup", { notes: "Two rolls" })] });
  assert.equal(renameRegistryTag(same, "prop", "Cup", "Mug"), true);
  assert.equal(same.productionTags[0]?.notes, "Two rolls");

  const long = records({ productionTags: [tagged("prop", "Mug", { notes: "a".repeat(1500) }), tagged("prop", "Cup", { notes: "b".repeat(1500) })] });
  assert.equal(renameRegistryTag(long, "prop", "Cup", "Mug"), true);
  assert.equal(long.productionTags[0]?.notes, "a".repeat(1500) + "\n" + "b".repeat(499));
});

function mergedNotesOf(kept: string, added: string): string | undefined {
  const doc = records({ productionTags: [tagged("prop", "Mug", { notes: kept }), tagged("prop", "Cup", { notes: added })] });
  assert.equal(renameRegistryTag(doc, "prop", "Cup", "Mug"), true);
  return doc.productionTags[0]?.notes;
}

function reopenedNotes(notes: string): unknown {
  const doc = migrateRows({ schema: 2, rows: [], comments: [], people: [], brollShots: [], productionTags: [tagged("prop", "Mug", { notes })] }, fakeMigration().ports);
  return (doc.productionTags[0] as { notes?: unknown } | undefined)?.notes;
}

test("merged notes with a < in one and a > in the other read back the same after a save and reopen", () => {
  for (const [kept, added] of [["Keep aperture < f/4", "Budget > $100"], ["Budget > $100", "Keep aperture < f/4"]] as const) {
    const notes = mergedNotesOf(kept, added) ?? "";
    assert.ok(notes.split("\n").includes(kept) && notes.split("\n").includes(added), notes);
    assert.equal(reopenedNotes(notes), notes);
  }
  assert.deepEqual(mergedTagNotes("a > b < c", "d > e < f"), { notes: "d > e\na > b < c", whole: false },
    "when neither order reads back whole, the kept note stays whole and the order that keeps more of the added one wins");
  assert.equal(reopenedNotes("d > e\na > b < c"), "d > e\na > b < c");
  assert.deepEqual(mergedTagNotes("Budget > $100; aperture < f/4", "> Keep the spare tape < in box 2"),
    { notes: "> Keep the spare tape\nBudget > $100; aperture < f/4", whole: false });
  assert.equal(reopenedNotes("> Keep the spare tape\nBudget > $100; aperture < f/4"), "> Keep the spare tape\nBudget > $100; aperture < f/4");
});

test("a merge counts a line ending in CRLF as the same line", () => {
  assert.deepEqual(mergedTagNotes("First\r\nSpare\r\nLast", "Spare"), { notes: "First\r\nSpare\r\nLast", whole: true });
  const full = "a".repeat(1993) + "\r\nSpare";
  assert.deepEqual(mergedTagNotes(full, "Spare"), { notes: full, whole: true });
});

test("a merge cuts the added notes at the limit between whole characters", () => {
  const thumb = "\u{1F44D}\u{1F3FD}";
  assert.deepEqual(mergedTagNotes("a".repeat(1998), thumb + " Tape"), { notes: "a".repeat(1998), whole: false });
  assert.deepEqual(mergedTagNotes("a".repeat(1997), thumb + " Tape"), { notes: "a".repeat(1997) + "\n" + thumb, whole: false });
  assert.deepEqual(mergedTagNotes("a".repeat(1994), "ééé"), { notes: "a".repeat(1994) + "\néé", whole: false });
});

test("a merge keeps as much of the added notes as fits the limit and says when it shortened them", () => {
  const kept = "a".repeat(1995);
  assert.deepEqual(mergedTagNotes(kept, "Spare tape"), { notes: kept + "\nSpar", whole: false });
  assert.deepEqual(mergedTagNotes("a".repeat(2000), "Spare"), { notes: "a".repeat(2000), whole: false });
  assert.deepEqual(mergedTagNotes("a".repeat(1993), "Spare"), { notes: "a".repeat(1993) + "\nSpare", whole: true });
  assert.deepEqual(mergedTagNotes("a".repeat(1995) + "\u{1F600}", "\u{1F600}\u{1F600}\u{1F600}x"),
    { notes: "a".repeat(1995) + "\u{1F600}\n\u{1F600}\u{1F600}\u{1F600}", whole: false });
  assert.equal(mergedNotesOf(kept, "Spare tape"), kept + "\nSpar");
});

test("a merge does not add notes the surviving entry already has as a line", () => {
  const doc = records({ productionTags: [
    tagged("prop", "Mug", { notes: "First" }), tagged("prop", "Cup", { notes: "Spare" }), tagged("prop", "Bowl", { notes: "Spare" })
  ] });
  assert.equal(renameRegistryTag(doc, "prop", "Cup", "Mug"), true);
  assert.equal(renameRegistryTag(doc, "prop", "Bowl", "Mug"), true);
  assert.equal(doc.productionTags[0]?.notes, "First\nSpare");
  assert.deepEqual(mergedTagNotes("First\nSpare tape\nLast", "Spare tape\nLast"), { notes: "First\nSpare tape\nLast", whole: true });
  assert.deepEqual(mergedTagNotes("First\nSpare tape", "Spare"), { notes: "First\nSpare tape\nSpare", whole: true }, "part of a line is not the line");
  assert.deepEqual(mergedTagNotes("", "Spare"), { notes: "Spare", whole: true });
  assert.deepEqual(mergedTagNotes("First", ""), { notes: "First", whole: true });
});

test("seeded: merged notes always read back unchanged, keep the surviving notes, and say whether all the added notes are in", () => {
  let seed = 7;
  const rand = (n: number): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
  const pieces = ["a", "b", " ", "<", ">", "\n", "\r\n", "\u{1F600}", "\u{1F44D}\u{1F3FD}", "é", "<b>", "x"];
  const bounds = (text: string) => new Set([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(s => s.index).concat(text.length));
  const note = (): string => {
    let s = "";
    for (let n = rand(rand(4) === 0 ? 1200 : 30); n > 0; n--) s += pieces[rand(pieces.length)];
    return cappedLongText(plainText(s), 2000);
  };
  for (let i = 0; i < 3000; i++) {
    const kept = note(), added = note();
    const out = mergedTagNotes(kept, added);
    assert.equal(reopenedNotes(out.notes), out.notes, JSON.stringify([kept, added]));
    if (out.whole) {
      const lines = "\n" + out.notes.replace(/\r\n/g, "\n") + "\n";
      assert.ok(!added || lines.includes("\n" + added.replace(/\r\n/g, "\n") + "\n"), JSON.stringify([kept, added]));
      assert.ok(!kept || lines.includes("\n" + kept.replace(/\r\n/g, "\n") + "\n"), JSON.stringify([kept, added]));
    } else {
      const part = out.notes === kept ? "" : out.notes.startsWith(kept + "\n") ? out.notes.slice(kept.length + 1)
        : out.notes.endsWith("\n" + kept) ? out.notes.slice(0, out.notes.length - kept.length - 1) : null;
      assert.ok(part !== null && added.startsWith(part), JSON.stringify([kept, added]));
      assert.ok(bounds(added).has(part.length) || /\s/.test(added.charAt(part.length)), JSON.stringify([kept, added]));
    }
  }
});

test("a merge in another category leaves a shot's untracked prop of the same name alone", () => {
  const doc = records({
    productionTags: [tagged("gear", "Mug"), tagged("gear", "Cup")],
    brollShots: [shotOf("s1", { props: [{ id: "", name: "Cup" }] })]
  });
  assert.equal(renameRegistryTag(doc, "gear", "Cup", "Mug"), true);
  assert.deepEqual(doc.productionTags.map((t) => t && t.name), ["Mug"]);
  assert.deepEqual(doc.brollShots[0]?.props, [{ id: "", name: "Cup" }]);
});

test("renaming to the entry's own name still reports shots it had to re-point", () => {
  const doc = records({
    productionTags: [tagged("prop", "Kettle")],
    brollShots: [shotOf("s1", { props: [{ id: "t_kettle", name: "Stale" }] })]
  });
  assert.equal(renameRegistryTag(doc, "prop", "Kettle", "Kettle"), true);
  assert.deepEqual(doc.brollShots[0]?.props, [{ id: "t_kettle", name: "Kettle" }]);
  assert.equal(renameRegistryTag(doc, "prop", "Kettle", "Kettle"), false);
});

test("a prop is added to a shot once, registering it, and never past the props limit", () => {
  const doc = records({ brollShots: [shotOf("s1")] });
  assert.equal(addBrollProp(doc, "s1", "Kettle"), true);
  assert.equal(addBrollProp(doc, "s1", " kettle "), false, "the same prop again adds nothing");
  assert.deepEqual(doc.brollShots[0]?.props, [{ id: doc.productionTags[0]?.id, name: "Kettle" }]);
  assert.equal(doc.productionTags.length, 1);
  assert.equal(addBrollProp(doc, "s9", "Mug"), false, "no such shot");
  assert.equal(addBrollProp(doc, "s1", "   "), false, "no name");

  const full = records({ brollShots: [shotOf("s1", { props: Array.from({ length: BROLL_PROPS_MAX - 1 }, (_, i) => ({ id: "", name: "p" + i })) })] });
  assert.equal(addBrollProp(full, "s1", "last one"), true);
  assert.equal(full.brollShots[0]?.props?.length, BROLL_PROPS_MAX);
  assert.equal(addBrollProp(full, "s1", "one too many"), false);
  assert.equal(full.brollShots[0]?.props?.length, BROLL_PROPS_MAX);
});

test("a prop is removed from a shot by its key, and the answer says whether one went", () => {
  const doc = records({
    brollShots: [shotOf("s1", { props: [{ id: "t_kettle", name: "Kettle" }, { id: "", name: "Boat hook" }, null] })]
  });
  assert.equal(removeBrollProp(doc, "s1", "t_zzz"), false);
  assert.equal(doc.brollShots[0]?.props?.length, 3);
  assert.equal(removeBrollProp(doc, "s1", "t_kettle"), true);
  assert.equal(removeBrollProp(doc, "s1", "n:boat hook"), true);
  assert.deepEqual(doc.brollShots[0]?.props, [null]);
  assert.equal(removeBrollProp(doc, "s1", ""), false);
  assert.equal(removeBrollProp(doc, "s9", "t_kettle"), false);
});
