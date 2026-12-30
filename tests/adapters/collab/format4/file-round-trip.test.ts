import assert from "node:assert/strict";
import { after, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import type { DocumentShape, ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { mergeProductionTags } from "../../../../src/core/merge/lists.ts";
import { cells, convertedScript, fixture, fixtures } from "../native/helpers.ts";
import { open, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const FORMATS = [1, 4] as const;
type Format = typeof FORMATS[number];

function state(format: Format, source: ValidatedDocument): Uint8Array {
  if (format === 4) return documentToFormat4(source, cells);
  const { doc } = convertedScript(source);
  try { return Y.encodeStateAsUpdate(doc); } finally { doc.destroy(); }
}

function opened<T>(format: Format, source: ValidatedDocument, read: (session: ReturnType<typeof open>) => T): T {
  const session = open(state(format, source));
  try { return read(session); } finally { session.close(); }
}

const document = (format: Format, source: ValidatedDocument) => opened(format, source, session => structuredClone(session.document()));
const readBack = (format: Format, source: ValidatedDocument) => migrateRows(document(format, source));

function base(extra: Record<string, unknown> = {}, rows: Record<string, unknown>[] = [{ id: "R1", audioText: "a", visualText: "" }]): ValidatedDocument {
  return migrateRows({ schema: 2, title: "T", docId: "d", rev: 0, rows, comments: [], people: [], productionTags: [], brollShots: [], ...extra });
}

const escapedAttributes: Record<string, readonly (readonly [string, string, string])[]> = {
  "attribute-cases.splitpage": [
    ["less", 'data-tag-name="A < B"', 'data-tag-name="A &lt; B"'],
    ["href", 'href="https://example.com/?q=<>', 'href="https://example.com/?q=&lt;&gt;']
  ],
  "quoted-tag.splitpage": [["quote-row", 'data-tag-name="A > B"', 'data-tag-name="A &gt; B"']],
  "quoted-who.splitpage": [["quote-row", 'data-who="Mira > Nia"', 'data-who="Mira &gt; Nia"']]
};
const HIDDEN_LETTERS = ["base", "mine", "theirs"].map(side => "merge-text-unicode-and-atoms.json/inputs/" + side);
const CUE = "migrate-golden.json/scenarios/media in cells/output";

function expectedOf(name: string, source: DocumentShape): DocumentShape {
  const expected = structuredClone(source);
  for (const [id, before, after] of escapedAttributes[name] ?? []) {
    const row = expected.rows.find(row => row.id === id);
    assert.ok(row && typeof row.visualText === "string" && row.visualText.includes(before), id);
    row.visualText = row.visualText.replace(before, after);
  }
  if (HIDDEN_LETTERS.includes(name)) {
    const row = expected.rows[3];
    assert.ok(row && typeof row.visualText === "string");
    row.visualText = row.visualText.replace(/\u200b/g, "");
  }
  if (name === CUE) {
    const row = expected.rows[1];
    assert.ok(row && typeof row.audioText === "string");
    row.audioText = row.audioText.replace('<span class="audio-cue">SFX: ', "SFX: ").replace("Thunder</span></span>", "Thunder</span>");
  }
  return expected;
}

for (const format of FORMATS) {
  test(`all 303 real-shaped scripts read back from Format ${format}, except for the known differences`, () => {
    assert.equal(fixtures.length, 303);
    const differing: string[] = [];
    for (const item of fixtures) {
      // why: this one holds local file locations, which Format 1 leaves out
      if (item.name === "supplement.splitpage") continue;
      const source = migrateRows(structuredClone(item.document)), read = readBack(format, source);
      assert.deepEqual(read, expectedOf(item.name, source), item.name);
      try { assert.deepEqual(read, source); } catch { differing.push(item.name); }
    }
    assert.deepEqual(differing.sort(), [...Object.keys(escapedAttributes), ...HIDDEN_LETTERS, CUE].sort());
  });

  test(`scene headings keep their place, their names and the words around them in Format ${format}`, () => {
    const demo = fixture("src/starters/long-demo.json"), at = [0, 4, 11, 29];
    const names = ["Open", "Middle", "Turn", "Close"].map((word, index) => `Part ${index + 1} \u2014 \u201c${word}\u201d`);
    const source = migrateRows({ ...structuredClone(demo),
      sections: at.map((index, number) => ({ id: "sec-" + number, name: names[number], firstSceneId: demo.rows[index]?.id })) });
    assert.equal((source.sections as unknown[]).length, 4);
    const outline = opened(format, source, session => session.historyOutline().map(entry => "beat" in entry ? entry.beat.id : "# " + entry.heading));
    assert.deepEqual(outline, demo.rows.flatMap((row, index) => [...at.includes(index) ? ["# " + String(names[at.indexOf(index)])] : [], row.id]));
    const read = readBack(format, source);
    assert.deepEqual(read.sections, source.sections);
    assert.deepEqual(read.rows, source.rows);
  });

  test(`a script of more than a hundred beats keeps every beat in order in Format ${format}`, () => {
    const demo = fixture("src/starters/long-demo.json");
    const rows = Array.from({ length: 4 }, (_, copy) => demo.rows.map(row => ({ ...row, id: row.id + "-" + copy }))).flat();
    assert.ok(rows.length > 100);
    const source = migrateRows({ ...structuredClone(demo), rows,
      sections: [0, 40].map(index => ({ id: "sec-" + index, name: "Part", firstSceneId: rows[index]?.id })) });
    const read = readBack(format, source);
    assert.deepEqual(read.rows, source.rows);
    assert.deepEqual(read.sections, source.sections);
  });

  test(`empty beats keep their place in Format ${format}`, () => {
    const demo = fixture("src/starters/to-camera.json");
    const source = migrateRows({ ...structuredClone(demo),
      rows: demo.rows.map((row, index) => index % 2 ? { ...row, audioText: "", visualText: "" } : row) });
    const read = readBack(format, source);
    assert.deepEqual(read.rows, source.rows);
    assert.ok(read.rows.some(row => row.audioText === "" && row.visualText === ""));
  });

  test(`a tag keeps its path and its other values, and an empty path is left out, in Format ${format}`, () => {
    const source = migrateRows({ productionTags: [
      { id: "t_matte", cat: "vfx", name: "Matte", path: "post/matte.exr", unmergedEdits: [{ field: "path", value: "post/alt.exr" }] },
      { id: "t_rain", cat: "sound", name: "Rain" }, { id: "t_wind", cat: "sound", name: "Wind", path: "" }
    ] });
    const { productionTags } = document(format, source);
    assert.deepEqual(productionTags, source.productionTags);
    assert.deepEqual(productionTags.map(tag => tag?.path), ["post/matte.exr", undefined, undefined]);
    assert.deepEqual(productionTags[0]?.unmergedEdits, [{ field: "path", value: "post/alt.exr" }]);
  });

  test(`a tag folded by a file merge keeps its unmerged values in Format ${format}, and setting a field resolves them (#2329)`, () => {
    const cup = (id: string, notes: string, owner: string, status: string) => ({ id, cat: "prop", name: "Cup", notes, owner, status });
    const source = migrateRows({ people: [{ id: "p1", name: "Sam" }, { id: "p2", name: "Ada" }],
      productionTags: mergeProductionTags([], [cup("t_mine", "Mine", "p1", "sourcing")], [cup("t_file", "Theirs", "p2", "have")]) });
    const expected = [{ ...cup("t_file", "Theirs", "p2", "have"), unmergedEdits: [
      { field: "notes", value: "Mine" }, { field: "owner", value: "p1" }, { field: "status", value: "sourcing" }] }];
    assert.deepEqual(source.productionTags, expected);
    opened(format, source, session => {
      const tags = () => session.document().productionTags;
      const use = (fields: Record<string, unknown>) => {
        written(session.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_file"], fields }));
      };
      assert.deepEqual(tags(), expected);
      use({ notes: "Mine" });
      assert.deepEqual(tags()[0]?.unmergedEdits, expected[0]?.unmergedEdits.slice(1));
      use({ owner: "p1", status: "sourcing" });
      assert.deepEqual(tags(), [cup("t_file", "Mine", "p1", "sourcing")]);
    });
  });

  test(`fields the app does not know keep every key and never mix with its own in Format ${format}`, () => {
    const people: Record<string, unknown>[] = [
      { id: "p1", name: "One", payload: JSON.parse('{"__proto__":{"payload":42}}') as unknown },
      { id: "p2", name: "Two", payload: { constructor: 42 }, rank: "mine", extra: "opaque" },
      { id: "__proto__", name: "Three", payload: { toString: "x", hasOwnProperty: 1 }, commentId: "x" }
    ];
    const source = base({ people, laterField: { kept: true } }, [{ id: "R1", audioText: "a", visualText: "", rank: "row rank", extra: "row extra",
      joined: { into: "R0", glue: " " }, nested: { constructor: 1 }, ["\u0000"]: "null byte", ['"']: "quote" }]);
    const read = document(format, source);
    assert.deepEqual(read.people, source.people);
    assert.deepEqual(Object.keys(read.people[0]?.payload as object), ["__proto__"]);
    assert.deepEqual(read.rows, source.rows);
    assert.deepEqual(read.laterField, { kept: true });
  });

  test(`a beat with 140,000 unknown fields reads back in Format ${format}`, () => {
    const source = base(), row = source.rows[0];
    assert.ok(row);
    Object.assign(row, Object.fromEntries(Array.from({ length: 140_001 }, (_, index) => ["k" + index, index])));
    // why: a failing deepEqual on this many fields builds a difference report that needs over 100 GB of memory
    assert.ok(isDeepStrictEqual(document(format, source).rows[0], row));
  });

  test(`two field names that only differ in a broken character stay apart in Format ${format}`, () => {
    const source = base({ people: [{ id: "p1", name: "P" }] });
    Object.assign(source.people[0] as object, { "\ud800": 1, "\ufffd": 2 });
    assert.deepEqual(document(format, source).people, [{ id: "p1", name: "P", "\ud800": 1, "\ufffd": 2 }]);
  });

  const anchor = (name: string) => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="${name}" contenteditable="false">`;
  const zebra = anchor("zebra"), apple = anchor("apple"), ring = anchor("ring");
  const productionTags = ["zebra", "apple", "ring"].map(name => ({ id: "t:prop:" + name, cat: "prop", name }));

  test(`nested production tags keep their nesting and where each one ends in Format ${format}`, () => {
    for (const html of [
      zebra + apple + "a</span></span>",
      apple + zebra + "a</span></span>",
      zebra + apple + "a</span></span>" + apple + "b</span>" + zebra + apple + "c</span></span>",
      zebra + "x" + apple + "a</span>y</span>" + apple + "b</span>",
      zebra + apple + "ab</span>c</span>"
    ]) {
      const read = document(format, base({ productionTags }, [{ id: "R1", audioText: html, visualText: html }])).rows[0];
      assert.deepEqual([cells(String(read?.audioText)), cells(String(read?.visualText))], [cells(html), cells(html)], html);
    }
  });

  test(`a tag nested inside itself reads as one level in Format ${format}`, () => {
    const html = ring + "x" + ring + "a</span>y</span>", expected = cells(ring + "xay</span>");
    const read = document(format, base({ productionTags }, [{ id: "R1", audioText: html, visualText: html }])).rows[0];
    assert.deepEqual([cells(String(read?.audioText)), cells(String(read?.visualText))], [expected, expected]);
  });

  test(`each thumbnail, layer, title and pair reads back in Format ${format}`, () => {
    const imageRef = { sha256: "c".repeat(64), width: 1, height: 1, mime: "image/png" };
    const pen = { kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.2, 0.2] };
    const packaging = {
      thumbnails: [{ id: "K1", imageRef, name: "Cover", note: "n", favourite: true,
        layers: { ada: { by: "Ada", rev: 2, marks: [pen] }, bo: { by: "Bo", rev: 1, marks: [pen] } }, cleared: { bo: 1 } }],
      titles: [{ id: "T1", text: "One" }, { id: "T2", text: "Two" }],
      pairs: [{ id: "P1", thumb: "K1", title: "T2" }]
    };
    opened(format, base({ packaging }), session => {
      assert.deepEqual(session.document().packaging, packaging);
      assert.equal(String(session.ydoc.getMap("meta").get("extra")).includes("packaging"), false);
    });
  });
}

test("a file value that is too deep or has no JSON form stops the conversion", () => {
  let nested: unknown = 0;
  for (let depth = 0; depth < 1_500; depth++) nested = [nested];
  assert.throws(() => documentToFormat4(base({}, [{ id: "R1", audioText: "a", visualText: "", nested }]), cells), /too deeply nested/);
  for (const source of [base({ people: [{ id: "p1", name: "P", payload: 10n }] }), base({}, [{ id: "R1", audioText: "a", visualText: "", big: 10n }]),
    Object.assign(base(), { wordsPerMinute: 10n })]) {
    assert.throws(() => documentToFormat4(source, cells), /BigInt/);
  }
});

test("a scene heading without a beat and two headings on one beat stop the conversion", () => {
  for (const sections of [[{ id: "h1", name: "H", firstSceneId: "nope" }],
    [{ id: "h1", name: "H1", firstSceneId: "R1" }, { id: "h2", name: "H2", firstSceneId: "R1" }]]) {
    assert.throws(() => documentToFormat4(Object.assign(base(), { sections }), cells), /heading/i);
  }
});

test("a missing or broken id stops the conversion", () => {
  const raw = (extra: Record<string, unknown>): ValidatedDocument => Object.assign(base(), extra);
  for (const source of [
    raw({ rows: [{ id: "R\ud800", audioText: "a", visualText: "" }] }), raw({ people: [{ name: "No id" }] }), raw({ people: [{ id: "p\udc00", name: "P" }] }),
    raw({ comments: [{ id: "c\ud800", replies: [] }] }), raw({ comments: [{ id: "c1", replies: [{ id: "r\ud800" }] }] }),
    raw({ productionTags: [{ id: "t:\ud800", cat: "prop", name: "x" }] }), raw({ brollShots: [{ id: "s\ud800" }] })
  ]) assert.throws(() => documentToFormat4(source, cells), /identity/);
});
