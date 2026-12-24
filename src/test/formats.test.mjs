import { pad2 } from "../core/production/timing.ts";
import "./_dom.mjs";
import "./_preferences-started.mjs";
import "./_export-services-started.mjs";
import "./_project-file-services-started.mjs";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { htmlToMarkdown } from "../bootstrap/richtext.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import { breakdownRows } from "../adapters/formats/export-projections.ts";
import { commentBodyText, commentEntries } from "../adapters/formats/export-projections.ts";
import { mdBeatCellSource, toMarkdownTableDoc } from "../adapters/formats/export-text.ts";
import { LONG_DEMO } from "../starters/index.ts";
import { escapeHtml } from "../core/document/text-policy.ts";
import { SCHEMA_VERSION } from "../core/document/fields.ts";
import { applyMarkdownProject, buildMarkdownProject, buildSplitpageFile, fileImagesMissing, parseMarkdownProject, parseProjectFileState } from "../adapters/formats/project-file.ts";
import { STORED } from "./_stored-cells.mjs";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { loadTestDocument } from "./_document.mjs";
import { projectFileServices } from "../application/formats/project-file-services.ts";
import { buildCsv, buildBreakdownCsv, buildBrollCsv } from "../adapters/formats/csv.ts";
import { buildDocx, buildNarrationDocx, buildNarrationText } from "../adapters/formats/docx.ts";
import { buildScriptXlsx, buildBreakdownXlsx, buildBrollXlsx } from "../adapters/formats/xlsx.ts";
import { toMarkdownDoc, htmlToPlainScript } from "../adapters/formats/export-text.ts";
import { exportAssetsNow } from "../adapters/formats/export-assets.ts";
import { buildScriptWithListsPrintPage } from "../adapters/formats/list-print.ts";
import { exportServices } from "../application/export/services.ts";

initTags();

test("a Markdown project title containing a pipe round-trips without asking about row counts", async () => {
  const title = "Episode 4 | Coffee review";
  const source = migrateRows({ title, rows: [
    { id: "r1", visualText: "Wide shot", audioText: "Hello.", status: "ready" },
    { id: "r2", visualText: "Close-up", audioText: "Goodbye.", status: "shot" }
  ] });
  const project = parseMarkdownProject(buildMarkdownProject(exportDocumentOf(source)));
  const services = { ...projectFileServices(), askMarkdownRows: async () => assert.fail("the row counts should match") };
  const back = await applyMarkdownProject(project, null, services);
  assert.equal(back.title, title);
  assert.deepEqual(back.rows, source.rows);
});

test("a Markdown project keeps an empty title, and spaces round a title, exactly as a .splitpage does", async () => {
  for (const title of ["", "  Spaced out  ", "   ", "Untitled Script"]) {
    const source = migrateRows({ title, rows: [{ id: "r1", visualText: "Wide", audioText: "Hello.", status: "ready" }] });
    assert.equal(migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(source)))).title, title);
    const back = await applyMarkdownProject(parseMarkdownProject(buildMarkdownProject(exportDocumentOf(source))), { noAsk: true });
    assert.equal(back.title, title, JSON.stringify(title));
  }
});

test("a title edited in a Markdown project's heading is the title it opens with", async () => {
  const source = migrateRows({ title: "", rows: [{ id: "r1", visualText: "Wide", audioText: "Hello.", status: "ready" }] });
  const md = buildMarkdownProject(exportDocumentOf(source)).replace(/^# .*$/m, "#  Renamed by hand ");
  assert.equal((await applyMarkdownProject(parseMarkdownProject(md), { noAsk: true })).title, "Renamed by hand");
});

test("a Markdown project's heading keeps words in angle brackets typed outside the app, whatever the title came from", async () => {
  for (const titleOrigin of [undefined, "file", "user"]) {
    const source = migrateRows({ title: "How to", ...(titleOrigin && { titleOrigin }), rows: [{ id: "r1", audioText: "Hello." }] });
    const md = buildMarkdownProject(exportDocumentOf(source));
    const back = await applyMarkdownProject(parseMarkdownProject(md.replace(/^# .*$/m, "# How to use <b> tags")), { noAsk: true });
    assert.deepEqual([back.title, back.titleOrigin], ["How to use <b> tags", "user"], String(titleOrigin));
    const again = await applyMarkdownProject(parseMarkdownProject(buildMarkdownProject(exportDocumentOf(back))), { noAsk: true });
    assert.equal(again.title, "How to use <b> tags");
    const plain = await applyMarkdownProject(parseMarkdownProject(md.replace(/^# .*$/m, "# Renamed")), { noAsk: true });
    assert.deepEqual([plain.title, plain.titleOrigin], ["Renamed", source.titleOrigin]);
  }
});

test("opening a Markdown project reports a table that gained or lost beats, whether or not it asks", async () => {
  const md = buildMarkdownProject(exportDocumentOf(migrateRows({ title: "T", rows: [{ id: "r1", visualText: "Wide", audioText: "Hello." }] })));
  const first = /^\| 01 .*$/m.exec(md)[0];
  const services = { ...projectFileServices(), askMarkdownRows: async () => "table" };
  for (const [text, differ, rows] of [[md, undefined, 1], [md.replace(first, first + "\n| 02 | Crane | Added outside. | todo |"), true, 2], [md.replace(first + "\n", ""), true, 0]]) {
    for (const noAsk of [true, false]) {
      const parsed = await parseProjectFileState({ name: "a.md", text: async () => text }, { noAsk }, services);
      assert.deepEqual([parsed.rowsDiffer, parsed.state.rows.length], [differ, noAsk ? 1 : rows]);
    }
  }
});

test("paragraph fields round-trip in projects, while old files and every text/table export keep their bytes", async () => {
  const old = fixture();
  const split = buildSplitpageFile(exportDocumentOf(old));
  const md = buildMarkdownProject(exportDocumentOf(old));
  assert.doesNotMatch(split, /paragraphStart|paragraphsDecided/);
  assert.equal(buildSplitpageFile(exportDocumentOf(migrateRows(parseSplitpageFile(split)))), split);
  assert.equal(buildMarkdownProject(exportDocumentOf(await applyMarkdownProject(parseMarkdownProject(md), { noAsk: true }))), md);
  const flagged = structuredClone(old);
  flagged.rows[1].paragraphStart = true;
  flagged.paragraphsDecided = true;
  for (const write of [buildSplitpageFile, buildMarkdownProject]) {
    const bytes = write(exportDocumentOf(flagged));
    const loaded = write === buildSplitpageFile ? migrateRows(parseSplitpageFile(bytes))
      : await applyMarkdownProject(parseMarkdownProject(bytes), { noAsk: true });
    assert.equal(loaded.rows[1].paragraphStart, true);
    assert.equal(loaded.paragraphsDecided, true);
    assert.equal(write(exportDocumentOf(loaded)), bytes);
  }
  for (const write of [buildCsv, buildBreakdownCsv, buildBrollCsv, buildDocx, buildNarrationDocx, buildNarrationText,
    buildScriptXlsx, buildBreakdownXlsx, buildBrollXlsx, toMarkdownDoc, toMarkdownTableDoc, htmlToPlainScript]) {
    assert.deepEqual(write(exportDocumentOf(flagged)), write(exportDocumentOf(old)), write.name);
  }
});

test("project Markdown paragraph flags: accepted table insertions and deletions keep flags by text, falling back to position only within an edited gap", async () => {
  const source = migrateRows({ schema: 2, title: "Positions", paragraphsDecided: true,
    rows: [{ id: "a", audioText: "First" }, { id: "b", audioText: "Second", paragraphStart: true }, { id: "c", audioText: "Third" }] });
  const md = buildMarkdownProject(exportDocumentOf(source));
  const services = { ...projectFileServices(), askMarkdownRows: async () => "table" };
  const inserted = md.replace(/^\| 01 \|.*$/m, line => line + "\n| new | new visual | Inserted | todo |");
  const added = await applyMarkdownProject(parseMarkdownProject(inserted), {}, services);
  assert.equal(added.rows.length, 4);
  assert.equal(added.rows[1].audioText, "Inserted");
  assert.equal(added.rows[1].paragraphStart, undefined);
  assert.equal(added.rows[2].audioText, "Second");
  assert.equal(added.rows[2].paragraphStart, true);
  const removed = md.replace(/^\| 01 \|.*\n/m, "");
  const deleted = await applyMarkdownProject(parseMarkdownProject(removed), {}, services);
  assert.equal(deleted.rows.length, 2);
  assert.equal(deleted.rows[0].audioText, "Second");
  assert.equal(deleted.rows[0].paragraphStart, true);
  assert.equal(deleted.rows[1].audioText, "Third");
  assert.equal(deleted.rows[1].paragraphStart, undefined);
  assert.equal(deleted.paragraphsDecided, true);
  const gapEdited = md.replace(/^\| 02 \|.*\n/m, "").replace(/^\| 03 \|.*$/m, "| 03 |  | Third rewritten | todo |");
  const inGap = await applyMarkdownProject(parseMarkdownProject(gapEdited), {}, services);
  assert.equal(inGap.rows.length, 2);
  assert.equal(inGap.rows[1].audioText, "Third rewritten");
  assert.equal(inGap.rows[1].paragraphStart, true);
});

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_BYTES = Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64");
const PNG_REF = { sha256: createHash("sha256").update(PNG_BYTES).digest("hex"), width: 1, height: 1, mime: "image/png" };
const STORED_PNG = '<img class="comment-img" data-blob="' + PNG_REF.sha256 + '" data-w="1" data-h="1" data-mime="image/png">';
const TAG = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="gaffer tape">gaffer tape</span>';
const ANCHOR = '<span class="cmt-anchor" data-cmt="ctest1">Anchored</span>';

function fixture() {
  return migrateRows({
    schema: 2,
    title: "Round Trip",
    rows: [
      {
        id: "r1",
        visualText: "Host on camera.",
        visualImage: PNG,
        audioText: ANCHOR + " Bring the " + TAG + " to the kitchen.",
        status: "shot"
      },
      { id: "r2", visualText: "a ~~~~ b | c `d` ~~~~~ and <u>underlined</u>", audioText: "Second scene." }
    ],
    comments: [{
      id: "ctest1", rowId: "r1", field: "audioText", anchorId: "ctest1",
      quotedText: "gaffer tape", author: "Tester", body: "look here",
      resolved: false, kind: "anchor",
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", replies: []
    }],
    people: [{ id: "ptest1", name: "Jordan" }],
    productionTags: [{ cat: "prop", name: "gaffer tape", owner: "", notes: "", status: "needed" }],
    wordsPerMinute: 175,
    docId: "d" + "7".repeat(32)
  });
}

function norm(s) {
  const c = migrateRows(JSON.parse(JSON.stringify(s)));
  delete c.rev; delete c.lastEditedAt; delete c.lastEditedBy; delete c.docId;
  return JSON.stringify(sortAll(c));
}
function sortAll(v) {
  if (Array.isArray(v)) return v.map(sortAll);
  if (v && typeof v === "object") {
    const o = {};
    Object.keys(v).sort().forEach((k) => { o[k] = sortAll(v[k]); });
    return o;
  }
  return v;
}

function withState(s, fn) {
  const was = currentDocument();
  loadTestDocument(s);
  try { return fn(s); } finally { loadTestDocument(was); }
}

test("sections round-trip in both project formats while the legacy scene table stays unchanged", () => {
  const s = fixture();
  const legacyTable = toMarkdownTableDoc(exportDocumentOf(s));
  const legacySplit = buildSplitpageFile(exportDocumentOf(s));
  const legacyMd = buildMarkdownProject(exportDocumentOf(s));
  assert.equal(buildSplitpageFile(exportDocumentOf(migrateRows(parseSplitpageFile(legacySplit)))), legacySplit);
  assert.equal(buildMarkdownProject(exportDocumentOf(parseMarkdownProject(legacyMd).state)), legacyMd);
  s.sections = [{ id: "s1", name: "Opening | & text", firstSceneId: "r1" }, { id: "s2", name: "Ending", firstSceneId: "r2" }];
  const split = buildSplitpageFile(exportDocumentOf(s));
  const md = buildMarkdownProject(exportDocumentOf(s));
  assert.deepEqual(migrateRows(parseSplitpageFile(split)).sections, s.sections);
  const parsed = parseMarkdownProject(md);
  assert.deepEqual(parsed.state.sections, s.sections);
  assert.equal(parsed.table.length, 2);
  assert.equal(buildMarkdownProject(exportDocumentOf(parsed.state)), md);
  assert.equal(toMarkdownTableDoc(exportDocumentOf(s)), legacyTable);
});

test(".splitpage has no envelope: the file IS the state object", () => {
  const s = fixture();
  const parsed = JSON.parse(buildSplitpageFile(exportDocumentOf(s)));
  assert.equal(parsed.schema, 3);
  assert.ok(Array.isArray(parsed.rows));
  assert.equal(parsed.rows.length, s.rows.length);
  assert.equal(parsed.title, "Round Trip");
  assert.equal(parsed.docId, s.docId);
});

test(".splitpage round-trips the whole document, byte for byte", () => {
  const s = fixture();
  const back = migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(s))));
  assert.equal(norm(back), norm(s));
  assert.equal(back.docId, s.docId);
  assert.deepEqual(back.rows[0].imageRef, PNG_REF);
  assert.equal(back.rows[0].status, "shot");
  assert.ok(back.rows[0].audioText.includes('data-tag-name="gaffer tape"'));
  assert.ok(back.rows[0].audioText.includes('data-cmt="ctest1"'));
});

test("an older shared copy moves a saved shot name inline and keeps all shots on re-save", () => {
  const fixture = readFileSync(new URL("./fixtures/split-broll-older.splitpage", import.meta.url), "utf8");
  const original = parseSplitpageFile(fixture);
  const opened = migrateRows(structuredClone(original));
  const saved = parseSplitpageFile(buildSplitpageFile(exportDocumentOf(opened)));
  const reopened = migrateRows(structuredClone(saved));
  const inline = original.rows[0].visualText.replace(" <br><br><strong>Desk</strong>", " <strong>Desk</strong><br>");
  const shots = original.brollShots.map(({ id, name, desc = "", notes = "", status = "unshot", origin }) =>
    [id, name, desc, notes, status, origin]);
  for (const copy of [opened, saved, reopened]) {
    assert.deepEqual(copy.brollShots.map(({ id, name, desc, notes, status, origin }) =>
      [id, name, desc, notes, status, origin]), shots);
    assert.equal(copy.rows[0].visualText, inline);
  }
});

for (const [tail, name] of [["<br>Desk side", "Desk side"], ["", "Desk"]]) {
  test(`migrating a saved keyed shot twice keeps its fields with ${tail ? "an edited continuation" : "a terminal label"}`, () => {
    const id = "bs-visual-1c8pzym-1h-1c8pzym-1k-0";
    const older = { schema: 2, title: "Older shot", rows: [{
      id: "r1", visualText: `<span class="broll-key" data-broll-id="${id}" contenteditable="false">B-roll:</span> ${tail}`
    }], brollShots: [{ id, name: "Desk", notes: "Keep this angle", status: "shot", origin: "script" }] };
    const once = migrateRows(older), twice = migrateRows(structuredClone(once));
    assert.deepEqual(twice.brollShots, once.brollShots);
    assert.deepEqual(twice.brollShots.map(shot => [shot.id, shot.name, shot.notes, shot.status]), [[id, name, "Keep this angle", "shot"]]);
    if (tail) assert.match(twice.rows[0].visualText, /<\/span> Desk side$/);
  });
}

test("migration keeps a shot name when its following line includes another protected B-roll label", () => {
  const key = id => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">B-roll:</span>`;
  const visualText = key("shot1") + "<br>Cut to " + key("shot2") + " boats";
  const source = { schema: 2, title: "Pasted shot", rows: [{ id: "r1", visualText }],
    brollShots: [{ id: "shot1", name: "Harbour", notes: "Wide angle", origin: "script" }] };
  const migrated = migrateRows(source);
  assert.equal(migrated.rows[0].visualText, visualText);
  assert.deepEqual(migrated.brollShots.map(({ id, name, notes }) => [id, name, notes]),
    [["shot1", "Harbour", "Wide angle"], ["shot2", "boats", ""]]);
  const reopened = migrateRows(structuredClone(migrated));
  assert.equal(reopened.rows[0].visualText, visualText);
  assert.deepEqual(reopened.brollShots, migrated.brollShots);
});

test("migration keeps a comment anchor that covers only the indentation of a B-roll continuation", () => {
  const key = '<span class="broll-key" data-broll-id="shot1" contenteditable="false">B-roll:</span>';
  const anchor = '<span class="cmt-anchor" data-cmt="comment1"> </span>';
  const source = { schema: 2, title: "Commented shot", rows: [{ id: "r1", visualText: key + "<br>" + anchor + "Desk" }],
    brollShots: [{ id: "shot1", name: "Desk", origin: "script" }],
    comments: [{ id: "comment1", rowId: "r1", anchorId: "comment1", field: "visualText", body: "Keep this angle" }] };
  const once = migrateRows(source), twice = migrateRows(structuredClone(once));
  assert.equal(twice.rows[0].visualText, key + anchor + "Desk");
  assert.deepEqual(twice.comments.map(comment => [comment.id, comment.rowId, comment.anchorId]), [["comment1", "r1", "comment1"]]);
});

for (const space of ["", " "]) test(`migration keeps a comment on the B-roll line break ${space ? "with a separator present" : "when inserting a separator"}`, () => {
  const key = '<span class="broll-key" data-broll-id="shot1" contenteditable="false">B-roll:</span>';
  const anchor = text => `<span class="cmt-anchor" data-cmt="comment1">${text}</span>`;
  const source = { schema: 2, title: "Commented shot", rows: [{ id: "r1", visualText: key + space + anchor("<br>") + "Desk" }],
    brollShots: [{ id: "shot1", name: "Desk", origin: "script" }],
    comments: [{ id: "comment1", rowId: "r1", anchorId: "comment1", field: "visualText", body: "Keep this angle" }] };
  const once = migrateRows(source), twice = migrateRows(structuredClone(once));
  const expected = space ? key + space + anchor("D") + "esk" : key + anchor(" ") + "Desk";
  assert.equal(twice.rows[0].visualText, expected);
  assert.deepEqual(twice.comments.map(comment => [comment.id, comment.rowId, comment.anchorId]), [["comment1", "r1", "comment1"]]);
});

test("a .splitpage file that carries serverDocId opens and saves as before, the field kept and the content unchanged", () => {
  const s = fixture();
  const file = JSON.stringify(Object.assign(JSON.parse(buildSplitpageFile(exportDocumentOf(s))), { serverDocId: "srv-doc-7" }));
  const opened = migrateRows(parseSplitpageFile(file));
  assert.equal(opened.serverDocId, "srv-doc-7");
  assert.equal(opened.docId, s.docId);
  const saved = JSON.parse(buildSplitpageFile(exportDocumentOf(opened)));
  assert.equal(saved.serverDocId, "srv-doc-7");
  delete saved.serverDocId;
  assert.equal(norm(migrateRows(saved)), norm(s));
});

test("buildSplitpage never writes an unmigrated document", () => {
  const raw = JSON.parse(buildSplitpageFile(exportDocumentOf({ title: "<b>Raw</b>", rows: [{ id: "r1", audioText: "one" }] })));
  assert.equal(raw.title, "Raw");
  assert.equal(raw.schema, 3);
  assert.match(raw.docId, /^d[0-9a-f]{32}$/);
});

test("buildSplitpage does not mutate the document it is handed", () => {
  const s = fixture();
  const before = JSON.stringify(s);
  buildSplitpageFile(exportDocumentOf(s));
  assert.equal(JSON.stringify(s), before);
});

test("parseSplitpage throws on anything that is not one of ours", () => {
  for (const bad of ["not json at all", "null", "[]", '{"rows":"nope"}', '{"title":"x"}', '"a string"']) {
    assert.throws(() => parseSplitpageFile(bad), "accepted " + bad);
  }
  const raw = parseSplitpageFile('{"rows":[{"id":"r1"}],"title":"x"}');
  assert.equal(raw.schema, undefined);
  assert.equal(raw.docId, undefined);
});

test(".md carries the id exactly once, and only inside the data block", () => {
  const s = fixture();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  assert.equal((md.match(new RegExp(s.docId, "g")) || []).length, 1);
  assert.ok(md.indexOf(s.docId) > md.indexOf("leave this block alone"));
});

test(".md's human half is a table anyone can read", () => {
  const md = withState(fixture(), (v) => buildMarkdownProject(exportDocumentOf(v)));
  assert.ok(md.includes("| # | Visual | Audio | Status |"));
  assert.ok(md.includes("| shot |"));
  assert.ok(md.includes("## Production breakdown"));
  assert.ok(md.startsWith("# Round Trip"));
});

test(".md's fence outgrows any run of tildes in the script", () => {
  const md = withState(fixture(), (v) => buildMarkdownProject(exportDocumentOf(v)));
  assert.match(md, /\n~{6}splitpage\n/);
  assert.match(md.slice(md.indexOf("~~~~~~splitpage")), /\n~{6}\n/);

  const plain = migrateRows({ schema: 2, title: "P", rows: [{ id: "r1", audioText: "no tildes" }] });
  assert.match(withState(plain, (v) => buildMarkdownProject(exportDocumentOf(v))), /\n~{4}splitpage\n/);
});

test(".md round-trips the whole document, including what the table cannot say", () => {
  const s = fixture();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const proj = parseMarkdownProject(md);
  assert.ok(proj);
  assert.equal(proj.docIdEmbedded, true);
  assert.equal(proj.title, "Round Trip");
  assert.equal(proj.table.length, s.rows.length);

  return withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.equal(norm(back), norm(s));
    assert.equal(back.docId, s.docId);
    assert.ok(back.rows[0].audioText.includes('data-tag-name="gaffer tape"'), "tags survived");
    assert.ok(back.rows[0].audioText.includes('data-cmt="ctest1"'), "comment anchors survived");
    assert.deepEqual(back.rows[0].imageRef, PNG_REF, "the image survived");
    assert.equal(back.rows[0].status, "shot");
    assert.equal(back.wordsPerMinute, 175);
    assert.ok(back.people.some((p) => p.name === "Jordan"));
  });
});

test("Markdown that is not one of ours parses as null, not as an error", () => {
  assert.equal(parseMarkdownProject("# Just a document\n\nNo data block here.\n"), null);
  assert.equal(parseMarkdownProject(""), null);
  assert.equal(parseMarkdownProject(null), null);
  assert.equal(parseMarkdownProject("# T\n\n~~~~splitpage\n{ not json\n~~~~\n"), null);
  assert.equal(parseMarkdownProject("# T\n\n~~~~splitpage\n{\"title\":\"x\"}\n~~~~\n"), null,
    "an object with no rows is not one of ours either");
});

test("the LAST opening fence wins", () => {
  const s = fixture();
  const real = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const decoy = "# Decoy\n\n~~~~splitpage\n" + JSON.stringify({ title: "Decoy", rows: [], docId: "d" + "0".repeat(32) }) + "\n~~~~\n\n";
  const proj = parseMarkdownProject(decoy + real);
  assert.ok(proj);
  assert.equal(proj.state.docId, s.docId);
  assert.equal(proj.state.title, "Round Trip");
});

test("only the scene table is read, never the breakdown below it", () => {
  const s = fixture();
  const proj = parseMarkdownProject(withState(s, (v) => buildMarkdownProject(exportDocumentOf(v))));
  assert.equal(proj.table.length, s.rows.length);
});

test("a cell edited outside Splitpage: the table wins for that cell only", () => {
  const s = fixture();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const edited = md.replace(/^(\| 01 \|.*)\| (todo|ready|shot) \|$/m, (m, head, st) => head + "right now | " + st + " |");
  assert.notEqual(edited, md);

  const proj = parseMarkdownProject(edited);
  return withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.ok(back.rows[0].audioText.includes("right now"), back.rows[0].audioText);
    assert.ok(back.rows[0].audioText.includes('data-tag-name="gaffer tape"'), back.rows[0].audioText);
    assert.ok(!back.rows[0].audioText.includes("cmt-anchor"));
    assert.ok(back.comments.some((c) => c.id === "ctest1" && c.quotedText === "gaffer tape"));
    assert.deepEqual(back.rows[0].imageRef, PNG_REF);
    assert.equal(back.rows[0].status, "shot");
    assert.equal(back.wordsPerMinute, 175);
    assert.equal(back.rows.length, s.rows.length);
    assert.equal(back.rows[1].visualText, s.rows[1].visualText);
  });
});

test("a Visual cell's inline image travels in the table and comes back", () => {
  const s = fixture();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  assert.ok(md.includes("![visual for beat 01](" + PNG + ")"), "the image is in the human half too");
  const proj = parseMarkdownProject(md);
  return withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.deepEqual(back.rows[0].imageRef, PNG_REF);
  });
});

test(".splitpage carries its pictures inline; the page names them by imageRef", () => {
  const s = fixture();
  assert.deepEqual(s.rows[0].imageRef, PNG_REF, "the migrated document holds a ref");
  assert.equal("visualImage" in s.rows[0], false);
  const text = buildSplitpageFile(exportDocumentOf(s));
  assert.ok(text.includes('"visualImage": "' + PNG + '"'), "the file holds the picture itself");
  assert.ok(!text.includes('"imageRef"'), "and no ref an older client would not understand");
  const parsed = parseSplitpageFile(text);
  assert.equal(parsed.rows[0].visualImage, PNG, "parse does not migrate");
  assert.deepEqual(migrateRows(parsed).rows[0].imageRef, PNG_REF, "opening it gives the ref back");
});

test("three pictures: the state stays small, the file carries all three", () => {
  const big = (n) => {
    const b = Buffer.alloc(200000 + n);
    Buffer.from(PNG_BYTES).copy(b, 0, 0, 33);
    b.write("IDAT", 37, "latin1");
    for (let i = 41; i < b.length; i++) b[i] = (i * 31 + n) & 255;
    return "data:image/png;base64," + b.toString("base64");
  };
  const s = migrateRows({ schema: 2, title: "Pictures", rows: [0, 1, 2].map((n) => ({ id: "p" + n, visualImage: big(n), audioText: "x" })) });
  const shas = s.rows.map((r) => r.imageRef && r.imageRef.sha256);
  assert.equal(new Set(shas).size, 3);
  assert.ok(JSON.stringify(s).length < 10240, "state is " + JSON.stringify(s).length + " bytes");
  const file = buildSplitpageFile(exportDocumentOf(s));
  assert.ok(file.length > 600000, "the file carries the bytes: " + file.length);
  assert.equal((file.match(/"visualImage": "data:image\/png;base64,/g) || []).length, 3);
});

test("a picture whose bytes are nowhere stays a ref in the file, with no picture", () => {
  const ghost = { sha256: "b".repeat(64), width: 4, height: 3, mime: "image/png" };
  const s = migrateRows({ schema: 2, title: "Ghost", rows: [{ id: "g1", imageRef: ghost, audioText: "x" }] });
  const parsed = JSON.parse(buildSplitpageFile(exportDocumentOf(s)));
  assert.deepEqual(parsed.rows[0].imageRef, ghost);
  assert.equal("visualImage" in parsed.rows[0], false);
  assert.deepEqual(fileImagesMissing(exportDocumentOf(s)), [ghost.sha256]);
  assert.deepEqual(fileImagesMissing(exportDocumentOf(fixture())), []);
});

test("an image conflict card goes into the file with its picture in the body", () => {
  const s = fixture();
  s.comments.push({ id: "cimg", rowId: "r1", field: "visualImage", kind: "conflict", body: "", imageValue: PNG_REF, conflictField: "Visual image" });
  const parsed = JSON.parse(buildSplitpageFile(exportDocumentOf(s)));
  const card = parsed.comments.find((c) => c.id === "cimg");
  assert.ok(card.body.includes('src="' + PNG + '"'), card.body);
  const back = migrateRows(parsed).comments.find((c) => c.id === "cimg");
  assert.deepEqual(back.imageValue, PNG_REF);
  assert.equal(back.body, STORED_PNG, "back to the stored form, no data: in it");
});

test(".md: a cell an older client wrote with the picture spelled differently is unchanged", () => {
  const s = fixture();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const respelled = "data:image/jpg;base64," + PNG.slice(PNG.indexOf(",") + 1).replace(/=+$/, "");
  const older = md.split(PNG).join(respelled);
  assert.notEqual(older, md);
  const proj = parseMarkdownProject(older);
  return withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.deepEqual(back.rows[0].imageRef, PNG_REF);
    assert.equal(back.rows[0].visualText, s.rows[0].visualText, "not rebuilt from the table");
  });
});

test("a scene added by hand is never adopted silently", () => {
  const s = fixture();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const added = md.replace(/^\| 01 \|.*$/m, (l) => l + "\n| 01b | extra visual | extra audio | todo |");
  const proj = parseMarkdownProject(added);
  assert.equal(proj.table.length, s.rows.length + 1);
  return withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.equal(back.rows.length, s.rows.length);
    assert.equal(norm(back), norm(s));
  });
});

test("a blank scene is still a row of the table", () => {
  const s = migrateRows({
    schema: 2, title: "Blank",
    rows: [{ id: "r1", audioText: "one" }, { id: "r2" }, { id: "r3", audioText: "three" }]
  });
  const proj = parseMarkdownProject(withState(s, (v) => buildMarkdownProject(exportDocumentOf(v))));
  assert.equal(proj.table.length, 3);
});

test("the .md title heading beats the block's title", () => {
  const s = fixture();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v))).replace("# Round Trip", "# Renamed Elsewhere");
  const proj = parseMarkdownProject(md);
  return withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.equal(back.title, "Renamed Elsewhere");
  });
});

test("an edited .md heading in a user-titled project keeps literal angle brackets", async () => {
  const s = migrateRows({ ...fixture(), titleOrigin: "user" });
  const title = "Understanding <div> and <span> tags";
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v))).replace("# Round Trip", "# " + title);
  const proj = parseMarkdownProject(md);
  const back = await applyMarkdownProject(proj, { noAsk: true });
  assert.equal(back.title, title);
});

function storedDocument() {
  const rows = [];
  for (let k = 0; k + 1 < STORED.length; k += 2) {
    rows.push({ id: "r" + k, visualText: STORED[k], audioText: STORED[k + 1], status: "todo" });
  }
  const comments = ["c0", "c1", "c2"].map((id) => ({
    id, rowId: "r0", field: "audioText", anchorId: id, quotedText: "", author: "Tester", body: "note",
    resolved: false, kind: "anchor", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", replies: []
  }));
  return migrateRows({ schema: 2, title: "Stored", rows, comments, docId: "d" + "8".repeat(32) });
}

test(".md: stored-shape cells come back byte for byte, and a second save writes the same file", async () => {
  const s = storedDocument();
  const html = s.rows.map((r) => [r.visualText, r.audioText]);
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const proj = parseMarkdownProject(md);
  await withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.deepEqual(back.rows.map((r) => [r.visualText, r.audioText]), html, "no cell rebuilt from the table");
    assert.equal(withState(back, (v) => buildMarkdownProject(exportDocumentOf(v))), md);
  });
});

test(".md: the table is htmlToMarkdown of the stored HTML, which is not the model's Markdown", () => {
  let differs = 0;
  for (let i = 0; i < STORED.length; i++) {
    const row = { id: "r", visualText: "", audioText: STORED[i], imageRef: null };
    const table = mdBeatCellSource(row, 0).audio;
    assert.equal(table, htmlToMarkdown(STORED[i]).replace(/\n/g, "<br>").trim());
    if (mdBeatCellSource(row, 0, true).audio !== table) differs++;
  }
  assert.ok(differs > 100, "cells whose two renderings differ: " + differs);
});

test(".md: a table cell in the model's Markdown reads as unchanged", async () => {
  const s = migrateRows({
    schema: 2, title: "Model",
    rows: [{ id: "r1", visualText: "", audioText: '<strong>bo</strong><span class="cmt-anchor" data-cmt="c1"><strong>ld</strong></span> <em>x </em>' + TAG }],
    comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", quotedText: "ld", author: "T", body: "b",
      resolved: false, kind: "anchor", createdAt: "", updatedAt: "", replies: [] }],
    productionTags: [{ cat: "prop", name: "gaffer tape" }]
  });
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const was = mdBeatCellSource(s.rows[0], 0).audio, model = mdBeatCellSource(s.rows[0], 0, true).audio;
  assert.equal(was, "**bo****ld** *x *gaffer tape");
  assert.equal(model, "**bold** *x* gaffer tape");
  const proj = parseMarkdownProject(md.replace("| " + was + " |", "| " + model + " |"));
  await withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.equal(back.rows[0].audioText, s.rows[0].audioText, "kept, anchor and tag and all");
  });
  const edited = parseMarkdownProject(md.replace("| " + was + " |", "| " + model + " now |"));
  await withState(edited.state, async () => {
    const back = await applyMarkdownProject(edited, { noAsk: true });
    assert.match(back.rows[0].audioText, /now/);
    assert.doesNotMatch(back.rows[0].audioText, /cmt-anchor/);
  });
});

function withBrollProps() {
  const s = fixture();
  s.productionTags.push({ cat: "prop", name: "Drone", owner: "", notes: "", status: "have" });
  s.rows[1].visualText = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> gulls over the pier';
  s.brollShots = [{ id: "bs1", name: "gulls over the pier", status: "shot", props: [{ name: "Drone" }, { name: "Bird seed" }] }];
  return migrateRows(s);
}

test(".splitpage carries a shot's props, id and name, and they come back the same", () => {
  const s = withBrollProps();
  const drone = s.productionTags.find((t) => t.name === "Drone").id;
  assert.deepEqual(s.brollShots[0].props, [{ id: drone, name: "Drone" }, { id: "", name: "Bird seed" }]);
  const back = migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(s))));
  assert.equal(norm(back), norm(s));
  assert.deepEqual(back.brollShots[0].props, s.brollShots[0].props);
});

test(".md carries a shot's props in its data block, and they come back the same", () => {
  const s = withBrollProps();
  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const proj = parseMarkdownProject(md);
  return withState(proj.state, async () => {
    const back = await applyMarkdownProject(proj, { noAsk: true });
    assert.equal(norm(back), norm(s));
    assert.deepEqual(back.brollShots[0].props, s.brollShots[0].props);
  });
});

test("writing a .md lists shots without adding any to the list", () => {
  const s = withBrollProps();
  s.rows[0].visualText = "B-roll: a line nobody has opened the panel for";
  const before = JSON.stringify(s.brollShots);
  withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  assert.equal(JSON.stringify(s.brollShots), before);
});

function oldMdCell(value) {
  return String(value == null ? "" : value)
    .replace(/\|/g, "\\|")
    .replace(/\r\n|\r|\n/g, " ");
}
function oldAppendMarkdownTail(lines) {
  var breakdown = breakdownRows(exportDocumentOf(currentDocument()), true);
  if (breakdown.length) {
    lines.push("## Production breakdown");
    lines.push("");
    lines.push("| Category | Item | Status | Assigned to | Mentions | Scenes | Notes |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    breakdown.forEach(function (r) {
      lines.push("| " + [r.categoryLabel, r.name, r.statusLabel, r.owner, r.mentions,
                         r.beats.join(", "), r.notes].map(oldMdCell).join(" | ") + " |");
    });
    lines.push("");
  }
  var comments = commentEntries(exportDocumentOf(currentDocument()), { pieces: true, project: true });
  if (comments.length) {
    lines.push("## Comments");
    lines.push("");
    comments.forEach(function (c) {
      lines.push("**" + c.location + "**" +
                 (c.resolved ? " _(resolved" + (c.resolvedBy ? " by " + c.resolvedBy : "") + ")_" : "") +
                 (c.assignee ? " _(assigned to " + c.assignee + ")_" : "") +
                 " — " + c.author + (c.when ? " · " + c.when : ""));
      lines.push("");
      if (c.quoted) {
        lines.push("> " + c.quoted.split(/\r\n|\r|\n/).join("  \n> "));
        lines.push("");
      }
      lines.push((commentBodyText(c) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n"));
      c.replies.forEach(function (rp) {
        lines.push("");
        lines.push("> ↳ **" + rp.author + "**" + (rp.when ? " · " + rp.when : "") + ":  " +
                   (commentBodyText(rp) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n> "));
      });
      lines.push("");
      lines.push("---");
      lines.push("");
    });
  }
}
function oldMdRichTableCell(md) {
  return String(md || "").replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "<br>");
}
function oldToMarkdownTableDoc(s) {
  s = s || currentDocument();
  var lines = [];
  lines.push("# " + (s.title || "Untitled Script"));
  lines.push("");
  if (!s.rows.length) {
    lines.push("_No rows yet._");
  } else {
    lines.push("| # | Visual | Audio | Status |");
    lines.push("| --- | --- | --- | --- |");
    s.rows.forEach(function (row, i) {
      var cell = mdBeatCellSource(row, i);
      lines.push("| " + pad2(i + 1) + " | " + oldMdRichTableCell(cell.visual) + " | " +
                 oldMdRichTableCell(cell.audio) + " | " + (row.status || "todo") + " |");
    });
  }
  lines.push("");
  oldAppendMarkdownTail(lines);
  return lines.join("\n");
}

const PEN = { kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.25, 0.3] };
const OTHER_PIC = { sha256: "c".repeat(64), width: 1280, height: 720, mime: "image/png" };

function packagingOf(ref) {
  return {
    thumbnails: [{ id: "k1", imageRef: ref, name: "Red | bold", note: "Brighter\nplease", favourite: true,
      layers: { jordan: { by: "Jordan", rev: 2, marks: [PEN] } }, cleared: { jordan: 1 } }],
    titles: [{ id: "t1", text: "I built a | boat" }],
    pairs: [{ id: "p1", thumb: "k1", title: "t1" }]
  };
}

function withPackaging(ref = PNG_REF) {
  const s = fixture();
  s.packaging = packagingOf(ref);
  return migrateRows(s);
}

test("packaging round-trips through .splitpage and .md, its picture inline and back to a ref", async () => {
  const s = withPackaging();
  const text = buildSplitpageFile(exportDocumentOf(s));
  const saved = JSON.parse(text).packaging;
  assert.equal(saved.thumbnails[0].visualImage, PNG, "the file holds the thumbnail itself");
  assert.equal("imageRef" in saved.thumbnails[0], false);
  const back = migrateRows(parseSplitpageFile(text));
  assert.deepEqual(back.packaging, packagingOf(PNG_REF));
  assert.equal(buildSplitpageFile(exportDocumentOf(back)), text);
  assert.deepEqual(fileImagesMissing(exportDocumentOf(s)), []);
  assert.deepEqual(fileImagesMissing(exportDocumentOf(withPackaging(OTHER_PIC))), [OTHER_PIC.sha256]);

  const md = withState(s, (v) => buildMarkdownProject(exportDocumentOf(v)));
  const block = md.slice(md.indexOf("leave this block alone"));
  assert.ok(block.includes('"visualImage": "' + PNG + '"'));
  const proj = parseMarkdownProject(md);
  await withState(proj.state, async () => {
    const opened = await applyMarkdownProject(proj, { noAsk: true });
    assert.deepEqual(opened.packaging, packagingOf(PNG_REF));
    assert.equal(norm(opened), norm(s));
  });
});

test("a document without packaging saves no packaging key, the same bytes as an emptied one", () => {
  const plain = fixture();
  const text = buildSplitpageFile(exportDocumentOf(plain));
  assert.equal(text.includes("packaging"), false);
  const emptied = fixture();
  emptied.packaging = { thumbnails: [], titles: [], pairs: [] };
  assert.equal(buildSplitpageFile(exportDocumentOf(emptied)), text);
  const md = withState(plain, (v) => buildMarkdownProject(exportDocumentOf(v)));
  assert.equal(withState(emptied, (v) => buildMarkdownProject(exportDocumentOf(v))), md);
  assert.equal(md.includes("packaging"), false);
});

test("packaging appears in no export: Word, Markdown, CSV, Excel and print are the same bytes with or without it", () => {
  const plain = fixture(), packed = withPackaging(OTHER_PIC);
  const outputs = (s) => withState(s, () => {
    const doc = exportDocumentOf(s);
    const assets = exportAssetsNow(doc);
    return {
      docx: Buffer.from(buildDocx(doc, assets)).toString("base64"),
      md: toMarkdownDoc(doc, { assets }),
      table: toMarkdownTableDoc(doc, { export: true, assets }),
      csv: buildCsv(doc),
      xlsx: Buffer.from(buildScriptXlsx(doc)).toString("base64"),
      print: buildScriptWithListsPrintPage({ doc, assets, services: exportServices() })
    };
  });
  const a = outputs(plain), b = outputs(packed);
  assert.deepEqual(b, a);
  for (const text of [b.md, b.table, b.csv, b.print]) {
    assert.equal(text.includes("I built a"), false);
    assert.equal(text.includes(OTHER_PIC.sha256), false);
  }
});

test("a saved .md project is byte for byte what it was before the exports changed", () => {
  const docs = [
    migrateRows(JSON.parse(JSON.stringify(LONG_DEMO.state))),
    fixture(),
    withBrollProps(),
    withPackaging(),
    migrateRows({ schema: 2, title: "Empty", rows: [] }),
    migrateRows({
      schema: 2, title: "Pipes | and\nbreaks",
      rows: [{ id: "r1", visualText: "a | b<br>c", audioText: TAG + " said", status: "ready", lengthSeconds: 12 }],
      productionTags: [{ cat: "prop", name: "gaffer tape", notes: "one | two\nthree", status: "sourcing" }],
      comments: [{ id: "c1", rowId: "r1", field: "visualText", author: "A", body: "x", resolved: true, resolvedBy: "B",
                   createdAt: "2026-01-01T00:00:00.000Z", replies: [{ id: "p1", author: "C", body: "y", createdAt: "2026-01-02T00:00:00.000Z" }] }],
      targetSeconds: 60
    })
  ];
  docs.forEach((s) => withState(s, () => {
    const was = oldToMarkdownTableDoc(s);
    assert.equal(toMarkdownTableDoc(exportDocumentOf(s)), was, s.title);
    const project = buildMarkdownProject(exportDocumentOf(s));
    assert.ok(project.startsWith(was + "\n<!-- splitpage: "), s.title);
    assert.ok(!/^## B-roll shot list$|^\| # \| Start \||^### .* \(\d+\)$|<sup>\d+<\/sup>|running time · /m.test(project.slice(0, was.length)), s.title);
  }));
  withState(docs[0], (s) => assert.notEqual(toMarkdownTableDoc(exportDocumentOf(s), { export: true }), oldToMarkdownTableDoc(s)));
});

test("a saved .md project differs from the old writer only in escaping typed angle brackets", async () => {
  const typed = "use a<b here, a < b, <3, <b-cam>, </b>, <!-- x --> & <?y>";
  const written = "use a&lt;b here, a < b, <3, &lt;b-cam>, &lt;/b>, &lt;!-- x --> & &lt;?y>";
  const script = words => migrateRows({
    schema: SCHEMA_VERSION, title: "Typed", people: [{ id: "p1", name: words }],
    rows: [{ id: "r1", visualText: "", audioText: "One", status: "todo" }],
    productionTags: [{ id: "t1", cat: "prop", name: words, notes: words, owner: "p1", status: "needed" }],
    comments: [{ id: "c1", rowId: "r1", field: "audioText", author: words, assignee: words, quotedText: words, body: escapeHtml(words), resolved: true, resolvedBy: words,
      createdAt: "2026-01-01T00:00:00.000Z", replies: [{ id: "p1", author: words, body: escapeHtml(words), createdAt: "2026-01-02T00:00:00.000Z" }] }]
  });
  withState(script(typed), (s) => {
    const was = oldToMarkdownTableDoc(s), now = toMarkdownTableDoc(exportDocumentOf(s));
    assert.equal(was.split(typed).length, 11);
    assert.equal(now, was.replaceAll(typed, () => written));
  });
  const back = await applyMarkdownProject(parseMarkdownProject(buildMarkdownProject(exportDocumentOf(script(typed)))), { noAsk: true });
  assert.deepEqual([back.productionTags[0].notes, back.people[0].name, back.comments[0].quotedText], [typed, typed, typed]);
});
