import { test } from "node:test";
import assert from "node:assert/strict";
import { hasWriting, sameWriting, writingName } from "../../../src/application/recovery/kept-writing.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

const migrate = (raw: unknown) => migrateRows(raw, fakeMigration().ports);
const ROW = { id: "r1", visualText: "", audioText: "" };
const script = (row: Record<string, unknown> = {}, doc: Record<string, unknown> = {}) => migrate({ title: "Untitled Script", rows: [{ ...ROW, ...row }], ...doc });
const stored = (audioText: string) => ({ ...script(), rows: [{ ...ROW, audioText }] });
const PICTURE = { sha256: "a".repeat(64), mime: "image/png", width: 1, height: 1 };

test("a script is blank until a row, an archived beat, a comment, a person, a heading, a Production entry or the packaging holds something", () => {
  for (const blank of [script(), stored(" &nbsp;<br>"), script({}, { title: "A title alone" }), script({}, { targetSeconds: 120, wordsPerMinute: 140 }), migrate({ title: "", rows: [] })]) {
    assert.equal(hasWriting(blank), false);
  }
  for (const [what, written] of Object.entries({
    audio: script({ audioText: "Words" }), visual: script({ visualText: "Wide" }), picture: { ...script(), rows: [{ ...ROW, imageRef: PICTURE }] },
    archived: { ...script(), archivedBeats: [{ ...ROW, id: "r2", audioText: "Cut" }] },
    comment: script({}, { comments: [{ id: "c1", rowId: "r1", field: "audioText", body: "Tighter" }] }),
    person: script({}, { people: [{ id: "p1", name: "Ann" }] }),
    heading: { ...script(), sections: [{ id: "s1", title: "Intro" }] },
    production: { ...script(), productionTags: [{ cat: "prop", name: "Rope" }] },
    gear: { ...script(), productionTags: [{ cat: "gear", name: "Lens" }] },
    broll: { ...script(), brollShots: [{ id: "b1", name: "City", location: "Pier" }] },
    thumbnail: { ...script(), packaging: { thumbnails: [{ id: "k1", imageRef: PICTURE, name: "", note: "", layers: {} }], titles: [], pairs: [] } },
    packaging: { ...script(), packaging: { thumbnails: [], titles: [{ id: "pt1", text: "A title" }], pairs: [] } }
  })) assert.equal(hasWriting(written), true, what);
});

test("a script is named by its title, or by its first words when it has none", () => {
  assert.equal(writingName(script({ audioText: "Hello" }, { title: "Pilot" })), "Pilot");
  assert.equal(writingName(stored("Tom &amp; <em>Jerry</em>")), "Tom & Jerry");
  assert.equal(writingName(script({ visualText: "Wide shot" })), "Wide shot");
  assert.equal(writingName(script({ audioText: "One word after another until the notice would be too long to read" })), "One word after another until the notice …");
  assert.equal(writingName(script({ audioText: "Hello" }, { title: "The long story of how one recorder was rebuilt from parts" })), "The long story of how one recorder was r…");
  assert.equal(writingName(script()), "Untitled Script");
});

test("marks the app leaves behind are not writing; one letter, a title and a comment are", () => {
  const base = script({ audioText: "Words", updatedAt: "2026-01-01T00:00:00.000Z" });
  const marked = { ...migrate(JSON.parse(JSON.stringify(base))), docId: "d" + "9".repeat(32), rev: 4, lastEditedBy: "Someone", paragraphsDecided: true as const, personColors: { mara: "#112233" } };
  marked.rows = marked.rows.map((row) => ({ ...row, paragraphStart: true, updatedAt: "2026-02-02T00:00:00.000Z", updatedBy: "Someone" }));
  assert.equal(sameWriting(base, marked, migrate), true);
  assert.equal(sameWriting(base, script({ audioText: "Words." }), migrate), false);
  assert.equal(sameWriting(base, { ...base, title: "Pilot" }, migrate), false);
  assert.equal(sameWriting(base, script({ audioText: "Words" }, { comments: [{ id: "c1", rowId: "r1", field: "audioText", body: "Tighter" }] }), migrate), false);
  assert.equal(sameWriting(base, null, migrate), false);
});
