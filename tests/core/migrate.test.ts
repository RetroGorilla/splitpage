import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION, STATE_FIELDS } from "../../src/core/document/fields.ts";
import type { StateField } from "../../src/core/document/fields.ts";
import { deriveDocId, mediaCommentId } from "../../src/core/document/ids.ts";
import { storedImageHtml } from "../../src/core/document/text-policy.ts";
import { DEFAULT_WPM } from "../../src/core/document/timing.ts";
import { isDocumentObject, migrateDocument, migrateRows } from "../../src/core/migrate.ts";
import { T } from "./text/cells.ts";
import { fakeMigration, jsonCopy, pngDataUrl } from "./migrate-ports.ts";

type Doc = Record<string, unknown>;
type Item = Record<string, unknown>;

const MINTED_DOC_ID = "d" + "f".repeat(32);

test("#1049: missing scene ids reload identically without drawing editing ids", () => {
  const input = { schema: 2, docId: MINTED_DOC_ID, rows: [{ audioText: "one" }, { id: "!?", audioText: "two" }] };
  const f = fakeMigration();
  const first = migrateRows(jsonCopy(input), f.ports);
  const second = migrateRows(jsonCopy(input), f.ports);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(first.rows.map(r => r.id), ["r-load-f1731b809334dbc038c01b54-1", "r-load-f1731b809334dbc038c01b54-2"]);
  assert.deepEqual(f.ids.minted, []);
});

for (const text of ["Repeat.", ""]) {
  test("#1049 review: editing a twin cannot recycle either repaired scene id: " + JSON.stringify(text), () => {
    const source = { schema: 2, docId: MINTED_DOC_ID, rows: [{ audioText: text }, { audioText: text }] };
    const before = migrateRows(jsonCopy(source), fakeMigration().ports);
    source.rows[0] = { audioText: "Disk first." };
    const after = migrateRows(jsonCopy(source), fakeMigration().ports);
    assert.deepEqual(after.rows.map(row => row.audioText), ["Disk first.", text]);
    assert.ok(after.rows.every(row => !before.rows.some(old => old.id === row.id)));
    assert.equal(new Set(after.rows.map(row => row.id)).size, 2);
  });
}

test("#1049: missing ids skip section ids and normalized row ids on either side", () => {
  const id = "r-c28a57430b578cccb2ea23d7";
  const cases = [
    { rows: [{ audioText: "one" }, { id: id + "!", audioText: "held" }, { audioText: "one" }],
      expected: ["r-load-b5e9a2159136e1cdeecca1d5-1", id, "r-load-b5e9a2159136e1cdeecca1d5-2"] },
    { rows: [{ id: id + "!", audioText: "held" }, { audioText: "one" }, { audioText: "one" }],
      expected: [id, "r-load-dcef959eed89d3e0f767eec8-1", "r-load-dcef959eed89d3e0f767eec8-2"] }
  ];
  for (const { rows, expected } of cases) {
    const out = migrateRows({ schema: 2, rows, sections: [{ id: id + "-1", name: "Part", firstSceneId: id }] }, fakeMigration().ports);
    assert.deepEqual(out.rows.map(r => r.id), expected);
    const repaired = out.rows.filter(r => r.audioText === "one").map(r => r.id);
    assert.equal(new Set(repaired).size, 2);
    assert.ok(repaired.every(value => value !== id && value !== id + "-1"));
    assert.equal(new Set(out.rows.map(r => r.id)).size, 3);
    assert.deepEqual(out.sections, [{ id: id + "-1", name: "Part", firstSceneId: id }]);
  }
});

test("#1049: key ordering keeps source identity; insertion and reordering cannot recycle a repaired id", () => {
  const rows = [{ audioText: "one", visualText: "wide" }, { audioText: "two" }];
  const first = migrateRows({ schema: 2, rows: jsonCopy(rows) }, fakeMigration().ports);
  const equivalent = migrateRows({ rows: [{ visualText: "wide", audioText: "one" }, { audioText: "two" }], schema: 2 }, fakeMigration().ports);
  assert.deepEqual(equivalent.rows.map(r => r.id), first.rows.map(r => r.id));
  const second = migrateRows({ schema: 2, rows: [jsonCopy(rows[1]), { audioText: "inserted" }, { visualText: "wide", audioText: "one" }] }, fakeMigration().ports);
  assert.ok(second.rows.every(r => !first.rows.some(previous => previous.id === r.id)));
  assert.deepEqual(second.rows.map(r => r.audioText), ["two", "inserted", "one"]);
});

test("#1049: seeded mixed ids are unique, stable and a fixed point without consuming editing ids", () => {
  let seed = 1049;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let run = 0; run < 200; run++) {
    const rows = Array.from({ length: 20 }, () => ({ id: ["", "!?", "existing", "r-c28a57430b578cccb2ea23d7", "r-c28a57430b578cccb2ea23d7-1"][next() % 5], audioText: ["one", "two", ""][next() % 3] }));
    const raw = { schema: 2, docId: MINTED_DOC_ID, rows };
    const f = fakeMigration();
    const first = migrateRows(jsonCopy(raw), f.ports);
    assert.equal(new Set(first.rows.map(r => r.id)).size, rows.length, "seeded run " + run);
    assert.equal(JSON.stringify(migrateRows(jsonCopy(raw), f.ports)), JSON.stringify(first));
    assert.equal(JSON.stringify(migrateRows(jsonCopy(first), f.ports)), JSON.stringify(first));
    assert.deepEqual(first.rows.map(r => r.audioText), rows.map(r => r.audioText));
    assert.deepEqual(f.ids.minted, []);
  }
});

test("#1041: later duplicate rows get deterministic ids without taking an id elsewhere in the document", () => {
  const f = fakeMigration();
  const out = migrateRows({ schema: 2, rows: [
    { id: "a", audioText: "first" },
    { id: "a", audioText: "second" },
    { id: "a-1", audioText: "reserved" },
    { id: "a", audioText: "third" }
  ] }, f.ports);
  assert.deepEqual(out.rows.map(r => r.id), ["a", "a-2", "a-1", "a-3"]);
  assert.deepEqual(out.rows.map(r => r.audioText), ["first", "second", "reserved", "third"]);
  assert.deepEqual(f.ids.minted, []);
  assert.equal(JSON.stringify(migrateRows(jsonCopy(out), fakeMigration().ports)), JSON.stringify(out));
});

test("#1041: ids that collide after stripping keep the first row and all later content", () => {
  const f = fakeMigration();
  const out = migrateRows({ schema: 2, rows: [
    { id: "scene.1", visualText: "one" },
    { id: "scene 1", visualText: "two" },
    { id: "scene1", visualText: "three" },
    { id: "__proto__", visualText: "four" },
    { id: "__proto__", visualText: "five" }
  ] }, f.ports);
  assert.deepEqual(out.rows.map(r => r.id), ["scene1", "scene1-1", "scene1-2", "__proto__", "__proto__-1"]);
  assert.deepEqual(out.rows.map(r => r.visualText), ["one", "two", "three", "four", "five"]);
});

test("#1041: missing ids cannot take a later row's existing id or a previously derived id", () => {
  const f = fakeMigration();
  const id = "r-4f53cda18c2baa0c0354bb5f";
  const cases = [
    { rows: [{}, { id }, { id: "!?" }, { id: id + "-1" }], expected: ["r-load-f899655df7d4c8e67d1cc89c-1", id, "r-load-f899655df7d4c8e67d1cc89c-2", id + "-1"] },
    { rows: [{ id }, {}, { id: "!?" }, { id: id + "-1" }], expected: [id, "r-load-4b806be4d5009870a675ab7d-1", "r-load-4b806be4d5009870a675ab7d-2", id + "-1"] }
  ];
  for (const { rows, expected } of cases) {
    const out = migrateRows({ schema: 2, rows }, f.ports);
    assert.deepEqual(out.rows.map(r => r.id), expected);
    const repaired = out.rows.filter(r => r.id !== id && r.id !== id + "-1");
    assert.equal(repaired.length, 2);
    assert.ok(repaired.every(r => /^r-load-[0-9a-f]{24}-[0-9]+$/.test(r.id)));
    assert.ok(out.rows.some(r => r.id === id));
    assert.ok(out.rows.some(r => r.id === id + "-1"));
    assert.equal(new Set(out.rows.map(r => r.id)).size, 4);
  }
  assert.deepEqual(f.ids.minted, []);
});

test("#1041: a document with unique ids retains its exact bytes and consumes no ids", () => {
  const original = {
    schema: SCHEMA_VERSION, docId: MINTED_DOC_ID, title: "Unchanged", rows: [
      { id: "a", audioText: "one", visualText: "", status: "todo", imageRef: null, updatedAt: "", updatedBy: null },
      { id: "b", audioText: "two", visualText: "", status: "todo", imageRef: null, updatedAt: "", updatedBy: null }
    ], comments: [], people: [], productionTags: [], brollShots: [], wordsPerMinute: 150, rev: 0,
    sections: [{ id: "section", name: "Part", firstSceneId: "b" }]
  };
  const bytes = JSON.stringify(original);
  const f = fakeMigration();
  assert.equal(JSON.stringify(migrateRows(jsonCopy(original), f.ports)), bytes);
  assert.deepEqual(f.ids.minted, []);
});

test("#1049 review: a complete document with markup and matched b-roll never scans or allocates load ids", () => {
  const f = fakeMigration();
  f.ports.htmlIds = () => { throw new Error("Complete documents do not need a second HTML parse"); };
  const doc = migrateRows({ schema: 2, docId: MINTED_DOC_ID,
    rows: [{ id: "r1", visualText: "B-roll: Steam", audioText: '<span data-cmt="c1">Words</span>' }],
    comments: [{ id: "c1", rowId: "r1", anchorId: "c1", body: "Comment", replies: [{ id: "rp1", body: "Reply" }] }],
    brollShots: [{ id: "bs1", name: "Steam" }]
  }, f.ports);
  assert.deepEqual(doc.rows.map(r => r.id), ["r1"]);
  assert.deepEqual(doc.brollShots.map(b => b.id), ["bs1"]);
  assert.deepEqual(f.ids.minted, []);
});

function list(doc: Doc, key: string): Item[] {
  return doc[key] as Item[];
}

function tagged(cat: string, name: string) {
  return T(name, { tag: "t:" + cat + ":" + name });
}

test("a conflict card's picture, used nowhere else, is found in the same pass from an empty registry", () => {
  const f = fakeMigration();
  const url = pngDataUrl(640, 360, 1);
  const doc: Doc = { schema: 2, rows: [], comments: [{ id: "c1", kind: "conflict", field: "visualImage", rowId: "r1", body: '<img src="' + url + '">' }] };
  const out = migrateRows(doc, f.ports);
  const card = list(out, "comments")[0] as Item;
  const pending = f.images.pending();
  assert.equal(pending.length, 1);
  const ref = (pending[0] as { ref: { sha256: string } }).ref;
  assert.deepEqual(card.imageValue, ref);
  assert.equal(card.body, storedImageHtml(ref));
  const sha = ref.sha256.slice(0, 4);
  assert.ok(f.log.indexOf("fromDataUrl:" + sha) < f.log.indexOf("known:" + sha), "the body is sanitised before the card looks its picture up");
  assert.equal(f.log.includes("registry:" + sha), false, "the lookup is answered from the pending set");
});

test("a conflict card whose picture is in neither the pass nor the registry keeps a valid imageValue, else none", () => {
  const f = fakeMigration();
  const known = { sha256: "a".repeat(64), width: 3, height: 4, mime: "image/png" };
  const doc: Doc = {
    schema: 2, rows: [], comments: [
      { id: "c1", kind: "conflict", field: "visualImage", body: '<img class="comment-img" data-blob="' + "b".repeat(64) + '">', imageValue: known },
      { id: "c2", kind: "conflict", field: "visualImage", body: "", imageValue: { sha256: "nope" } },
      { id: "c3", kind: "anchor", field: "audioText", body: "x", imageValue: known }
    ]
  };
  const out = list(migrateRows(doc, f.ports), "comments");
  assert.deepEqual((out[0] as Item).imageValue, known);
  assert.equal((out[0] as Item).body, storedImageHtml(known));
  assert.equal((out[1] as Item).imageValue, null);
  assert.equal((out[1] as Item).body, "");
  assert.equal("imageValue" in (out[2] as Item), false);
});

test("a conflict card's body picture wins over a valid imageValue naming a different picture", () => {
  const f = fakeMigration();
  const other = { sha256: "b".repeat(64), width: 3, height: 4, mime: "image/png" };
  const url = pngDataUrl(640, 360, 7);
  const doc: Doc = {
    schema: 2, rows: [], comments: [
      { id: "c1", kind: "conflict", field: "visualImage", rowId: "r1", body: '<img src="' + url + '">', imageValue: other }
    ]
  };
  const card = list(migrateRows(doc, f.ports), "comments")[0] as Item;
  const pending = f.images.pending();
  assert.equal(pending.length, 1);
  const ref = (pending[0] as { ref: { sha256: string } }).ref;
  assert.notEqual(ref.sha256, other.sha256);
  assert.deepEqual(card.imageValue, ref, "imageValue is the body's picture, not the stored one");
  assert.equal(card.body, storedImageHtml(ref));
  assert.match(card.body as string, new RegExp('data-blob="' + ref.sha256 + '"'));
  assert.equal((card.body as string).includes(other.sha256), false);
});

test("the document is changed in place and returned, with existing keys where they were and new ones after", () => {
  const f = fakeMigration();
  const row: Item = { audioText: "a", id: "r1", lengthSeconds: -1, visualImage: "not a picture" };
  const doc: Doc = { wordsPerMinute: 200, title: "T", rows: [row], extra: 1 };
  const out = migrateRows(doc, f.ports);
  assert.equal(out, doc);
  assert.equal(list(out, "rows")[0], row);
  assert.deepEqual(Object.keys(out), ["wordsPerMinute", "title", "rows", "extra", "comments", "people", "productionTags", "brollShots", "rev", "docId", "schema"]);
  assert.deepEqual(Object.keys(row), ["audioText", "id", "status", "visualText", "imageRef", "updatedAt", "updatedBy"]);
});

test("hadTagRegistry is read before defaults fill the registry in, so a file saved before it derives the registry", () => {
  const before = fakeMigration();
  const cell = before.cell([T("pick up the "), tagged("prop", "Kettle")]);
  const derived = list(migrateRows({ schema: 2, rows: [{ id: "r1", audioText: cell }] }, before.ports), "productionTags");
  assert.deepEqual(derived.map((t) => Object.keys(t)), [["cat", "name", "status", "owner", "notes", "id"]]);

  for (const registry of [[], undefined]) {
    const after = fakeMigration();
    const cell2 = after.cell([T("pick up the "), tagged("prop", "Kettle")]);
    const kept = list(migrateRows({ schema: 2, rows: [{ id: "r1", audioText: cell2 }], productionTags: registry }, after.ports), "productionTags");
    assert.deepEqual(kept.map((t) => Object.keys(t)), [["cat", "name", "owner", "notes", "status", "id"]]);
    assert.deepEqual({ cat: kept[0]?.cat, name: kept[0]?.name }, { cat: "prop", name: "Kettle" });
  }
});

test("normalize: wordsPerMinute falls back to the default, personColors goes on null, targetSeconds goes on undefined", () => {
  const cases: [Doc, Doc][] = [
    [{ wordsPerMinute: "180.4", personColors: { Ann: "#80bdfb" }, targetSeconds: 90.4 }, { wordsPerMinute: 180, personColors: { Ann: "#80BDFB" }, targetSeconds: 90 }],
    [{ wordsPerMinute: "abc", personColors: { Bo: "red" }, targetSeconds: 0 }, { wordsPerMinute: DEFAULT_WPM }],
    [{ wordsPerMinute: 59, personColors: null, targetSeconds: "60" }, { wordsPerMinute: DEFAULT_WPM }],
    [{ wordsPerMinute: 399.6 }, { wordsPerMinute: 400 }],
    [{ wordsPerMinute: 400.4 }, { wordsPerMinute: DEFAULT_WPM }],
    [{}, { wordsPerMinute: DEFAULT_WPM }]
  ];
  for (const [input, want] of cases) {
    const out = migrateRows(Object.assign({ schema: 2, rows: [] }, input), fakeMigration().ports);
    const got: Doc = {};
    for (const k of ["wordsPerMinute", "personColors", "targetSeconds"]) if (k in out) got[k] = out[k];
    assert.deepEqual(got, want, JSON.stringify(input));
  }
  const kept = migrateRows({ personColors: { Ann: "#80bdfb" }, title: "x", targetSeconds: 30 }, fakeMigration().ports);
  assert.deepEqual(Object.keys(kept).slice(0, 3), ["personColors", "title", "targetSeconds"], "a normalised field keeps its place");
});

test("#2118: a document with no reading speed takes the handed-in one; a stored or rejected speed does not", () => {
  const ports = { ...fakeMigration().ports, readingSpeed: 180 };
  const cases: [Doc, number][] = [[{}, 180], [{ wordsPerMinute: 170 }, 170], [{ wordsPerMinute: "abc" }, DEFAULT_WPM], [{ wordsPerMinute: null }, DEFAULT_WPM]];
  for (const [input, want] of cases) {
    assert.equal(migrateRows({ schema: 2, rows: [], ...input }, ports).wordsPerMinute, want, JSON.stringify(input));
  }
  assert.equal(migrateRows({ schema: 2, rows: [] }, { ...ports, readingSpeed: undefined }).wordsPerMinute, DEFAULT_WPM);
  const raw = { schema: 2, title: "T", rows: [] };
  const opened = migrateDocument(jsonCopy(raw), { kind: "file", readingSpeed: 180 }, fakeMigration().ports);
  assert.equal(opened.wordsPerMinute, 180);
  assert.equal(opened.docId, migrateDocument(jsonCopy(raw), { kind: "file" }, fakeMigration().ports).docId, "the file's id does not depend on the speed");
  assert.equal(migrateDocument(jsonCopy({ ...raw, wordsPerMinute: 170 }), { kind: "file", readingSpeed: 180 }, fakeMigration().ports).wordsPerMinute, 170);
});

test("normalize comes from the table: it runs on a field the document holds, and undefined removes the field", () => {
  const seen: unknown[] = [];
  const probe: StateField = {
    key: "probe", def: () => 1, merge: "constant", undo: false,
    normalize: (v) => { seen.push(v); return typeof v === "number" ? v * 2 : undefined; }
  };
  const loose: StateField = { key: "loose", merge: "constant", undo: false, normalize: () => { throw new Error("called on an absent field"); } };
  const fields = [...STATE_FIELDS, probe, loose];
  assert.equal(migrateRows({}, fakeMigration(undefined, fields).ports).probe, 2);
  assert.equal(migrateRows({ probe: 3 }, fakeMigration(undefined, fields).ports).probe, 6);
  assert.equal("probe" in migrateRows({ probe: "x" }, fakeMigration(undefined, fields).ports), false);
  assert.deepEqual(seen, [1, 3, "x"]);
  assert.equal("probe" in migrateRows({}, fakeMigration().ports), false, "the default table is core's");
});

test("missing record ids are derived while a missing docId comes from the IdSource port", () => {
  const f = fakeMigration();
  const out = migrateRows({
    schema: 2,
    rows: [{}],
    comments: [{ field: "audioText", replies: [{}] }],
    people: [{ name: "Ann" }],
    brollShots: [{ name: "Shot" }]
  }, f.ports);
  assert.deepEqual(f.ids.minted, []);
  assert.deepEqual(out.rows.map(r => r.id), ["r-load-8630b67bd0701b98d5199a56-1"]);
  assert.deepEqual(out.people.map(p => p.id), ["p-load-8630b67bd0701b98d5199a56-1"]);
  assert.deepEqual(out.brollShots.map(b => b.id), ["bs-load-8630b67bd0701b98d5199a56-1"]);
  assert.equal(out.docId, MINTED_DOC_ID);
  const c = list(out, "comments")[0] as Item;
  assert.equal(c.id, "c-load-8630b67bd0701b98d5199a56-1");
  assert.equal(c.rowId, "r-orphan-load-8630b67bd0701b98d5199a56-1");
  assert.equal(c.anchorId, c.id);
  assert.deepEqual((c.replies as Item[]).map(r => r.id), ["rp-load-8630b67bd0701b98d5199a56-1"]);
  assert.equal(migrateRows({ docId: "d" + "1".repeat(32) }, fakeMigration().ports).docId, "d" + "1".repeat(32));
});

test("pictures and video cards leave a cell for comments, once, through the ports", () => {
  const f = fakeMigration();
  const url = pngDataUrl(20, 10, 2);
  const card = '<a class="video-embed-card" href="https://youtu.be/x">card</a>';
  const doc: Doc = { schema: 2, rows: [{ id: "r1", updatedAt: "2026-01-01T00:00:00.000Z", audioText: 'say <img src="' + url + '"> hi', visualText: "see " + card }] };
  const out = migrateRows(doc, f.ports);
  const row = list(out, "rows")[0] as Item;
  assert.equal(row.audioText, "say  hi");
  assert.equal(row.visualText, "see ");
  const ref = (f.images.pending()[0] as { ref: { sha256: string } }).ref;
  const comments = list(out, "comments");
  assert.deepEqual(comments.map((c) => c.id), [
    mediaCommentId("r1", "visualText", "video:https://youtu.be/x"),
    mediaCommentId("r1", "audioText", "img:" + ref.sha256)
  ]);
  assert.match(comments[0]?.body as string, /<br><a class="video-embed-card" href="https:\/\/youtu.be\/x">card<\/a>$/);
  assert.match(comments[1]?.body as string, new RegExp("<br>" + storedImageHtml(ref) + "$"));
  assert.ok(f.log.includes("videoCard"));
  const again = migrateRows(jsonCopy(out), fakeMigration().ports);
  assert.equal(list(again, "comments").length, 2, "a second pass adds nothing");
  doc.rows = [{ id: "r1", audioText: 'say <img src="' + url + '">' }];
  doc.comments = [{ id: comments[1]?.id, body: "kept" }];
  const held = list(migrateRows(doc, fakeMigration().ports), "comments");
  assert.deepEqual(held.map((c) => c.body), ["kept"], "a comment already holding that id keeps it");
});

test("a stored comment whose id only cleans to the media comment's id still holds it: no duplicate, and the id draws are pinned", () => {
  const url = pngDataUrl(20, 10, 2);
  const rows = (): Item[] => [{ id: "r1", audioText: 'say <img src="' + url + '">' }];
  const probe = fakeMigration();
  const mediaId = (list(migrateRows({ schema: 2, rows: rows() }, probe.ports), "comments")[0] as Item).id as string;
  assert.match(mediaId, /^cm[0-9a-f]{24}$/);
  assert.deepEqual(probe.ids.minted, []);

  const f = fakeMigration();
  const out = migrateRows({ schema: 2, rows: rows(), comments: [{ id: mediaId + "!", field: "audioText", body: "kept" }] }, f.ports);
  const comments = list(out, "comments");
  assert.deepEqual(comments.map((c) => [c.id, c.body]), [[mediaId, "kept"]], "the media comment is not added a second time");
  assert.deepEqual(f.ids.minted, [], "neither deduplication nor a missing rowId draws a random id");
});

test("a schema 1 document's scene text is Markdown, converted before it is sanitised", () => {
  const f = fakeMigration();
  const out = migrateRows({ schema: 1, rows: [{ id: "r1", audioText: "**bold** & *it*" }] }, f.ports);
  assert.equal((list(out, "rows")[0] as Item).audioText, "<strong>bold</strong> &amp; <em>it</em>");
  const now = migrateRows({ schema: 2, rows: [{ id: "r1", audioText: "**bold**" }] }, fakeMigration().ports);
  assert.equal((list(now, "rows")[0] as Item).audioText, "**bold**");
});

test("odd shapes: no document, lists that are not lists, and members that are not objects", () => {
  for (const input of [null, undefined, 5, "x"]) {
    const out = migrateRows(input, fakeMigration().ports);
    assert.equal(out.title, "Untitled Script");
    assert.deepEqual(out.rows, []);
    assert.equal(out.schema, SCHEMA_VERSION);
  }
  const out = migrateRows({
    rows: "nope", comments: [null, 1, { id: "c1", replies: [null, "r", { id: "rp1" }] }],
    people: [{ id: "p1", name: "  " }, 3], productionTags: [null, { cat: "nope", name: "X", status: "bad", owner: "p9" }],
    brollShots: [{ name: "" }, "s", { name: "Keep", status: "odd", reshoot: "true", origin: "elsewhere", owner: "p1" }]
  }, fakeMigration().ports);
  assert.deepEqual(out.rows, []);
  assert.deepEqual(list(out, "comments").map((c) => (c.replies as Item[]).map((r) => r.id)), [["rp1"]]);
  assert.deepEqual(out.people, []);
  assert.deepEqual(list(out, "productionTags").map((t) => [t.cat, t.name, t.status, t.owner]), [["prop", "X", "needed", ""]]);
  assert.deepEqual(list(out, "brollShots").map((b) => [b.name, b.status, b.reshoot, b.origin, b.owner]), [["Keep", "unshot", false, "script", ""]]);
});

test("migrateDocument: an embedded docId stays, a file derives one from its text, the server's comes from its id", () => {
  const embedded = "d" + "1".repeat(32);
  assert.equal(migrateDocument({ docId: embedded, rows: [] }, { kind: "file" }, fakeMigration().ports).docId, embedded);

  const raw = { title: "Saved", rows: [{ id: "r1", audioText: "x" }] };
  const seed = JSON.stringify(raw);
  assert.equal(migrateDocument(raw, { kind: "file" }, fakeMigration().ports).docId, deriveDocId("splitpage-file", seed));

  const fallback = "d" + "2".repeat(32);
  assert.equal(migrateDocument({ rows: [] }, { kind: "server", serverId: 42, fallbackId: fallback }, fakeMigration().ports).docId, fallback);
  assert.equal(migrateDocument({ rows: [] }, { kind: "server", serverId: 42, fallbackId: "bad" }, fakeMigration().ports).docId, deriveDocId("splitpage-server-doc", "42"));
  assert.equal(migrateDocument({ rows: [] }, { kind: "server" }, fakeMigration().ports).docId, MINTED_DOC_ID);
  assert.equal(migrateDocument({ rows: [] }, null, fakeMigration().ports).docId, MINTED_DOC_ID);
  assert.equal(migrateDocument({ rows: [] }, { kind: "fresh" }, fakeMigration().ports).docId, MINTED_DOC_ID);
});

function cutAt(cap: number): string {
  return "n".repeat(cap - 1) + " x";
}

function keptAt(cap: number): string {
  return "n".repeat(cap - 1);
}

const REF_A = { sha256: "a".repeat(64), width: 4, height: 4, mime: "image/png" };
const REF_B = { sha256: "b".repeat(64), width: 4, height: 4, mime: "image/png" };

function cappedDocument(f: ReturnType<typeof fakeMigration>, name: (cap: number) => string): Doc {
  return {
    schema: 2,
    rows: [{
      id: "r1", audioText: f.cell([T("the "), tagged("prop", name(80))]), updatedBy: name(80),
      imageRef: REF_A, imageName: name(200), imageLinks: [{ name: name(200) }],
      moreImages: [{ imageRef: REF_B, name: name(200), links: [{ name: name(200) }] }]
    }],
    comments: [{
      id: "c1", rowId: "r1", author: name(80), resolved: true, resolvedBy: name(80), assignee: name(80),
      replies: [{ id: "rp1", author: name(80) }]
    }],
    people: [{ id: "p1", name: name(60) }],
    productionTags: [{ cat: "location", name: name(80) }],
    brollShots: [{ id: "bs1", name: name(200), location: name(80), props: [name(80)] }]
  };
}

function cappedNames(out: Doc): Record<string, unknown> {
  const row = list(out, "rows")[0] as Item;
  const more = (row.moreImages as Item[])[0] as Item;
  const c = list(out, "comments")[0] as Item;
  const shot = list(out, "brollShots")[0] as Item;
  return {
    updatedBy: row.updatedBy, imageName: row.imageName, imageLink: (row.imageLinks as Item[])[0]?.name,
    moreName: more.name, moreLink: (more.links as Item[])[0]?.name,
    author: c.author, resolvedBy: c.resolvedBy, assignee: c.assignee, replyAuthor: (c.replies as Item[])[0]?.author,
    person: (list(out, "people")[0] as Item).name,
    tags: list(out, "productionTags").map((t) => t.name),
    shot: shot.name, location: shot.location, prop: (shot.props as Item[])[0]?.name
  };
}

function cappedWant(name: (cap: number) => string): Record<string, unknown> {
  return {
    updatedBy: name(80), imageName: name(200), imageLink: name(200), moreName: name(200), moreLink: name(200),
    author: name(80), resolvedBy: name(80), assignee: name(80), replyAuthor: name(80),
    person: name(60), tags: [name(80), name(80)], shot: name(200), location: name(80), prop: name(80)
  };
}

test("a name cut at its cap loses the space the cut leaves it ending in, so migrating it again keeps it (#406)", () => {
  const f = fakeMigration();
  const once = migrateRows(cappedDocument(f, cutAt), f.ports);
  assert.deepEqual(cappedNames(once), cappedWant(keptAt));
  const again = fakeMigration();
  cappedDocument(again, cutAt);
  const text = JSON.stringify(once);
  assert.equal(JSON.stringify(migrateRows(jsonCopy(once), again.ports)), text);
});

test("a name is still trimmed before it is cut, so leading spaces don't count toward the cap (#406)", () => {
  const f = fakeMigration();
  const full = (cap: number): string => "n".repeat(cap);
  const out = migrateRows(cappedDocument(f, (cap) => "  " + full(cap) + " tail"), f.ports);
  assert.deepEqual(cappedNames(out), cappedWant(full));
});

test("a name is cut by code point, so an emoji across the cap stays whole, and migrating it again keeps it (#344)", () => {
  const grin = "\u{1F600}";
  const across = (cap: number): string => "a".repeat(cap - 1) + grin + " tail";
  const whole = (cap: number): string => "a".repeat(cap - 1) + grin;
  const f = fakeMigration();
  const once = migrateRows(cappedDocument(f, across), f.ports);
  assert.deepEqual(cappedNames(once), cappedWant(whole));
  const again = fakeMigration();
  cappedDocument(again, across);
  const text = JSON.stringify(once);
  assert.equal(JSON.stringify(migrateRows(jsonCopy(once), again.ports)), text);
});

test("a name left with half an emoji by an earlier cut loses the half (#344)", () => {
  const half = (cap: number): string => "a".repeat(cap - 1) + "\uD83D";
  const f = fakeMigration();
  const out = migrateRows(cappedDocument(f, half), f.ports);
  assert.deepEqual(cappedNames(out), cappedWant((cap) => "a".repeat(cap - 1)));
});

function namesOf(out: Doc, key: string): unknown[] {
  return list(out, key).map((it) => it.name);
}

function healOnce(doc: Doc): Doc {
  const f = fakeMigration();
  const out = migrateRows(doc, f.ports);
  const again = fakeMigration();
  assert.equal(JSON.stringify(migrateRows(jsonCopy(out), again.ports)), JSON.stringify(out), "a fixed point");
  return out;
}

test("a name made only of half an emoji keeps its record, stored as it was (#344)", () => {
  const out = healOnce({
    schema: 2, rows: [], comments: [],
    people: [{ id: "p1", name: "\uD83D" }, { id: "p2", name: " \uDE00 \uD83D " }],
    productionTags: [{ cat: "prop", name: "\uD83D", notes: "keep me" }],
    brollShots: [{ id: "bs1", name: "\uDE00", notes: "keep me", props: ["\uD83D", "mug"] }],
    personColors: { "\uD83D": "#80BDFB" }
  });
  assert.deepEqual(namesOf(out, "people"), ["\uD83D", "\uDE00 \uD83D"]);
  assert.deepEqual(list(out, "productionTags").map((t) => [t.name, t.notes]), [["\uD83D", "keep me"]]);
  assert.deepEqual(list(out, "brollShots").map((b) => [b.name, b.notes]), [["\uDE00", "keep me"]]);
  assert.deepEqual(((list(out, "brollShots")[0] as Item).props as Item[]).map((p) => p.name), ["\uD83D", "mug"]);
  assert.deepEqual(out.personColors, { "\uD83D": "#80BDFB" });
});

test("a name that would heal into another name of its kind keeps its record, stored as it was (#344)", () => {
  const out = healOnce({
    schema: 2, rows: [], comments: [],
    people: [{ id: "p1", name: "Ann\uD83D" }, { id: "p2", name: "Ann" }, { id: "p3", name: "Bo \uD83D" }, { id: "p4", name: "bo" }],
    productionTags: [
      { cat: "prop", name: "Mug\uD83D", notes: "first" }, { cat: "prop", name: "mug", notes: "second" },
      { cat: "prop", name: "cup\uD83D" }, { cat: "prop", name: "cup\uDE00" }, { cat: "location", name: "Mug\uD83D" }
    ],
    brollShots: [
      { id: "bs1", name: "Wide \uD83D", props: ["Pan\uD83D", "pan", "pot\uD83D"] }, { id: "bs2", name: "wide" }
    ],
    personColors: { "Ann\uD83D": "#80BDFB", "ann": "#F9B64F" }
  });
  assert.deepEqual(namesOf(out, "people"), ["Ann\uD83D", "Ann", "Bo \uD83D", "bo"]);
  assert.deepEqual(list(out, "productionTags").map((t) => [t.cat, t.name, t.notes]), [
    ["prop", "Mug\uD83D", "first"], ["prop", "mug", "second"], ["prop", "cup", ""], ["prop", "cup\uDE00", ""], ["location", "Mug", ""]
  ]);
  assert.deepEqual(namesOf(out, "brollShots"), ["Wide \uD83D", "wide"]);
  assert.deepEqual(((list(out, "brollShots")[0] as Item).props as Item[]).map((p) => p.name), ["Pan\uD83D", "pan", "pot"]);
  assert.deepEqual(out.personColors, { "Ann\uD83D": "#80BDFB", "ann": "#F9B64F" });
});

test("only a plain object is a document: an array, null and every primitive are refused like no document (#407)", () => {
  for (const raw of [[], [{ id: "r1", audioText: "x" }], null, undefined, 0, 1, "doc", true, false]) {
    assert.equal(isDocumentObject(raw), false, JSON.stringify(raw));
  }
  assert.equal(isDocumentObject({}), true);
  assert.equal(isDocumentObject({ rows: [] }), true);
  assert.equal(isDocumentObject(JSON.parse('{"__proto__":[]}')), true);
  const top = migrateRows([{ id: "r1", audioText: "x" }], fakeMigration().ports);
  assert.deepEqual([Array.isArray(top), top.title, top.rows], [false, "Untitled Script", []], "migrateRows itself stays total; the entries refuse before they call it");
});

test("an array is no object: an array in a list is dropped (#407)", () => {
  const out = migrateRows({
    rows: [[], { id: "r1" }],
    comments: [["c0"], { id: "c1", rowId: "r1", replies: [[], { id: "rp1" }] }],
    people: [["Ann"], { id: "p1", name: "Ann" }],
    productionTags: [[], { cat: "prop", name: "Kettle" }],
    brollShots: [["Shot"], { id: "bs1", name: "Shot" }]
  }, fakeMigration().ports);
  assert.deepEqual(list(out, "rows").map((r) => r.id), ["r1"]);
  assert.deepEqual(list(out, "comments").map((c) => [c.id, (c.replies as Item[]).map((r) => r.id)]), [["c1", ["rp1"]]]);
  assert.deepEqual(list(out, "people").map((p) => p.id), ["p1"]);
  assert.deepEqual(list(out, "productionTags").map((t) => t.name), ["Kettle"]);
  assert.deepEqual(list(out, "brollShots").map((b) => b.id), ["bs1"]);
});

test("a value whose toString or valueOf is not a function is no text: it migrates as empty text and nothing throws (#408)", () => {
  const raw: unknown = JSON.parse('{"schema":2,"title":{"toString":1},"rows":[{"id":{"toString":"r1"},"updatedBy":{"valueOf":null,"toString":null},' +
    '"audioText":{"toString":1},"visualText":{"valueOf":null,"toString":null}}],' +
    '"comments":[{"id":"c1","rowId":{"valueOf":null,"toString":null},"author":{"toString":1},"quotedText":{"toString":1},"body":{"toString":1},' +
    '"replies":[{"id":{"toString":1},"author":{"toString":1},"body":{"toString":1}}]}],"people":[{"id":"p1","name":{"toString":1}},{"id":{"toString":1},"name":"Ann"}],' +
    '"productionTags":[{"cat":"prop","name":"Kettle","notes":{"toString":1},"owner":{"toString":1},"id":{"toString":1}}],' +
    '"brollShots":[{"id":"bs1","name":"Shot","location":{"toString":1},"owner":{"valueOf":null,"toString":null}}],"wordsPerMinute":{"toString":1}}');
  const f = fakeMigration();
  const out = migrateRows(raw, f.ports);
  const row = list(out, "rows")[0] as Item;
  const c = list(out, "comments")[0] as Item;
  assert.equal(out.title, "");
  assert.equal(row.id, "r-load-7ba5b72854bd6cada1854e32-1");
  assert.deepEqual([row.updatedBy, row.audioText, row.visualText], ["Anonymous", "", ""]);
  assert.deepEqual([c.rowId, c.author, c.quotedText, c.body], ["r-orphan-load-7ba5b72854bd6cada1854e32-1", "Anonymous", "", ""]);
  assert.deepEqual((c.replies as Item[]).map((r) => [r.id, r.author, r.body]), [["rp-load-7ba5b72854bd6cada1854e32-1", "Anonymous", ""]]);
  assert.deepEqual(list(out, "people").map((p) => [p.id, p.name]), [["p-load-7ba5b72854bd6cada1854e32-1", "Ann"]]);
  const tag = list(out, "productionTags")[0] as Item;
  assert.deepEqual([tag.notes, tag.owner], ["", ""]);
  assert.match(tag.id as string, /^t_[0-9a-z]+$/);
  const shot = list(out, "brollShots")[0] as Item;
  assert.deepEqual([shot.location, shot.owner], ["", ""]);
  assert.equal(out.wordsPerMinute, DEFAULT_WPM);
});

test("a comment's and a reply's createdAt that is not a string becomes null, and updatedAt follows it (#409)", () => {
  const out = migrateRows({
    comments: [
      { id: "c1", rowId: "r1", createdAt: 5, updatedAt: { toString: 1 }, replies: [
        { id: "rp1", createdAt: "2026-10-07T09:00:00.000Z" }, { id: "rp2", createdAt: 5 }, { id: "rp3", createdAt: [] }, { id: "rp4" }, { id: "rp5", createdAt: null }
      ] },
      { id: "c2", rowId: "r1", createdAt: "2026-10-07T09:00:00.000Z", updatedAt: 7 },
      { id: "c3", rowId: "r1", createdAt: "2026-10-07T09:00:00.000Z", updatedAt: "2026-10-08T09:00:00.000Z" }
    ]
  }, fakeMigration().ports);
  const comments = list(out, "comments");
  assert.deepEqual(comments.map((c) => [c.createdAt, c.updatedAt]), [
    [null, null], ["2026-10-07T09:00:00.000Z", "2026-10-07T09:00:00.000Z"], ["2026-10-07T09:00:00.000Z", "2026-10-08T09:00:00.000Z"]
  ]);
  const replies = (comments[0] as Item).replies as Item[];
  assert.deepEqual(replies.map((r) => r.createdAt), ["2026-10-07T09:00:00.000Z", null, null, undefined, null]);
  assert.equal("createdAt" in (replies[3] as Item), false, "a reply with no createdAt gets none");
});

test("a rev that is not a finite number becomes 0 (#412)", () => {
  for (const rev of [NaN, Infinity, -Infinity, "7", null, { valueOf: 7 }]) {
    assert.equal(migrateRows({ rev: rev }, fakeMigration().ports).rev, 0, String(rev));
  }
  assert.equal(migrateRows({ rev: 7 }, fakeMigration().ports).rev, 7);
});

test("a migrated document is a fixed point: migrating it again changes nothing", () => {
  const f = fakeMigration();
  const cell = f.cell([T("a "), tagged("location", "Roof")]);
  const once = migrateRows({
    schema: 2, title: "<b>T</b>", rows: [{ audioText: cell, visualImage: pngDataUrl(4, 4, 3) }],
    comments: [{ body: '<img src="' + pngDataUrl(5, 5, 4) + '">', kind: "conflict", field: "visualImage", resolved: true, resolvedBy: "Ann" }],
    people: [{ name: "Ann" }], brollShots: [{ name: "S", props: ["Kettle"] }], personColors: { Ann: "#80BDFB" }, targetSeconds: 60
  }, f.ports);
  const text = JSON.stringify(once);
  const again = fakeMigration();
  again.cell([T("a "), tagged("location", "Roof")]);
  assert.equal(JSON.stringify(migrateRows(jsonCopy(once), again.ports)), text);
});

test("6.5: entry gives each named b-roll line a record, renames the one a line matches, and makes none for a bare line (#325 H)", () => {
  const f = fakeMigration();
  const out = migrateRows({
    schema: 2,
    rows: [
      { id: "r1", visualText: "B-roll: Steam", audioText: f.cell([T("Say <b>now</b>")]) },
      { id: "r2", visualText: "B-roll:", audioText: "One." },
      { id: "r3", visualText: "B-roll: The Pour", audioText: "" }
    ],
    brollShots: [{ id: "b_pour", name: "the pour" }]
  }, f.ports);
  assert.deepEqual(list(out, "brollShots").map((b) => [b.id, b.name, b.audioRef]), [
    ["b_pour", "The Pour", ""],
    ["bs-load-9d53cdf8722df9cd3d08796e-1", "Steam", "Say now"]
  ]);
  assert.deepEqual(f.ids.minted, []);
  const again = migrateRows(jsonCopy(out), fakeMigration().ports);
  assert.deepEqual(again.brollShots, out.brollShots, "entering it again changes nothing");
});
