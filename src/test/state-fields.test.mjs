import "./_dom.mjs";
import "./_preferences-started.mjs";
import "./_export-services-started.mjs";
import "./_project-file-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STATE_FIELDS, missingStateFields } from "../core/merge/state-fields.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import "./_merge-started.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { PATH_MAX } from "../core/document/text-policy.ts";

const SEED = JSON.parse(readFileSync(new URL("../seed-state.json", import.meta.url), "utf8"));

test("every registry field has a strategy mergeStates knows", () => {
  const known = {
    "title": 1, "doc-id": 1, "rows": 1, "comments": 1, "list-union-with-base": 1,
    "changed-side-wins": 1, "optional-changed-side-wins": 1, "max-plus-one": 1, "theirs-wins": 1, "constant": 1,
    "person-colors": 1, "target-length": 1, "archive": 1, "sections": 1, "true-if-either": 1, "packaging": 1
  };
  const bad = STATE_FIELDS.filter((f) =>
    !known[f.merge] || (f.merge === "list-union-with-base" && typeof f.mergeList !== "function")
  ).map((f) => f.key);
  assert.deepEqual(bad, []);
});

test("a merge keeps every field a migrated document has", () => {
  const empty = migrateRows({});
  const merged = mergeStates(null, migrateRows({}), migrateRows({})).merged;
  const lost = Object.keys(empty).filter((k) => !(k in merged));
  assert.deepEqual(lost, []);
});

test("nothing migrateRows produces is outside the table", () => {
  const empty = migrateRows({});
  const known = Object.create(null);
  STATE_FIELDS.forEach((f) => { known[f.key] = true; });
  const unlisted = Object.keys(empty).filter((k) => !known[k]);
  assert.deepEqual(unlisted, []);
});

test("a migrated document is never missing a defaulted field", () => {
  assert.deepEqual(missingStateFields(migrateRows({})), []);
});

test("the shipped seed document is complete once migrated", () => {
  assert.deepEqual(missingStateFields(migrateRows(JSON.parse(JSON.stringify(SEED)))), []);
});

test("a merged document is still a complete document", () => {
  const doc = () => migrateRows(JSON.parse(JSON.stringify(SEED)));
  assert.deepEqual(missingStateFields(mergeStates(doc(), doc(), doc()).merged), []);
});

test("a .splitpage save carries every registry field", () => {
  const round = migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(migrateRows(JSON.parse(JSON.stringify(SEED)))))));
  assert.deepEqual(missingStateFields(round), []);
});

test("tag paths and alternatives are normalized and optional through .splitpage save and reopen", () => {
  const longPath = "🎬".repeat(PATH_MAX);
  const doc = migrateRows({ ...SEED, productionTags: [
    { cat: "vfx", name: "Matte", path: "  <b>matte.exr</b>  ", unmergedEdits: [
      { field: "path", value: "  <b>old.exr</b> " }, { field: "path", value: " " }, { field: "path", value: "old.exr" }
    ] },
    { cat: "sound", name: "Ambience", path: longPath + "z" },
    { cat: "sound", name: "Room tone", path: "  <i></i>  " },
    { cat: "vfx", name: "Clean plate" }
  ] });
  const verify = tags => {
    assert.deepEqual(tags.slice(0, 4).map(tag => tag.path), ["matte.exr", longPath, undefined, undefined]);
    assert.deepEqual(tags[0].unmergedEdits, [{ field: "path", value: "old.exr" }]);
    assert.equal(Object.hasOwn(tags[2], "path"), false);
    assert.equal(Object.hasOwn(tags[3], "path"), false);
  };
  verify(doc.productionTags);
  const file = parseSplitpageFile(buildSplitpageFile(exportDocumentOf(doc)));
  verify(file.productionTags);
  verify(migrateRows(file).productionTags);
});

test("an unmerged owner who is not in the crew is dropped on load (#2356)", () => {
  const doc = migrateRows({ ...SEED, people: [{ id: "p1", name: "Mara" }], productionTags: [
    { cat: "prop", name: "Net", unmergedEdits: [{ field: "owner", value: "p1" }, { field: "owner", value: "pGone" }, { field: "notes", value: "pGone" }] },
    { cat: "prop", name: "Rope", unmergedEdits: [{ field: "owner", value: "pGone" }] }
  ] });
  assert.deepEqual(doc.productionTags[0].unmergedEdits, [{ field: "owner", value: "p1" }, { field: "notes", value: "pGone" }]);
  assert.equal(Object.hasOwn(doc.productionTags[1], "unmergedEdits"), false);
});

test("missingStateFields names what is actually absent", () => {
  const holed = migrateRows({});
  delete holed.people;
  delete holed.brollShots;
  assert.deepEqual(missingStateFields(holed).sort(), ["brollShots", "people"]);
  assert.deepEqual(missingStateFields(null).sort(),
    STATE_FIELDS.filter((f) => f.def).map((f) => f.key).sort());
});

test("INV-04: a field added to STATE_FIELDS survives migrateRows, mergeStates and a .splitpage save, with no other edit", () => {
  STATE_FIELDS.push({
    key: "probe",
    def: () => "start",
    normalize: (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined),
    merge: "changed-side-wins",
    undo: true
  });
  try {
    const doc = () => migrateRows(JSON.parse(JSON.stringify(SEED)));
    const base = doc();
    assert.equal(base.probe, "start");
    const mine = JSON.parse(JSON.stringify(base));
    mine.probe = "  mine  ";
    const merged = mergeStates(base, mine, JSON.parse(JSON.stringify(base))).merged;
    assert.equal(merged.probe, "mine");
    const file = buildSplitpageFile(exportDocumentOf(merged));
    assert.equal(JSON.parse(file).probe, "mine");
    const round = migrateRows(parseSplitpageFile(file));
    assert.equal(round.probe, "mine");
    assert.deepEqual(Object.keys(round), Object.keys(merged));
    assert.equal("probe" in migrateRows({ probe: "   " }), false, "its normaliser decides what is kept");
  } finally {
    STATE_FIELDS.pop();
  }
  assert.equal(STATE_FIELDS.some((f) => f.key === "probe"), false);
});

test("a b-roll shot keeps every field it has — props too — through a merge and a save", () => {
  const doc = () => migrateRows({
    productionTags: [{ cat: "prop", name: "Kettle" }],
    brollShots: [{ id: "b1", name: "Rooftop", props: [{ name: "Kettle" }, { name: "Tarp" }] }]
  });
  const shotKeys = Object.keys(doc().brollShots[0]).sort();
  assert.ok(shotKeys.includes("props"));
  const merged = mergeStates(doc(), doc(), doc()).merged.brollShots[0];
  assert.deepEqual(Object.keys(merged).sort(), shotKeys);
  assert.deepEqual(merged.props, doc().brollShots[0].props);
  const round = migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(doc())))).brollShots[0];
  assert.deepEqual(Object.keys(round).sort(), shotKeys);
  assert.deepEqual(round.props, doc().brollShots[0].props);
});

test("merging migrated copies preserves b-roll text when any copy has a repeated shot id (#1899)", () => {
  const text = { notes: "Two rolls", audioRef: "Recorder A", location: "Studio" };
  const shot = { id: "b1", name: "Wide", origin: "list", ...text };
  const duplicate = { id: "b1", name: "Close-up", origin: "list" };
  const edited = { ...shot, notes: "Two rolls, wide", audioRef: "Recorder B", location: "Kitchen" };
  for (const [baseShots, mineShots, theirShots] of [
    [[shot, duplicate], [shot, duplicate], [shot, duplicate]],
    [[shot, duplicate], [edited], [shot]],
    [[shot], [shot, duplicate], [shot]],
    [[shot], [edited], [shot, duplicate]]
  ]) {
    const base = migrateRows({ brollShots: baseShots });
    const mine = migrateRows({ ...base, title: "My title", brollShots: mineShots });
    const theirs = migrateRows({ ...base, wordsPerMinute: 175, brollShots: theirShots });
    assert.deepEqual([base.brollShots.length, mine.brollShots.length, theirs.brollShots.length],
      [baseShots.length, mineShots.length, theirShots.length]);
    const { brollShots } = mergeStates(base, mine, theirs).merged;
    assert.equal(brollShots.length, 1);
    const { notes, audioRef, location } = brollShots[0];
    assert.deepEqual({ notes, audioRef, location }, text);
  }
});

test("b-roll text survives save and reopen when the other copy clears it during a competing edit (#1899)", () => {
  const doc = (text) => migrateRows({
    docId: "d" + "1".repeat(32), brollShots: [{ id: "b1", name: "Wide", origin: "list", ...text }]
  });
  const base = doc({ notes: "Two rolls", audioRef: "Recorder A", location: "Studio" });
  const edited = { notes: "Two rolls\nZippo", audioRef: "Recorder B", location: "Kitchen" };
  const changed = doc(edited), cleared = doc({});
  for (const [mine, theirs] of [[changed, cleared], [cleared, changed]]) {
    const { merged } = mergeStates(base, mine, theirs);
    const file = buildSplitpageFile(exportDocumentOf(merged));
    const { notes, audioRef, location } = migrateRows(parseSplitpageFile(file)).brollShots[0];
    assert.deepEqual({ notes, audioRef, location }, edited);
  }
});
