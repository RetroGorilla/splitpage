import { archiveAt, archivedBeats, expandArchived, projectArchive } from "../../../../src/core/document/archive.ts";
import { startFormat4Document } from "../../../../src/adapters/collab/format4/convert.ts";
import { writeGalleryLink } from "../../../../src/adapters/collab/format4/gallery.ts";
import { newNativeShotProp } from "../../../../src/adapters/collab/native/shot-props.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { beatPos } from "../../../../src/core/flow/flow.ts";
import { setVisualForRange } from "../../../../src/core/flow/visual.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { registryKey } from "../../../../src/core/document/tags.ts";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { cells } from "../native/helpers.ts";
import { open, seed, written } from "../native/restore-harness.ts";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { assignVisual, pair, sync } from "./fixtures.ts";

after(() => { dom.window.close(); });

const image = { sha256: "a".repeat(64), width: 10, height: 20, mime: "image/png" };
const other = { ...image, sha256: "b".repeat(64) };
const marks = [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 0.5, 1, 0.5] }];
const gallery = {
  imageRef: image, imageName: "Lamp", imageAnnotation: { imageRef: other, marks },
  imageLinks: [{ href: "https://example.test/one", poster: true }],
  moreImages: [{ imageRef: other, name: "Desk", links: [{ href: "https://example.test/two", poster: true }] }],
};
const records = {
  sections: [{ id: "H", name: "Opening", firstSceneId: "A" }],
  comments: [{
    id: "c1", rowId: "A", field: "audioText", anchorId: "c1", author: "Alice", body: "check",
    createdAt: "2026-11-19T00:00:00.000Z", quotedText: "alpha", kind: "anchor", resolved: false,
    replies: [{ id: "rp1", author: "Bob", body: "done", createdAt: "2026-11-19T00:01:00.000Z" }],
  }],
  people: [{ id: "p1", name: "Alice" }],
  productionTags: [{ id: "t:prop:lamp", cat: "prop", name: "lamp", status: "todo", owner: "p1", notes: "" }],
  brollShots: [{ id: "bs1", name: "Wide", props: [{ id: "t:prop:lamp", name: "lamp" }] }],
  packaging: {
    thumbnails: [{ id: "thumb", imageRef: image, name: "A", note: "test", layers: { p1: { by: "Alice", rev: 1, marks } } }],
    titles: [{ id: "title", text: "Opening" }],
    pairs: [{ id: "pair", thumb: "thumb", title: "title" }],
  },
};
const alpha = toHtml([{ text: "alpha", marks: { b: true, cmt: ["c1"] } }]);

test("standalone canonical cells, records and unknown file fields survive three strands", () => {
  const source = migrateRows({
    ...records, title: "Script", schema: 2, rev: 9, wordsPerMinute: 142, targetSeconds: 72,
    rows: [
      { id: "A", ...gallery, paragraphStart: true, status: "ready", lengthSeconds: 0,
        audioText: alpha + toHtml([{ text: " pause", marks: { dir: true } }, { text: "SFX", marks: { cue: true } }]),
        visualText: toHtml([
          { text: "lamp", marks: { tag: "t:prop:lamp", i: true } },
          { text: " link", marks: { href: "https://example.test/", u: true } },
          { atom: "broll", id: "bs1", text: "B-roll:", marks: {} },
        ]) },
      ...Array.from({ length: 120 }, (_, i) => ({ id: "r" + i, audioText: "beat " + i })),
    ],
  });
  source.future = { nested: [{ ok: true }] };
  assert.ok(source.rows[0]);
  source.rows[0].visualText += toHtml([{ atom: "image", ref: image, text: "", marks: {} }]);
  source.rows[0].custom = { rank: 7 };
  source.sections = [{ id: "H", name: "Opening", firstSceneId: "A", color: "blue" }];
  const s = f.createFormat4Session(f.documentToFormat4(source, cells));
  try {
    assert.deepEqual(f.format4ToDocument(s), source);
    assert.equal(s.roots.narration.size, 3);
    assert.deepEqual([...s.roots.narration.keys()].map(key => s.spans.count(key)).sort((a, b) => a - b), [1, 60, 60]);
    assert.deepEqual(s.roots.order.toArray(), ["h:H#0", ...source.rows.map(row => "b:" + row.id + "#0")]);
    assert.ok(s.roots.headings.get("H") instanceof Y.Text);
    const tag = source.productionTags[0];
    assert.ok(tag?.id);
    assert.equal(s.roots.tagKeys.get(tag.id), registryKey("prop", "lamp"));
    assert.equal(s.roots.replies.size, 1);
    assert.equal(s.roots.shots.size, 1);
    assert.equal(s.roots.packaging.size, 3);
    const beat = f.readSingleBeat(s, "A");
    assert.equal(beat?.duration, 0);
    assert.equal(beat?.gallery.length, 2);
    assert.ok(beat?.visualRuns.some(run => run.atom === "image"));
    assert.equal(f.commentAnchor(s, "c1")?.id, "A");
    assert.equal(s.undo().kind, "unchanged");
    assert.ok(f.splitBeat(s, "A", 0, "cut"));
    assert.equal(f.format4ToDocument(s).comments[0]?.rowId, "cut");
  } finally { s.doc.destroy(); }
});

function checkUpgrade(bytes: Uint8Array) {
  const original = bytes.slice();
  const old = open(bytes);
  try {
    const state = f.upgradeNativeToFormat4(bytes);
    assert.deepEqual(bytes, original);
    const s = f.createFormat4Session(state);
    try {
      assert.deepEqual(f.format4ToDocument(s), old.document());
      const copy = f.createFormat4Session(Y.encodeStateAsUpdate(s.doc));
      try { assert.deepEqual(f.format4ToDocument(copy), old.document()); }
      finally { copy.doc.destroy(); }
    } finally { s.doc.destroy(); }
  } finally { old.close(); }
}

test("Formats 1, 2 and 3 preserve visible joins, both visuals, galleries and registries", () => {
  const first = seed({ ...records, rows: [
    { id: "A", audioText: alpha, visualText: "desk", ...gallery },
    { id: "B", audioText: "beta", visualText: "lamp" },
    { id: "C", audioText: "plain" },
  ] });
  checkUpgrade(first);
  const second = convertGalleryHead(first, []).state;
  checkUpgrade(second);
  const writer = open(convertJoinHead(second).state);
  try {
    written(writer.commands.joinRow("B", "A", " "));
    const row = writer.document().rows[0];
    assert.equal(row?.audioText, alpha + " beta");
    assert.equal(row.visualText, "desk<br>lamp");
    checkUpgrade(writer.encodeState());
  } finally { writer.close(); }
});

test("Format 3 visualPrefix assignments materialize in visible order", () => {
  const writer = open(convertJoinHead(seed()).state);
  try {
    const before = { rows: writer.document().rows, comments: [] };
    const range = { anchor: beatPos("A", 0), head: beatPos("A", 2) };
    let i = 0;
    const ports = { ...createFlowLoadRuntime().ports, operations: { id: "Desk", by: "Writer" }, newId: () => "Desk" + ++i };
    const result = setVisualForRange(before, range, "Desk", ports);
    assert.ok(result && "rows" in result);
    const plan = writerEditPlan(before, result, range, ports);
    assert.ok(plan);
    assert.equal(writer.commands.writerEdit(plan, { by: "Writer", at: "2026-12-02T00:00:00.000Z" }).kind, "written");
    assert.equal(writer.document().rows[0]?.visualText, "Desk");
    assert.equal(writer.document().rows[0]?.audioText, "al");
    checkUpgrade(writer.encodeState());
  } finally { writer.close(); }
});

test("upgraded peers edit, undo, redo, synchronize and reopen", () => {
  const [a, b] = pair(f.upgradeNativeToFormat4(convertJoinHead(seed()).state));
  try {
    assert.ok(f.splitBeat(a, "A", 2, "D"));
    assert.ok(f.joinBeats(a, "A", "D", "-"));
    assert.ok(f.moveBlocks(a, ["C"], "A"));
    const before = f.format4ToDocument(a);
    assert.ok(assignVisual(a, "A", 0, 2, "Desk", () => "E"));
    const afterEdit = f.format4ToDocument(a);
    assert.equal(a.undo().kind, "written");
    assert.deepEqual(f.format4ToDocument(a), before);
    assert.equal(a.redo().kind, "written");
    assert.deepEqual(f.format4ToDocument(a), afterEdit);
    assert.ok(f.insertText(b, "B", 1, "!"));
    assert.deepEqual(sync(a, b).map(row => row.audioText), ["charlie", "al", "-pha", "x!"]);
    assert.deepEqual(f.format4ToDocument(a), f.format4ToDocument(b));
  } finally { a.doc.destroy(); b.doc.destroy(); }
});

test("invalid updates and ambiguous identities are rejected without mutating input", () => {
  const state = seed();
  for (const bytes of [new Uint8Array(), new Uint8Array([255]), state.slice(0, -1), f.upgradeNativeToFormat4(state)]) {
    const copy = bytes.slice();
    assert.throws(() => f.upgradeNativeToFormat4(bytes));
    assert.deepEqual(bytes, copy);
  }
  const old = open(state);
  try {
    const source = old.document();
    assert.throws(() => f.documentToFormat4({ ...source, rows: [...source.rows, ...source.rows] }, cells), /Duplicate/);
    old.ydoc.getMap("visuals").delete("A");
    assert.throws(() => f.upgradeNativeToFormat4(old.encodeState()), /malformed/);
  } finally { old.close(); }
});

test("attachments keep their stored position before a poster in standalone, Format 1 and Format 3", () => {
  const links = [{ name: "notes.pdf", size: 42 }, ...gallery.imageLinks];
  const rows = [{ id: "A", imageRef: image, imageLinks: links }];
  const source = migrateRows({ rows });
  const first = seed({ rows });
  for (const state of [f.documentToFormat4(source, cells), f.upgradeNativeToFormat4(first),
    f.upgradeNativeToFormat4(convertJoinHead(first).state)]) {
    const s = f.createFormat4Session(state);
    try { assert.deepEqual(f.format4ToDocument(s).rows[0]?.imageLinks, links); }
    finally { s.doc.destroy(); }
  }
});

test("Format 3 preserves adjacent live headings after the first beat is removed", () => {
  const sections = [...records.sections, { id: "I", name: "Next", firstSceneId: "B" }];
  const old = open(convertJoinHead(seed({ sections })).state);
  try {
    written(old.commands.removeRows(["A"]));
    const s = f.createFormat4Session(f.upgradeNativeToFormat4(old.encodeState()));
    try {
      assert.deepEqual(f.readRows(s).slice(0, 2), [
        { kind: "heading", id: "H", name: "Opening" }, { kind: "heading", id: "I", name: "Next" },
      ]);
      assert.deepEqual(f.format4ToDocument(s), old.document());
    } finally { s.doc.destroy(); }
  } finally { old.close(); }
});

test("standalone and Format 3 allow a heading and beat with the same ID to move independently", () => {
  const fields = { rows: [{ id: "A", audioText: "one" }, { id: "B", audioText: "two" }],
    sections: [{ id: "A", firstSceneId: "A", name: "Opening" }] };
  const source = migrateRows(fields);
  for (const state of [f.documentToFormat4(source, cells), f.upgradeNativeToFormat4(convertJoinHead(seed(fields)).state)]) {
    const s = f.createFormat4Session(state);
    try {
      const order = () => f.readRows(s).map(row => row.kind + row.id);
      assert.deepEqual(order(), ["headingA", "beatA", "beatB"]);
      assert.ok(f.moveBlocks(s, [{ kind: "heading", id: "A" }], "B"));
      assert.deepEqual(order(), ["beatA", "headingA", "beatB"]);
      assert.equal(s.undo().kind, "written");
      assert.deepEqual(order(), ["headingA", "beatA", "beatB"]);
      assert.equal(s.redo().kind, "written");
      assert.deepEqual(order(), ["beatA", "headingA", "beatB"]);
      assert.ok(f.removeHeading(s, "A"));
      assert.equal(f.readSingleBeat(s, "A")?.audioText, "one");
      assert.ok(!f.createHeading(s, "A", "duplicate"));
    } finally { s.doc.destroy(); }
  }
});

for (const title of [true, false]) test(title ? "native title embeds fail upgrade" : "empty native who atoms fail upgrade", () => {
  const old = open(convertJoinHead(seed()).state);
  try {
    const text = title ? old.ydoc.getMap<Y.Text>("meta").get("title") : old.ydoc.getMap<Y.Text>("visuals").get("A");
    assert.ok(text);
    text.insertEmbed(0, title ? { bad: true } : { w: "" });
    assert.throws(() => f.upgradeNativeToFormat4(old.encodeState()), /malformed/i);
  } finally { old.close(); }
});

test("a repeated nested tag gets an application key distinct from the following tag", () => {
  const tag = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="lamp" contenteditable="false">';
  const audioText = tag + tag + "x</span></span>" + tag + "y</span>";
  const source = migrateRows({ schema: 2, productionTags: records.productionTags, rows: [{ id: "A", audioText }] });
  const s = f.createFormat4Session(f.documentToFormat4(source, cells));
  try {
    const keys = f.runs(s, "A").flatMap(item => Object.keys(item.attributes ?? {}).filter(key => key.startsWith("t:")));
    assert.equal(new Set(keys).size, 2);
    assert.equal(f.format4ToDocument(s).rows[0]?.audioText, toHtml(cells(tag + "xy</span>")));
  } finally { s.doc.destroy(); }
});

test("an erased comment mark follows its joined beat through Undo and Redo", () => {
  const source = migrateRows({ schema: 2, rows: [{ id: "A" }, { id: "B", audioText: alpha }],
    comments: records.comments.map(comment => ({ ...comment, rowId: "B" })) });
  const s = f.createFormat4Session(f.documentToFormat4(source, cells));
  try {
    const row = () => f.format4ToDocument(s).comments[0]?.rowId;
    assert.equal(f.commentAnchor(s, "c1")?.id, "B");
    assert.ok(f.deleteText(s, "B", 0, 5));
    assert.equal(f.commentAnchor(s, "c1"), null);
    assert.equal(row(), "B");
    assert.ok(f.joinBeats(s, "A", "B"));
    assert.equal(row(), "A");
    assert.equal(s.undo().kind, "written");
    assert.equal(row(), "B");
    assert.equal(s.redo().kind, "written");
    assert.equal(row(), "A");
  } finally { s.doc.destroy(); }
});

test("joining identical full galleries exposes only their 61 distinct pictures", () => {
  const moreImages = Array.from({ length: 60 }, (_, i) => ({ imageRef: { ...image, sha256: i.toString(16).padStart(64, "0") } }));
  const source = migrateRows({ rows: ["A", "B"].map(id => ({ id, imageRef: image, moreImages })) });
  const s = f.createFormat4Session(f.documentToFormat4(source, cells));
  try {
    assert.ok(f.joinBeats(s, "A", "B"));
    assert.equal(f.readSingleBeat(s, "A")?.gallery.length, 61);
    assert.deepEqual(f.format4ToDocument(s).rows[0]?.moreImages, moreImages);
    assert.equal(s.undo().kind, "written");
    assert.deepEqual(f.format4ToDocument(s), source);
  } finally { s.doc.destroy(); }
});

test("standalone and Format 3 archives retain real beats, reserved IDs and scene positions", () => {
  const source = migrateRows({ schema: 2, sections: records.sections, rows: [
    { id: "A", audioText: alpha, visualText: "lamp", imageRef: image }, { id: "B", audioText: "live" },
  ] });
  archiveAt(source, 0);
  const old = open(convertJoinHead(seed(source)).state);
  try {
    assert.equal(archivedBeats(old.document()).length, 1);
    for (const [state, expected] of [
      [f.documentToFormat4(source, cells), source],
      [f.upgradeNativeToFormat4(old.encodeState()), old.document()],
    ] as const) {
      const s = f.createFormat4Session(state);
      try {
        assert.deepEqual(f.format4ToDocument(s), expected);
        assert.doesNotMatch(String(s.roots.meta.get("extra")), /archivedBeats/);
        assert.equal(s.roots.fields.get("b:A/archived"), true);
        assert.ok(s.order.winner.has("b:A"));
        assert.ok(s.spans.get("A").length);
        assert.equal(s.roots.visuals.get("A")?.toString(), "lamp");
        assert.equal(f.readSingleBeat(s, "A"), null);
        assert.equal(f.commentAnchor(s, "c1"), null);
        assert.equal(f.createBeat(s, "A"), false);
        assert.equal(f.moveBlocks(s, ["A"], null), false);
        assert.equal(f.moveBlocks(s, ["B"], "A"), false);
      } finally { s.doc.destroy(); }
    }
  } finally { old.close(); }
});

test("independent archives merge and visible neighbors join across them", () => {
  const source = migrateRows({ rows: ["A", "B", "C", "D"].map(id => ({ id, audioText: id })) });
  const [a, b] = pair(f.documentToFormat4(source, cells));
  try {
    a.roots.fields.set("b:B/archived", true);
    b.roots.fields.set("b:C/archived", true);
    assert.deepEqual(sync(a, b).map(row => row.id), ["A", "D"]);
    archiveAt(source, 1);
    archiveAt(source, 1);
    for (const s of [a, b]) assert.deepEqual(f.format4ToDocument(s), source);
    assert.ok(f.joinBeats(a, "A", "D"));
    assert.equal(sync(a, b)[0]?.audioText, "AD");
    assert.deepEqual(archivedBeats(f.format4ToDocument(b)).map(row => row.audioText), ["B", "C"]);
  } finally { a.doc.destroy(); b.doc.destroy(); }
});

test("picture rename and link addition merge on the same slot", () => {
  const source = migrateRows({ rows: [{ id: "A", imageRef: image, imageName: "before" }] });
  const [a, b] = pair(f.documentToFormat4(source, cells));
  try {
    const key = a.gallery("A")[0]?.key;
    assert.ok(key);
    const link = { name: "notes.pdf", size: 42 };
    a.roots.fields.set(key + "/name", "after");
    writeGalleryLink(b.roots.fields, key, 0, link);
    sync(a, b);
    for (const s of [a, b]) assert.deepEqual(f.format4ToDocument(s).rows[0],
      { ...source.rows[0], imageName: "after", imageLinks: [link] });
  } finally { a.doc.destroy(); b.doc.destroy(); }
});

test("concurrent B-roll prop additions survive projection and conversion", () => {
  const source = migrateRows({ rows: [{ id: "A" }], brollShots: [{ id: "bs1", name: "Wide", props: [] }] });
  const [a, b] = pair(f.documentToFormat4(source, cells));
  try {
    const props = [{ id: "t_desk", name: "desk" }, { id: "t_lamp", name: "lamp" }];
    for (const [s, prop] of [[a, props[0]], [b, props[1]]] as const) {
      const map = s.roots.shots.get("bs1")?.get("props");
      assert.ok(map instanceof Y.Map && prop);
      map.set(prop.id, newNativeShotProp(prop, null));
    }
    sync(a, b);
    const doc = f.format4ToDocument(a);
    assert.deepEqual(doc.brollShots[0]?.props, props);
    assert.deepEqual(f.format4ToDocument(b), doc);
    const copy = f.createFormat4Session(f.documentToFormat4(doc, cells));
    try { assert.deepEqual(f.format4ToDocument(copy), doc); }
    finally { copy.doc.destroy(); }
  } finally { a.doc.destroy(); b.doc.destroy(); }
});

test("a comment marked in both cells anchors to the visual first", () => {
  const source = migrateRows({ schema: 2, comments: records.comments, rows: [{ id: "A", audioText: alpha, visualText: alpha }] });
  const s = f.createFormat4Session(f.documentToFormat4(source, cells));
  try {
    assert.deepEqual(f.commentAnchor(s, "c1"), { id: "A", field: "visual", offset: 0 });
    assert.equal(f.format4ToDocument(s).comments[0]?.field, "visualText");
  } finally { s.doc.destroy(); }
});

test("documents with archived beats convert after surrounding beats are inserted, deleted or moved", () => {
  const cases: readonly [string, (doc: ReturnType<typeof migrateRows>) => void][] = [
    ["insert at top", doc => { const row = doc.rows[0]; assert.ok(row); doc.rows.unshift({ ...row, id: "X", audioText: "new top" }); }],
    ["insert at archived spot", doc => { const row = doc.rows[0]; assert.ok(row); doc.rows.splice(1, 0, { ...row, id: "X", audioText: "at gap" }); }],
    ["delete before archived", doc => { doc.rows.splice(0, 1); }],
    ["move beat past archived", doc => { const [first] = doc.rows.splice(0, 1); if (first) doc.rows.push(first); }],
  ];
  for (const [label, mutate] of cases) {
    const source = migrateRows({ schema: 2, rows: [
      { id: "A", audioText: "first" }, { id: "B", audioText: "archived" }, { id: "C", audioText: "third" },
    ] });
    archiveAt(source, 1);
    mutate(source);
    const expected = expandArchived(source);
    projectArchive(expected, new Set(archivedBeats(source).map(row => row.id)));
    const s = f.createFormat4Session(f.documentToFormat4(source, cells));
    try {
      assert.deepEqual(f.format4ToDocument(s), expected, label);
    } finally { s.doc.destroy(); }
  }
});

test("live conversion preserves each original cell only until its first edit and stores canonical runs alone", () => {
  const source = migrateRows({ schema: 2, title: "Original cells", rows: [{ id: "A", audioText: "One", visualText: "Two" }] });
  const row = source.rows[0];
  assert.ok(row);
  row.audioText = "&#79;ne";
  row.visualText = "&#84;wo";
  const live = startFormat4Document(source, cells);
  try {
    assert.deepEqual(f.format4ToDocument(live), source);
    const reopened = f.createFormat4Session(Y.encodeStateAsUpdate(live.doc));
    try {
      assert.equal(f.format4ToDocument(reopened).rows[0]?.audioText, "One");
      assert.equal(f.format4ToDocument(reopened).rows[0]?.visualText, "Two");
    } finally { reopened.doc.destroy(); }
    assert.ok(f.insertText(live, "A", 3, "!"));
    assert.equal(f.format4ToDocument(live).rows[0]?.audioText, "One!");
    live.undo();
    const afterUndo = f.format4ToDocument(live).rows[0];
    assert.equal(afterUndo?.audioText, "One");
    assert.equal(afterUndo?.visualText, row.visualText);
  } finally { live.doc.destroy(); }
});
