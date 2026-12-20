import "./_dom.mjs";
import "./_export-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import "./_preferences-started.mjs";
import { preferences } from "../bootstrap/wiring/preferences-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import "./_broll-mounted.mjs";
import { exportComments } from "../adapters/formats/export-kit.ts";
import { buildBreakdownCsv } from "../adapters/formats/csv.ts";
import { buildBreakdownXlsx } from "../adapters/formats/xlsx.ts";
import { zipRead } from "../adapters/formats/zip.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { brollGroups } from "../core/production/broll-view.ts";
import {
  breakdownRows,
  breakdownTable,
  brollShotListForPrint,
  brollTable,
  commentBodyText,
  commentEntries,
  beatFacts
} from "../adapters/formats/export-projections.ts";
import { LONG_DEMO } from "../starters/index.ts";
import { loadTestDocument } from "./_document.mjs";

initTags();

const copy = (o) => JSON.parse(JSON.stringify(o));
const demo = () => { loadTestDocument(migrateRows(copy(LONG_DEMO.state))); };

function projections(doc) {
  return {
    beats: beatFacts(doc),
    breakdown: breakdownRows(doc),
    breakdownTable: breakdownTable(doc),
    brollTable: brollTable(doc),
    shotList: brollShotListForPrint(doc, { filter: "all", group: "scene" }),
    comments: commentEntries(doc, { pieces: true, clockMode: "24" })
  };
}

test("the projections give the same answer after the live document changes, because they read the captured one", () => {
  demo();
  const doc = exportDocumentOf(currentDocument());
  const before = projections(doc);
  assert.ok(before.breakdown.length > 0, "the demo has labelled items");
  assert.ok(before.brollTable.rows.length > 0, "the demo has b-roll");
  assert.ok(before.comments.length > 0, "the demo has comments");

  currentDocument().rows = currentDocument().rows.slice(0, 2);
  currentDocument().comments = [];
  currentDocument().brollShots = [];
  currentDocument().productionTags = [];
  currentDocument().people = [];
  currentDocument().title = "Changed after the capture";

  assert.deepEqual(projections(doc), before);
});

test("breakdown CSV and XLSX append a text column only when a post tag has a path", async () => {
  const path = "https://example.org/matte.exr?a=1&b=2";
  const blank = { cat: "sound", name: "Wind" };
  const prop = { cat: "prop", name: "Cup", path: "prop-only.png" };
  const matte = { cat: "vfx", name: "Matte", path };
  const capture = productionTags => exportDocumentOf(migrateRows({ productionTags }));
  assert.equal(breakdownTable(capture([blank, prop])).head.includes("File path / link"), false);
  const doc = capture([blank, prop, matte, { cat: "sound", name: "Rain", path: "=formula.wav" }]);
  const table = breakdownTable(doc);
  assert.equal(table.head.at(-1), "File path / link");
  assert.ok(table.rows.every(row => row.cells.length === table.head.length));
  assert.equal(table.rows.find(row => row.cells[1] === "Cup").cells.at(-1), "");
  assert.equal(table.rows.find(row => row.cells[1] === "Wind").cells.at(-1), "");
  assert.equal(table.rows.find(row => row.cells[1] === "Matte").cells.at(-1), path);
  const csv = buildBreakdownCsv(doc);
  assert.match(csv, /,File path \/ link\r\n/);
  assert.ok(csv.includes(path));
  assert.ok(csv.includes("'=formula.wav"));
  assert.equal(csv.includes(prop.path), false);
  const workbook = await zipRead(buildBreakdownXlsx(doc).buffer);
  const decoder = new TextDecoder();
  const sheet = decoder.decode(await workbook.get("xl/worksheets/sheet1.xml"));
  const strings = decoder.decode(await workbook.get("xl/sharedStrings.xml"));
  assert.match(sheet, /<dimension ref="A1:L5"\/>/);
  assert.match(sheet, /<c r="L[34]" s="\d+" t="s">/);
  assert.match(strings, /File path \/ link/);
  assert.match(strings, /https:\/\/example.org\/matte\.exr\?a=1&amp;b=2/);
  assert.match(strings, /<t[^>]*>=formula\.wav<\/t>/);
  assert.equal(strings.includes(prop.path), false);
});

test("a comment's time is formatted with the clock the caller names, not the stored preference", () => {
  demo();
  preferences().setClock("12");
  try {
    const doc = exportDocumentOf(currentDocument());
    const stamped = (opts) => commentEntries(doc, opts).map((c) => c.when);
    const twentyFour = stamped({ clockMode: "24" });
    const twelve = stamped({ clockMode: "12" });
    assert.ok(twentyFour.length > 0);
    assert.ok(twentyFour.every((w) => !/\b[AP]M\b/i.test(w)), twentyFour.join(" | "));
    assert.ok(twelve.every((w) => /\b[AP]M\b/i.test(w)), twelve.join(" | "));
    const system = stamped({ clockMode: "system" });
    assert.deepEqual(stamped({}), system, "with no clock named, the projection uses the system clock and reads no preference");
    preferences().setClock("24");
    assert.deepEqual(stamped({}), system, "changing the stored preference does not reach the projection");
    assert.deepEqual(exportComments(doc).map((c) => c.when), twelve, "the writers use the clock captured with the document");
    assert.deepEqual(stamped({ clockMode: "12" }), twelve, "a clock named by the caller ignores the stored preference");
  } finally {
    preferences().setClock("system");
  }
});

test("b-roll groups come from the rows and people they are given, not from the open document", () => {
  demo();
  const doc = exportDocumentOf(currentDocument());
  const from = { rows: doc.beats, people: doc.people };
  const grouped = brollGroups(doc.broll, "scene", from);
  loadTestDocument(null);
  assert.deepEqual(brollGroups(doc.broll, "scene", from), grouped);
  assert.ok(grouped.some((g) => g.kind === "scene" && g.row));
});

test("an image in a comment reads as [image] in the plain-text body", () => {
  const entry = { body: "text", pieces: [{ text: "before" }, { image: "a".repeat(64) }, { text: "after" }] };
  assert.equal(commentBodyText(entry), "before\n[image]\nafter");
  assert.equal(commentBodyText({ body: "plain", pieces: [{ text: "plain" }] }), "plain");
});

test("the breakdown has one row for each beat's effect, named by its words, and saved Markdown keeps one row per item", () => {
  const label = (name, words) => `<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${name}">${words}</span>`;
  const doc = exportDocumentOf(migrateRows({ schema: 2, title: "Places",
    rows: [["r1", "zoom", "zoom in"], ["r2", "zoom", "zoom out"], ["r3", "rapi ~abcdefgh1", "rapid flips"]]
      .map(([id, name, words]) => ({ id, audioText: "", visualText: label(name, words) })),
    productionTags: [
      { id: "t_z", cat: "vfx", name: "zoom", status: "have" },
      { id: "t_r", cat: "vfx", name: "rapi ~abcdefgh1", unmergedEdits: [{ field: "notes", value: "Other notes" }] },
      { id: "t_l", cat: "vfx", name: "LUT grade" }
    ] }));
  assert.deepEqual(breakdownTable(doc).rows.map(row => row.cells[1]), ["zoom in", "zoom out", "rapid flips", "LUT grade"]);
  assert.equal(JSON.stringify([breakdownTable(doc).rows, commentEntries(doc)]).includes("abcdefgh1"), false);
  assert.equal(breakdownRows(doc, true).length, 3);
  assert.equal(JSON.stringify(breakdownRows(doc, true).map(row => row.name)).includes("abcdefgh1"), false);
});