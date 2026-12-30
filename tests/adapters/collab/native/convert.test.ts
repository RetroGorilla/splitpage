import assert from "node:assert/strict";
import { after, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import type { DocumentShape, ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { nativeInitialRank } from "../../../../src/adapters/collab/native/convert.ts";
import { nativeBlockOf } from "../../../../src/adapters/collab/native/inline.ts";
import type { NativeDeltaItem } from "../../../../src/adapters/collab/native/inline.ts";
import { nativeSegmentSpans } from "../../../../src/adapters/collab/native/reader.ts";
import { changeNativeRegistry } from "../../../../src/adapters/collab/native/registry-commands.ts";
import { mergeProductionTags } from "../../../../src/core/merge/lists.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { cells, convertedScript, fixture, fixtures, freshlyShown, joinedScript, shown } from "./helpers.ts";

after(() => { dom.window.close(); });

function readBack(document: ValidatedDocument): ValidatedDocument {
  const script = convertedScript(document), late = joinedScript(script, 2);
  assert.deepEqual(shown(late), shown(script));
  assert.deepEqual(freshlyShown(late), shown(script));
  assert.deepEqual([late.reader.unplaced(), late.reader.problems()], [[], []]);
  return migrateRows(structuredClone(late.reader.document()));
}

const escapedAttributes: Record<string, readonly (readonly [string, string, string])[]> = {
  "attribute-cases.splitpage": [
    ["less", 'data-tag-name="A < B"', 'data-tag-name="A &lt; B"'],
    ["href", 'href="https://example.com/?q=<>', 'href="https://example.com/?q=&lt;&gt;']
  ],
  "quoted-tag.splitpage": [["quote-row", 'data-tag-name="A > B"', 'data-tag-name="A &gt; B"']],
  "quoted-who.splitpage": [["quote-row", 'data-who="Mira > Nia"', 'data-who="Mira &gt; Nia"']]
};

const knownDifferences: Record<string, string> = {
  ...Object.fromEntries(Object.keys(escapedAttributes).map(name => [
    name, "the shared projection writes newly serialized attributes with escaped angle brackets"
  ])),
  "merge-text-unicode-and-atoms.json/inputs/base": "the rich-text reader removes the stored U+200B in visual text",
  "merge-text-unicode-and-atoms.json/inputs/mine": "the rich-text reader removes the stored U+200B in visual text",
  "merge-text-unicode-and-atoms.json/inputs/theirs": "the rich-text reader removes the stored U+200B in visual text",
  "migrate-golden.json/scenarios/media in cells/output": "the rich-text reader settles the mid-line audio-cue span",
  "supplement.splitpage": "a link's local location is not shared"
};

function expectedOf(name: string, source: DocumentShape): DocumentShape {
  const expected = structuredClone(source);
  for (const [id, before, after] of escapedAttributes[name] ?? []) {
    const row = expected.rows.find(row => row.id === id);
    assert.ok(row && typeof row.visualText === "string" && row.visualText.includes(before), id);
    row.visualText = row.visualText.replace(before, after);
  }
  if (name.startsWith("merge-text-unicode-and-atoms.json/")) {
    const row = expected.rows[3]; assert.ok(row && typeof row.visualText === "string");
    row.visualText = row.visualText.replace(/\u200b/g, "");
  }
  if (name === "migrate-golden.json/scenarios/media in cells/output") {
    const row = expected.rows[1]; assert.ok(row && typeof row.audioText === "string");
    row.audioText = row.audioText.replace('<span class="audio-cue">SFX: ', "SFX: ").replace("Thunder</span></span>", "Thunder</span>");
  }
  if (name === "supplement.splitpage") {
    const links = expected.rows[0]?.imageLinks as { location?: { kind?: unknown } }[];
    assert.deepEqual(links.map(link => link.location?.kind), ["path", "bundled"]);
    for (const link of links) delete link.location;
  }
  return expected;
}

test("conversion round trip: all 303 real-shaped fixtures read back, eight known differences", () => {
  let differing = 0;
  assert.equal(fixtures.length, 303);
  for (const item of fixtures) {
    const source = migrateRows(structuredClone(item.document)), read = readBack(source);
    assert.deepEqual(read, expectedOf(item.name, source), item.name);
    try { assert.deepEqual(read, source); } catch {
      assert.ok(Object.hasOwn(knownDifferences, item.name), item.name + " differs without a declared reason");
      differing++;
    }
  }
  assert.equal(differing, Object.keys(knownDifferences).length);
});

function withHeadings(document: DocumentShape, at: readonly number[]): ValidatedDocument {
  const sections = at.map((index, number) => ({ id: "sec-" + number, name: `Part ${number + 1} — “${["Open", "Middle", "Turn", "Close", "Coda"][number % 5]}”`, firstSceneId: document.rows[index]?.id }));
  return migrateRows({ ...structuredClone(document), sections });
}

function segmentItems(script: NativeScript, key: string): NativeDeltaItem[] {
  const text = script.roots.segments.get(key)?.get("text");
  assert.ok(text instanceof Y.Text, key);
  return text.toDelta() as NativeDeltaItem[];
}

test("conversion writes heading names into name cells, never into segment text", () => {
  const demo = fixture("src/starters/long-demo.json");
  const source = withHeadings(demo, [0, 4, 11, 29]), script = convertedScript(source), late = joinedScript(script, 2);
  const sections = source.sections as { id: string; name: string }[];
  assert.equal(sections.length, 4);
  for (const section of sections) {
    assert.equal(late.roots.names.get(section.id)?.toString(), section.name);
    for (const key of late.roots.order.toArray()) {
      const text = segmentItems(late, key).map(item => typeof item.insert === "string" ? item.insert : "").join("");
      assert.ok(!text.includes(section.name), `${section.name} in ${key}`);
    }
  }
  const outline = late.reader.outline().map(entry => entry.kind === "heading" ? "# " + entry.name : entry.id);
  const expected = demo.rows.flatMap((row, index) => [...[0, 4, 11, 29].includes(index) ? ["# " + sections[[0, 4, 11, 29].indexOf(index)]?.name] : [], row.id]);
  assert.deepEqual(outline, expected);
  const read = migrateRows(structuredClone(late.reader.document()));
  assert.deepEqual(read.sections, source.sections);
  assert.deepEqual(read.rows, source.rows);
});

test("conversion lays segments at each heading and after 30 beats, keyed by their head", () => {
  const demo = fixture("src/starters/long-demo.json"), rows = Array.from({ length: 3 }, (_, copy) => demo.rows.map(row => ({ ...row, id: row.id + "-" + copy }))).flat();
  const source = withHeadings({ ...demo, rows }, [0, 40]), script = convertedScript(source);
  const heads = script.roots.order.toArray();
  assert.deepEqual(heads, ["h:sec-0", "b:" + rows[30]?.id, "h:sec-1", "b:" + rows[70]?.id]);
  for (const key of heads) assert.equal(nativeBlockOf(script.roots.segments.get(key)?.get("head")), key);
  const first = segmentItems(script, "h:sec-0");
  assert.equal(nativeBlockOf(first[0]?.insert), "b:" + rows[0]?.id);
  assert.equal(first.filter(item => nativeBlockOf(item.insert)?.startsWith("b:")).length, 30);
  assert.deepEqual(migrateRows(structuredClone(script.reader.document())).rows, source.rows);
});

test("empty beats convert, read back and keep their place", () => {
  const demo = fixture("src/starters/to-camera.json");
  const source = migrateRows({ ...structuredClone(demo), rows: demo.rows.map((row, index) => index % 2 ? { ...row, audioText: "", visualText: "" } : row) });
  const read = readBack(source);
  assert.deepEqual(read.rows, source.rows);
  assert.ok(read.rows.some(row => row.audioText === "" && row.visualText === ""));
});

test("conversion keeps a tag's path and its alternatives and omits absent or empty paths", () => {
  const source = migrateRows({ productionTags: [
    { id: "t_matte", cat: "vfx", name: "Matte", path: "post/matte.exr", unmergedEdits: [{ field: "path", value: "post/alt.exr" }] },
    { id: "t_rain", cat: "sound", name: "Rain" },
    { id: "t_wind", cat: "sound", name: "Wind" }
  ] });
  const expected = structuredClone(source.productionTags);
  const wind = source.productionTags[2];
  assert.ok(wind);
  wind.path = "";
  const script = convertedScript(source), late = joinedScript(script, 2);
  try {
    for (const copy of [script, late]) assert.deepEqual(copy.reader.document().productionTags, expected);
  } finally {
    late.doc.destroy();
    script.doc.destroy();
  }
});

test("a tag folded by a file merge keeps its unmerged values in a shared script, and setting a field resolves them (#2329)", () => {
  const cup = (id: string, notes: string, owner: string, status: string) => ({ id, cat: "prop", name: "Cup", notes, owner, status });
  const source = migrateRows({ people: [{ id: "p1", name: "Sam" }, { id: "p2", name: "Ada" }],
    productionTags: mergeProductionTags([], [cup("t_mine", "Mine", "p1", "sourcing")], [cup("t_file", "Theirs", "p2", "have")]) });
  const expected = [{ ...cup("t_file", "Theirs", "p2", "have"), unmergedEdits: [
    { field: "notes", value: "Mine" }, { field: "owner", value: "p1" }, { field: "status", value: "sourcing" }] }];
  assert.deepEqual(source.productionTags, expected);
  const script = convertedScript(source), late = joinedScript(script, 2);
  try {
    for (const copy of [script, late]) assert.deepEqual(copy.reader.document().productionTags, expected);
    const use = (fields: Record<string, unknown>) =>
      assert.equal(changeNativeRegistry(late, { kind: "set", collection: "tags", ids: ["t_file"], fields }).kind, "written");
    use({ notes: "Mine" });
    assert.deepEqual(late.reader.document().productionTags[0]?.unmergedEdits, expected[0]?.unmergedEdits.slice(1));
    use({ owner: "p1", status: "sourcing" });
    assert.deepEqual(late.reader.document().productionTags, [cup("t_file", "Mine", "p1", "sourcing")]);
  } finally {
    late.doc.destroy();
    script.doc.destroy();
  }
});

test("finding 10: a link's local location is kept out of the shared state, and the rest of each link is kept exactly", () => {
  const links = [
    { name: "take.mp4", size: 42, location: { kind: "path", path: "shoot/take.mp4" }, poster: true },
    { name: "notes.pdf", size: 123, location: { kind: "bundled", name: "notes.pdf" } }
  ];
  const source = migrateRows({ schema: 2, title: "T", docId: "d", rev: 0, rows: [{ id: "R1", audioText: "a", visualText: "" }], comments: [], people: [], productionTags: [], brollShots: [] });
  Object.assign(source.rows[0] as object, { imageLinks: structuredClone(links) });
  const script = convertedScript(source);
  const stored = script.roots.beats.get("R1")?.get("gallery");
  assert.equal(typeof stored, "string");
  assert.doesNotMatch(String(stored), /"location"/);
  for (const copy of [script, joinedScript(script, 2)]) {
    assert.deepEqual(copy.reader.document().rows[0]?.imageLinks, [{ name: "take.mp4", size: 42, poster: true }, { name: "notes.pdf", size: 123 }]);
  }
});

function base(extra: Record<string, unknown> = {}, rows: Record<string, unknown>[] = [{ id: "R1", audioText: "a", visualText: "" }]): ValidatedDocument {
  return migrateRows({ schema: 2, title: "T", docId: "d", rev: 0, rows, comments: [], people: [], productionTags: [], brollShots: [], ...extra });
}

test("finding 2: extension values keep every key on every copy, adapter fields cannot collide with file fields", () => {
  const payloads = [JSON.parse('{"__proto__":{"payload":42}}') as unknown, { constructor: 42 }, { toString: "x", hasOwnProperty: 1 }];
  const people = [
    { id: "p1", name: "One", payload: payloads[0] }, { id: "p2", name: "Two", payload: payloads[1], rank: "mine", extra: "opaque" },
    { id: "__proto__", name: "Three", payload: payloads[2], commentId: "x" }
  ];
  const source = base({ people }, [{ id: "R1", audioText: "a", visualText: "", rank: "row rank", extra: "row extra", joined: { into: "R0", glue: " " }, nested: { constructor: 1 } }]);
  const script = convertedScript(source), late = joinedScript(script, 2);
  for (const copy of [script, late]) {
    const read = copy.reader.document();
    assert.deepEqual(read.people, source.people);
    assert.deepEqual(Object.keys(read.people[0]?.payload as object), ["__proto__"]);
    assert.deepEqual(read.rows[0], { ...source.rows[0], audioText: "a" });
    assert.deepEqual(copy.reader.problems(), []);
  }
  assert.equal(script.roots.beats.get("R1")?.get("joined"), undefined);
  assert.deepEqual(script.roots.beats.get("R1")?.toJSON(), {
    rank: "00000WV", status: '"todo"', gallery: '{"imageRef":null}', 'f:"extra"': '"row extra"', 'f:"nested"': '{"constructor":1}',
    'f:"rank"': '"row rank"', 'f:"joined"': '{"into":"R0","glue":" "}'
  });
});

test("conversion omits undefined gallery members and a gallery with no members", () => {
  const source = base({}, [{ id: "R1", audioText: "" }, { id: "R2", audioText: "" }]);
  Object.assign(source.rows[0] ?? {}, { imageName: undefined });
  Reflect.deleteProperty(source.rows[1] ?? {}, "imageRef");
  Object.assign(source.rows[1] ?? {}, { imageName: undefined });
  const script = convertedScript(source);
  assert.equal(script.roots.beats.get("R1")?.get("gallery"), '{"imageRef":null}');
  assert.equal(script.roots.beats.get("R2")?.has("gallery"), false);
  script.doc.destroy();
});

test("beat extras serialize in raw name order, omitting an own undefined field", () => {
  const source = base({}, [{ id: "R1", audioText: "a", visualText: "", ["\u0000"]: "null byte", ['"']: "quote" }]);
  const row = source.rows[0];
  assert.ok(row);
  source.rows[0] = { id: row.id, status: row.status, ["\u0000"]: row["\u0000"], ['"']: row['"'], imageRef: row.imageRef,
    updatedAt: row.updatedAt, updatedBy: row.updatedBy, visualText: row.visualText, audioText: row.audioText, absent: undefined };
  const script = convertedScript(source);
  try {
    assert.equal(JSON.stringify(script.reader.document().rows[0]), JSON.stringify(source.rows[0]));
    assert.equal(script.roots.beats.get("R1")?.has('f:"absent"'), false);
    assert.equal(Object.hasOwn(script.reader.document().rows[0] ?? {}, "absent"), false);
  } finally { script.doc.destroy(); }
});

test("conversion and document projection preserve a wide beat record", () => {
  const source = base(), row = source.rows[0];
  assert.ok(row);
  const fields = Object.fromEntries(Array.from({ length: 140_001 }, (_, index) => ["k" + index, index]));
  Object.assign(row, fields);
  const script = convertedScript(source);
  try {
    // why: a failing deepEqual on this many fields builds a difference report that needs over 100 GB of memory
    assert.ok(isDeepStrictEqual(script.reader.document().rows[0], row));
  } finally { script.doc.destroy(); }
});

const TAG_ANCHOR = (name: string): string => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="${name}" contenteditable="false">`;
const TAGS = [{ id: "t:prop:zebra", cat: "prop", name: "zebra" }, { id: "t:prop:apple", cat: "prop", name: "apple" }];

test("finding 3: nested production tags keep their nesting and their application boundaries", () => {
  const zebra = TAG_ANCHOR("zebra"), apple = TAG_ANCHOR("apple");
  for (const html of [
    zebra + apple + "a</span></span>",
    apple + zebra + "a</span></span>",
    zebra + apple + "a</span></span>" + apple + "b</span>" + zebra + apple + "c</span></span>",
    zebra + "x" + apple + "a</span>y</span>" + apple + "b</span>",
    zebra + apple + "ab</span>c</span>"
  ]) {
    const source = base({ productionTags: TAGS }, [{ id: "R1", audioText: html, visualText: html }]);
    const script = convertedScript(source), late = joinedScript(script, 2);
    for (const copy of [script, late]) {
      const row = copy.reader.row("R1");
      assert.deepEqual(row?.narration, cells(html), html);
      assert.deepEqual(row?.visual, cells(html), html);
    }
  }
});

test("round 3, fix 1: a tag nested inside itself converts and reads as one level, also on a late joiner", () => {
  const ring = TAG_ANCHOR("ring"), html = ring + "x" + ring + "a</span>y</span>";
  const source = base({ productionTags: [{ id: "t:prop:ring", cat: "prop", name: "ring" }] }, [{ id: "R1", audioText: html, visualText: html }]);
  const script = convertedScript(source), late = joinedScript(script, 2), expected = cells(ring + "xay</span>");
  for (const copy of [script, late]) {
    assert.deepEqual([copy.reader.row("R1")?.narration, copy.reader.row("R1")?.visual], [expected, expected]);
    assert.deepEqual([copy.reader.unplaced(), copy.reader.problems()], [[], []]);
  }
});

function tagKeysPerUnit(items: readonly NativeDeltaItem[]): string[][] {
  return items.flatMap(item => {
    const keys = Object.keys(item.attributes ?? {}).filter(key => key.startsWith("t:")).sort();
    return typeof item.insert === "string" ? Array.from(item.insert, () => keys) : [keys];
  });
}

test("closing round, item 1: a tag repeated inside itself keeps its own application, apart from the one that follows", () => {
  const ring = TAG_ANCHOR("ring"), html = ring + ring + "x</span></span>" + ring + "y</span>";
  const source = base({ productionTags: [{ id: "t:prop:ring", cat: "prop", name: "ring" }] }, [{ id: "R1", audioText: html, visualText: html }]);
  const script = convertedScript(source);
  for (const copy of [script, joinedScript(script, 2)]) {
    const visual = copy.roots.visuals.get("R1"), narration = nativeSegmentSpans(copy.roots.segments.get("b:R1"))?.[0]?.items ?? [];
    for (const keys of [tagKeysPerUnit(narration), tagKeysPerUnit((visual?.toDelta() ?? []) as NativeDeltaItem[])]) {
      assert.equal(keys.length, 2);
      assert.ok(keys[0]?.length === 1 && keys[1]?.length === 1 && keys[0][0] !== keys[1][0], JSON.stringify(keys));
    }
    assert.deepEqual(copy.reader.row("R1")?.narration, cells(ring + "xy</span>"));
  }
});

test("round 3, fix 2: file field names the string codec would change keep apart on a late joiner", () => {
  const source = base({ people: [{ id: "p1", name: "P" }] });
  Object.assign(source.people[0] as object, { "\ud800": 1, "\ufffd": 2 });
  const script = convertedScript(source), late = joinedScript(script, 2);
  for (const copy of [script, late]) {
    assert.deepEqual(copy.reader.document().people, [{ id: "p1", name: "P", "\ud800": 1, "\ufffd": 2 }]);
    assert.deepEqual(copy.reader.problems(), []);
  }
});

test("conversion writes each packaging item as its own ranked record, each layer and cleared value under its own key", () => {
  const picture = { sha256: "c".repeat(64), width: 1, height: 1, mime: "image/png" };
  const pen = { kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.2, 0.2] };
  const packaging = {
    thumbnails: [{ id: "K1", imageRef: picture, name: "Cover", note: "n", favourite: true,
      layers: { ada: { by: "Ada", rev: 2, marks: [pen] }, bo: { by: "Bo", rev: 1, marks: [pen] } }, cleared: { bo: 1 } }],
    titles: [{ id: "T1", text: "One" }, { id: "T2", text: "Two" }],
    pairs: [{ id: "P1", thumb: "K1", title: "T2" }]
  };
  const script = convertedScript(migrateRows({ schema: 2, title: "T", docId: "d", rev: 0, rows: [{ id: "R1", audioText: "a" }], packaging }));
  try {
    const root = script.roots.packaging;
    assert.deepEqual(root.get("thumb:K1")?.toJSON(), {
      imageRef: JSON.stringify(picture), name: '"Cover"', note: '"n"', favourite: "true",
      ['layer:"ada"']: JSON.stringify({ by: "Ada", rev: 2, marks: [pen] }), ['layer:"bo"']: JSON.stringify({ by: "Bo", rev: 1, marks: [pen] }),
      ['cleared:"bo"']: "1", rank: nativeInitialRank(0)
    });
    assert.deepEqual([root.get("title:T1")?.get("rank"), root.get("title:T2")?.get("rank")], [nativeInitialRank(0), nativeInitialRank(1)]);
    assert.deepEqual(root.get("pair:P1")?.toJSON(), { thumb: '"K1"', title: '"T2"', rank: nativeInitialRank(0) });
    assert.equal(String(script.roots.meta.get("extra")).includes("packaging"), false);
    assert.deepEqual(script.reader.document().packaging, packaging);
  } finally { script.doc.destroy(); }
});

test("the meta.extra passthrough keeps unknown fields but never packaging", () => {
  const packaging = { thumbnails: [], titles: [{ id: "T1", text: "One" }], pairs: [] };
  const script = convertedScript(migrateRows({ schema: 2, title: "T", docId: "d", rev: 0, rows: [{ id: "R1", audioText: "a" }], packaging, laterField: { kept: true } }));
  try {
    const extra = JSON.parse(String(script.roots.meta.get("extra"))) as Record<string, unknown>;
    assert.deepEqual(extra.laterField, { kept: true });
    assert.equal(Object.hasOwn(extra, "packaging"), false);
    assert.deepEqual(script.reader.document().packaging, packaging);
  } finally { script.doc.destroy(); }
});
